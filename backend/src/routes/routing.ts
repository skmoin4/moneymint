import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { logActivity } from "../utils/activityLog";
import { detectCircle, resolveRoute, ruleMismatch } from "../services/routing";
import type { RoutingRule } from "../generated/prisma/client";

// Admin "API Routing": rules that choose vendors by operator / type / circle / amount / user /
// source / time of day. See services/routing.ts for how a rule is applied.
export const routingRouter = Router();
routingRouter.use(authenticate, authorize("ADMIN"));

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:MM (24 h)");
const optId = z.string().uuid().nullable().optional();

const ruleSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    priority: z.number().int().min(1).max(9999),
    isActive: z.boolean().default(true),
    operatorId: optId,
    operatorType: z.string().trim().max(30).nullable().optional(),
    circleId: optId,
    minAmount: z.number().min(0).nullable().optional(),
    maxAmount: z.number().min(0).nullable().optional(),
    amountList: z
      .string()
      .trim()
      .max(500)
      .regex(/^(\d+(\.\d{1,2})?)(\s*,\s*\d+(\.\d{1,2})?)*$/, "Amounts as a comma-separated list, e.g. 149,199,299")
      .nullable()
      .optional()
      .or(z.literal("")),
    userId: optId,
    userPhone: z.string().trim().max(15).nullable().optional(), // alternative to userId (panel form)
    source: z.enum(["APP", "WEB", "API"]).nullable().optional(),
    timeFrom: hhmm.nullable().optional().or(z.literal("")),
    timeTo: hhmm.nullable().optional().or(z.literal("")),
    providerIds: z.array(z.string().uuid()).min(1, "Choose at least one API").max(5),
    exclusive: z.boolean().default(false),
  })
  .refine((r) => r.minAmount == null || r.maxAmount == null || r.minAmount <= r.maxAmount, { message: "Minimum amount is above the maximum" })
  .refine((r) => !r.timeFrom === !r.timeTo, { message: "Give both start and end time, or neither" })
  .refine((r) => new Set(r.providerIds).size === r.providerIds.length, { message: "An API is listed twice" });

type RuleInput = z.infer<typeof ruleSchema>;

async function validate(d: RuleInput) {
  if (d.userPhone) {
    const u = await prisma.user.findUnique({ where: { phone: d.userPhone }, select: { id: true } });
    if (!u) throw new HttpError(400, "No user with that mobile number");
    d.userId = u.id;
  }
  const providers = await prisma.apiProvider.findMany({ where: { id: { in: d.providerIds } }, select: { id: true, name: true } });
  if (providers.length !== d.providerIds.length) throw new HttpError(400, "Unknown API selected");
  if (d.operatorId) {
    const op = await prisma.operator.findUnique({ where: { id: d.operatorId }, select: { name: true } });
    if (!op) throw new HttpError(400, "Unknown operator");
    // The vendor's operator code and margin live on the operator↔API mapping.
    const mapped = await prisma.operatorApiMapping.findMany({ where: { operatorId: d.operatorId, apiProviderId: { in: d.providerIds } }, select: { apiProviderId: true } });
    const missing = providers.filter((p) => !mapped.some((m) => m.apiProviderId === p.id));
    if (missing.length) {
      throw new HttpError(400, `${missing.map((m) => m.name).join(", ")} ${missing.length > 1 ? "are" : "is"} not set up for ${op.name}. Add it under the operator's APIs first.`);
    }
  }
  if (d.circleId && !(await prisma.circle.findUnique({ where: { id: d.circleId } }))) throw new HttpError(400, "Unknown circle");
  if (d.userId && !(await prisma.user.findUnique({ where: { id: d.userId } }))) throw new HttpError(400, "Unknown user");
}

function toData(d: RuleInput) {
  return {
    name: d.name,
    priority: d.priority,
    isActive: d.isActive,
    operatorId: d.operatorId ?? null,
    operatorType: d.operatorId ? null : d.operatorType || null,
    circleId: d.circleId ?? null,
    minAmount: d.minAmount ?? null,
    maxAmount: d.maxAmount ?? null,
    amountList: d.amountList ? d.amountList.split(",").map((v) => v.trim()).join(",") : null,
    userId: d.userId ?? null,
    source: d.source ?? null,
    timeFrom: d.timeFrom || null,
    timeTo: d.timeTo || null,
    providerIds: d.providerIds,
    exclusive: d.exclusive,
  };
}

async function decorate(rules: RoutingRule[]) {
  const ids = (k: "operatorId" | "circleId" | "userId") => [...new Set(rules.map((r) => r[k]).filter((v): v is string => Boolean(v)))];
  const [ops, circles, users, providers] = await Promise.all([
    prisma.operator.findMany({ where: { id: { in: ids("operatorId") } }, select: { id: true, name: true, code: true } }),
    prisma.circle.findMany({ where: { id: { in: ids("circleId") } }, select: { id: true, name: true, code: true } }),
    prisma.user.findMany({ where: { id: { in: ids("userId") } }, select: { id: true, name: true, phone: true } }),
    prisma.apiProvider.findMany({ where: { id: { in: [...new Set(rules.flatMap((r) => r.providerIds))] } }, select: { id: true, name: true, code: true, isActive: true } }),
  ]);
  return rules.map((r) => ({
    ...r,
    minAmount: r.minAmount === null ? null : Number(r.minAmount),
    maxAmount: r.maxAmount === null ? null : Number(r.maxAmount),
    operator: ops.find((o) => o.id === r.operatorId) ?? null,
    circle: circles.find((c) => c.id === r.circleId) ?? null,
    user: users.find((u) => u.id === r.userId) ?? null,
    providers: r.providerIds.map((id) => providers.find((p) => p.id === id) ?? { id, name: "(deleted API)", code: "", isActive: false }),
  }));
}

