import { Router } from "express";
import { z, type ZodType } from "zod";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { logActivity } from "../utils/activityLog";
import { integrationView, saveIntegration, type IntegrationKind } from "../services/integrations/config";
import { IFSC_RE, bankVerifyConfigSchema, verifyBankAccount } from "../services/bankVerify";
import { nameMatchScore } from "../services/kyc/identity";
import { newCallbackToken, payoutConfigSchema } from "../services/payouts";
import { aepsConfigSchema } from "../services/aepsService";

// Admin → Integrations: bank verification, payouts, WhatsApp, email — each a vendor set up
// as data. Secrets are write-only (leave empty to keep the stored one).
export const integrationsRouter = Router();
integrationsRouter.use(authenticate, authorize("ADMIN"));

type KindDef = { schema: ZodType<unknown>; modes: string[] };
export const KINDS: Partial<Record<IntegrationKind, KindDef>> = {
  BANK_VERIFY: { schema: bankVerifyConfigSchema as ZodType<unknown>, modes: ["OFF", "MOCK", "HTTP"] },
  PAYOUT: { schema: payoutConfigSchema as ZodType<unknown>, modes: ["OFF", "MOCK", "HTTP"] },
  AEPS: { schema: aepsConfigSchema as ZodType<unknown>, modes: ["OFF", "MOCK", "HTTP"] },
};

/** Lets later modules (payouts, messaging) register their integration. */
export function registerIntegrationKind(kind: IntegrationKind, def: KindDef) {
  KINDS[kind] = def;
}

function kindOf(raw: string) {
  const kind = raw.toUpperCase() as IntegrationKind;
  const def = KINDS[kind];
  if (!def) throw new HttpError(404, "Unknown integration");
  return { kind, def };
}

integrationsRouter.get("/:kind", async (req, res) => {
  const { kind, def } = kindOf(String(req.params.kind));
  const view = await integrationView(kind, def.schema);
  const extra: Record<string, string> = {};
  const token = (view.config as { callbackToken?: string }).callbackToken;
  if (kind === "PAYOUT" && token) extra.webhookUrl = `${(process.env.PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "")}/callback/payout/${token}`;
  res.json({ ...view, modes: def.modes, ...extra });
});

const saveSchema = z.object({
  mode: z.string(),
  name: z.string().trim().max(60).default(""),
  apiKey: z.string().max(2000).optional(),
  apiSecret: z.string().max(2000).optional(),
  config: z.unknown(),
});

integrationsRouter.put("/:kind", async (req, res) => {
  const { kind, def } = kindOf(String(req.params.kind));
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  if (!def.modes.includes(parsed.data.mode)) throw new HttpError(400, `Mode must be one of ${def.modes.join(", ")}`);
  if (parsed.data.mode === "MOCK" && process.env.NODE_ENV === "production") throw new HttpError(400, "Test mode is not allowed on the live server");
  const cfg = def.schema.safeParse(parsed.data.config ?? {});
  if (!cfg.success) throw new HttpError(400, `Settings: ${cfg.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const config = cfg.data as Record<string, unknown>;
  if (kind === "PAYOUT" && !config.callbackToken) config.callbackToken = newCallbackToken();
  await saveIntegration(kind, { ...parsed.data, config });
  await logActivity(req, "INTEGRATION_UPDATED", { userId: req.user!.userId, details: `${kind} → ${parsed.data.mode}` });
  res.json({ ok: true });
});

const bankTestSchema = z.object({
  accountNumber: z.string().regex(/^\d{6,18}$/, "Account number must be 6-18 digits"),
  ifsc: z.string().transform((v) => v.toUpperCase()).pipe(z.string().regex(IFSC_RE, "IFSC must look like SBIN0001234")),
  name: z.string().trim().min(2),
});

integrationsRouter.post("/bank_verify/test", async (req, res) => {
  const parsed = bankTestSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const r = await verifyBankAccount(parsed.data.accountNumber, parsed.data.ifsc, parsed.data.name);
  res.json({ ...r, nameScore: r.nameAtBank ? nameMatchScore(parsed.data.name, r.nameAtBank) : null });
});
