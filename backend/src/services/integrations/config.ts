import type { ZodType } from "zod";
import { prisma } from "../../config/prisma";

export type IntegrationKind = "BANK_VERIFY" | "PAYOUT" | "AEPS" | "WHATSAPP" | "EMAIL";

export async function getIntegration(kind: IntegrationKind) {
  return prisma.integrationConfig.findUnique({ where: { kind } });
}

/** The integration with its config parsed (defaults filled in). */
export async function loadIntegration<T>(kind: IntegrationKind, schema: ZodType<T>) {
  const row = await getIntegration(kind);
  return {
    mode: row?.mode ?? "OFF",
    name: row?.name ?? "",
    apiKey: row?.apiKey ?? "",
    apiSecret: row?.apiSecret ?? "",
    config: schema.parse(row?.config ?? {}),
  };
}

const hint = (v: string) => (v ? `${v.slice(0, 3)}${"*".repeat(Math.min(10, Math.max(3, v.length - 3)))}` : "");

/** For the admin page: secrets are never returned, only whether they are set. */
export async function integrationView<T>(kind: IntegrationKind, schema: ZodType<T>) {
  const i = await loadIntegration(kind, schema);
  return { kind, mode: i.mode, name: i.name, apiKeyHint: hint(i.apiKey), hasApiKey: Boolean(i.apiKey), hasApiSecret: Boolean(i.apiSecret), config: i.config };
}

export async function saveIntegration(kind: IntegrationKind, data: { mode: string; name: string; apiKey?: string; apiSecret?: string; config: unknown }) {
  const fields = {
    mode: data.mode,
    name: data.name,
    config: data.config as object,
    ...(data.apiKey ? { apiKey: data.apiKey } : {}),
    ...(data.apiSecret ? { apiSecret: data.apiSecret } : {}),
  };
  await prisma.integrationConfig.upsert({ where: { kind }, update: fields, create: { kind, ...fields } });
}
