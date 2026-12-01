import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { logActivity } from "../utils/activityLog";
import {
  SMS_PURPOSES,
  activeGateway,
  ensureSmsTemplates,
  renderSmsRequest,
  sendSms,
  smsHttpConfigSchema,
  templateVariables,
  type SmsPurpose,
} from "../services/sms";
import { pushConfigured, pushToUser } from "../services/push";

// Admin "SMS & Push" settings: the SMS gateway, the DLT message templates, test sends and logs.
export const messagingRouter = Router();

messagingRouter.use(authenticate, authorize("ADMIN"));

const maskKey = (v: string) => (v ? `${v.slice(0, 3)}${"*".repeat(Math.min(10, Math.max(3, v.length - 3)))}` : "");

messagingRouter.get("/sms/gateway", async (_req, res) => {
  const gw = await activeGateway();
  res.json({
    mode: gw?.mode ?? "MOCK",
    name: gw?.name ?? "SMS gateway",
    senderId: gw?.senderId ?? "",
    entityId: gw?.entityId ?? "",
    apiKeyHint: maskKey(gw?.apiKey ?? ""),
    hasApiKey: Boolean(gw?.apiKey),
    httpConfig: smsHttpConfigSchema.parse(gw?.httpConfig ?? {}),
  });
});

const gatewaySchema = z.object({
  mode: z.enum(["MOCK", "HTTP"]),
  name: z.string().trim().min(2).max(60),
  senderId: z.string().trim().max(20),
  entityId: z.string().trim().max(40),
  apiKey: z.string().max(500).optional(), // omit to keep the stored key
  httpConfig: smsHttpConfigSchema,
});

messagingRouter.put("/sms/gateway", async (req, res) => {
  const parsed = gatewaySchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  const d = parsed.data;
  if (d.mode === "HTTP" && !d.httpConfig.url.trim()) throw new HttpError(400, "Enter the provider's API URL");
  const existing = await activeGateway();
  const data = {
    mode: d.mode,
    name: d.name,
    senderId: d.senderId,
    entityId: d.entityId,
    httpConfig: d.httpConfig,
    ...(d.apiKey !== undefined && d.apiKey !== "" ? { apiKey: d.apiKey } : {}),
  };
  if (existing) await prisma.smsGateway.update({ where: { id: existing.id }, data });
  else await prisma.smsGateway.create({ data });
  await logActivity(req, "SMS_GATEWAY_UPDATED", { userId: req.user!.userId, details: `${d.name} (${d.mode})` });
  res.json({ ok: true });
});

messagingRouter.get("/sms/templates", async (_req, res) => {
  await ensureSmsTemplates();
  const rows = await prisma.smsTemplate.findMany();
  res.json({
    templates: (Object.keys(SMS_PURPOSES) as SmsPurpose[]).map((purpose) => {
      const row = rows.find((r) => r.purpose === purpose)!;
      return {
        purpose,
        label: SMS_PURPOSES[purpose].label,
        defaultContent: SMS_PURPOSES[purpose].content,
        content: row.content,
        variables: templateVariables(SMS_PURPOSES[purpose].content),
        dltTemplateId: row.dltTemplateId,
        vendorTemplateId: row.vendorTemplateId,
        isActive: row.isActive,
      };
    }),
  });
});

const templateSchema = z.object({
  content: z.string().trim().min(3).max(500),
  dltTemplateId: z.string().trim().max(40).nullable(),
  vendorTemplateId: z.string().trim().max(80).nullable(),
  isActive: z.boolean(),
});

messagingRouter.put("/sms/templates/:purpose", async (req, res) => {
  const purpose = String(req.params.purpose) as SmsPurpose;
  if (!(purpose in SMS_PURPOSES)) throw new HttpError(404, "Unknown SMS type");
  const parsed = templateSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  // The code fills only the variables it knows for this purpose: any other {name} would be
  // sent literally, and a missing one would drop information (e.g. the OTP itself).
  const allowed = templateVariables(SMS_PURPOSES[purpose].content);
  const used = templateVariables(parsed.data.content);
  const unknown = used.filter((v) => !allowed.includes(v));
  if (unknown.length) throw new HttpError(400, `Unknown placeholder(s): ${unknown.map((v) => `{${v}}`).join(", ")}. Allowed: ${allowed.map((v) => `{${v}}`).join(", ")}`);
  if (allowed.includes("otp") && !used.includes("otp")) throw new HttpError(400, "An OTP message must contain {otp}");
  await ensureSmsTemplates();
  await prisma.smsTemplate.update({
    where: { purpose },
    data: { content: parsed.data.content, dltTemplateId: parsed.data.dltTemplateId || null, vendorTemplateId: parsed.data.vendorTemplateId || null, isActive: parsed.data.isActive },
  });
  await logActivity(req, "SMS_TEMPLATE_UPDATED", { userId: req.user!.userId, details: purpose });
  res.json({ ok: true });
});