routingRouter.get("/", async (_req, res) => {
  const rules = await prisma.routingRule.findMany({ orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
  res.json({ rules: await decorate(rules) });
});

routingRouter.post("/", async (req, res) => {
  const parsed = ruleSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  await validate(parsed.data);
  const rule = await prisma.routingRule.create({ data: toData(parsed.data) });
  await logActivity(req, "ROUTING_RULE_CREATED", { userId: req.user!.userId, details: `${rule.name} (#${rule.priority})` });
  res.status(201).json({ rule: (await decorate([rule]))[0] });
});

routingRouter.put("/:id", async (req, res) => {
  const parsed = ruleSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const existing = await prisma.routingRule.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) throw new HttpError(404, "Rule not found");
  await validate(parsed.data);
  const rule = await prisma.routingRule.update({ where: { id: existing.id }, data: toData(parsed.data) });
  await logActivity(req, "ROUTING_RULE_UPDATED", { userId: req.user!.userId, details: `${rule.name} (#${rule.priority})` });
  res.json({ rule: (await decorate([rule]))[0] });
});

routingRouter.patch("/:id", async (req, res) => {
  const parsed = z.object({ isActive: z.boolean() }).safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "isActive (true/false) is required");
  const rule = await prisma.routingRule.update({ where: { id: String(req.params.id) }, data: { isActive: parsed.data.isActive } }).catch(() => null);
  if (!rule) throw new HttpError(404, "Rule not found");
  await logActivity(req, parsed.data.isActive ? "ROUTING_RULE_ENABLED" : "ROUTING_RULE_DISABLED", { userId: req.user!.userId, details: rule.name });
  res.json({ ok: true });
});

routingRouter.delete("/:id", async (req, res) => {
  const rule = await prisma.routingRule.delete({ where: { id: String(req.params.id) } }).catch(() => null);
  if (!rule) throw new HttpError(404, "Rule not found");
  await logActivity(req, "ROUTING_RULE_DELETED", { userId: req.user!.userId, details: rule.name });
  res.json({ ok: true });
});

// "Test routing": which rule a transaction would match and the vendor order — nothing is sent.
const previewSchema = z.object({
  operatorCode: z.string().min(1),
  number: z.string().trim().min(1).max(30),
  amount: z.number().positive(),
  userPhone: z.string().trim().optional().or(z.literal("")),
  source: z.enum(["APP", "WEB", "API"]).default("APP"),
  time: hhmm.optional().or(z.literal("")),
});

routingRouter.post("/preview", async (req, res) => {
  const parsed = previewSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const d = parsed.data;
  const operator = await prisma.operator.findUnique({ where: { code: d.operatorCode } });
  if (!operator) throw new HttpError(404, "Operator not found");
  const user = d.userPhone ? await prisma.user.findUnique({ where: { phone: d.userPhone }, select: { id: true, name: true } }) : null;
  if (d.userPhone && !user) throw new HttpError(404, "No user with that mobile number");
  let now: Date | undefined;
  if (d.time) {
    // Interpret the given HH:MM as India time today.
    const [h, m] = d.time.split(":").map(Number);
    const base = new Date();
    base.setUTCHours(0, 0, 0, 0);
    now = new Date(base.getTime() + (h * 60 + m - 330) * 60_000);
  }
  const circle = await detectCircle(d.number, operator.type);
  const input = { userId: user?.id ?? "-", operator, amount: d.amount, circleId: circle?.id ?? null, source: d.source, now };
  const route = await resolveRoute(input);
  const rules = await prisma.routingRule.findMany({ where: { isActive: true }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
  res.json({
    operator: { code: operator.code, name: operator.name, type: operator.type },
    circle,
    rule: route.rule ? { id: route.rule.id, name: route.rule.name, priority: route.rule.priority, exclusive: route.rule.exclusive } : null,
    chain: route.chain.map((m, i) => ({
      order: i + 1,
      provider: { id: m.apiProvider.id, name: m.apiProvider.name, code: m.apiProvider.code },
      operatorCode: m.providerOperatorCode?.trim() || operator.code,
      // The engine skips these at send time.
      willSkip: !m.apiProvider.isActive ? "API is inactive" : Number(m.apiProvider.walletBalance) < d.amount ? "API balance too low" : null,
    })),
    checked: rules.map((r) => ({
      id: r.id,
      name: r.name,
      priority: r.priority,
      result: route.rule?.id === r.id ? "USED" : route.skipped.some((s) => s.rule.id === r.id) ? "SKIPPED: vendors not mapped to this operator" : ruleMismatch(r, input) ? `no match (${ruleMismatch(r, input)})` : "not reached",
    })),
  });
});