// Shows the exact request the gateway would receive for a sample message (API key hidden).
messagingRouter.post("/sms/preview", async (req, res) => {
  const purpose = String(req.body?.purpose ?? "LOGIN_OTP") as SmsPurpose;
  if (!(purpose in SMS_PURPOSES)) throw new HttpError(404, "Unknown SMS type");
  const cfg = smsHttpConfigSchema.safeParse(req.body?.httpConfig ?? {});
  if (!cfg.success) throw new HttpError(400, JSON.stringify(cfg.error.flatten()));
  await ensureSmsTemplates();
  const [gw, t] = await Promise.all([activeGateway(), prisma.smsTemplate.findUniqueOrThrow({ where: { purpose } })]);
  const rendered = renderSmsRequest(
    cfg.data,
    { apiKey: "{apikey}", senderId: String(req.body?.senderId ?? gw?.senderId ?? ""), entityId: String(req.body?.entityId ?? gw?.entityId ?? "") },
    t,
    "9876543210",
    SMS_PURPOSES[purpose].sample
  );
  res.json({ request: { ...rendered, url: rendered.url.replace(/%7Bapikey%7D/gi, "{apikey}") } });
});

const testSchema = z.object({ phone: z.string().regex(/^\d{10}$/, "10-digit mobile number"), purpose: z.string() });

messagingRouter.post("/sms/test", async (req, res) => {
  const parsed = testSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  const purpose = parsed.data.purpose as SmsPurpose;
  if (!(purpose in SMS_PURPOSES)) throw new HttpError(404, "Unknown SMS type");
  const result = await sendSms(parsed.data.phone, purpose, SMS_PURPOSES[purpose].sample);
  const log = await prisma.smsLog.findUnique({ where: { id: result.logId } });
  res.json({ ok: result.ok, error: result.error ?? null, log });
});

messagingRouter.get("/sms/logs", async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const page = Math.max(1, Number(q.page) || 1);
  const where = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.purpose ? { purpose: q.purpose } : {}),
    ...(q.phone ? { toPhone: { contains: q.phone } } : {}),
  };
  const [logs, total] = await Promise.all([
    prisma.smsLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
    prisma.smsLog.count({ where }),
  ]);
  res.json({ logs, total, page, pageSize: 50 });
});

// ---- Push -------------------------------------------------------------------------

messagingRouter.get("/push/status", async (_req, res) => {
  const [devices, users] = await Promise.all([prisma.deviceToken.count(), prisma.deviceToken.groupBy({ by: ["userId"] })]);
  res.json({ ...pushConfigured(), devices, usersWithDevices: users.length });
});

const pushTestSchema = z.object({ phone: z.string().regex(/^\d{10}$/), title: z.string().min(1).max(80), body: z.string().min(1).max(300) });

messagingRouter.post("/push/test", async (req, res) => {
  const parsed = pushTestSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  if (!pushConfigured().configured) throw new HttpError(400, "Push is not configured (FCM_SERVICE_ACCOUNT)");
  const user = await prisma.user.findUnique({ where: { phone: parsed.data.phone }, select: { id: true } });
  if (!user) throw new HttpError(404, "No user with that mobile number");
  res.json(await pushToUser(user.id, parsed.data.title, parsed.data.body, { type: "TEST" }));
});

messagingRouter.get("/push/logs", async (_req, res) => {
  const logs = await prisma.pushLog.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(logs.map((l) => l.userId))] } }, select: { id: true, name: true, phone: true } });
  const byId = new Map(users.map((u) => [u.id, u]));
  res.json({ logs: logs.map((l) => ({ ...l, user: byId.get(l.userId) ?? null })) });
});
