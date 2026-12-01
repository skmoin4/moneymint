import { prisma } from "../config/prisma";
import type { Operator, Prisma, RoutingRule } from "../generated/prisma/client";

/**
 * Custom API routing ("API Switching"): decides which vendors a transaction is sent to, in
 * which order. Without a matching rule the operator's normal API 1→5 chain is used.
 *
 * Rules are checked by priority (lowest first); the first active rule whose conditions all
 * match wins. A rule's vendors are used only where they are mapped (and active) for the
 * operator — that mapping carries the vendor's operator code and margin. If none of a rule's
 * vendors can serve the operator the rule is skipped. Failover rules are unchanged: the
 * engine still moves to the next vendor only when the previous one provably did not get the
 * request.
 */

const MOBILE_TYPES = new Set(["PREPAID", "POSTPAID"]);

type PrefixRow = { prefix: string; circle: { id: string; code: string; name: string } | null };
let prefixCache: { at: number; rows: PrefixRow[] } | null = null;

async function prefixes() {
  if (!prefixCache || Date.now() - prefixCache.at > 60_000) {
    const rows = await prisma.operatorPrefix.findMany({
      where: { circleId: { not: null } },
      select: { prefix: true, circle: { select: { id: true, code: true, name: true } } },
    });
    prefixCache = { at: Date.now(), rows };
  }
  return prefixCache.rows;
}

/** Number series changed (admin edited prefixes) — re-read on the next lookup. */
export function clearPrefixCache() {
  prefixCache = null;
}

/** Circle of a mobile number from the number-series table (longest prefix wins). */
export async function detectCircle(identifier: string, operatorType: string) {
  if (!MOBILE_TYPES.has(operatorType)) return null;
  const digits = identifier.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return null;
  let best: PrefixRow | null = null;
  for (const p of await prefixes()) {
    if (digits.startsWith(p.prefix) && (!best || p.prefix.length > best.prefix.length)) best = p;
  }
  return best?.circle ?? null;
}

/** Minutes since midnight, India time (rules are written in IST whatever the server's zone). */
export function istMinutes(now = new Date()) {
  return Math.floor(((now.getTime() + 330 * 60_000) % 86_400_000) / 60_000);
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export interface RouteInput {
  userId: string;
  operator: Pick<Operator, "id" | "code" | "type">;
  amount: number;
  circleId: string | null;
  source: string;
  now?: Date;
}

/** Which condition failed (for the admin's "Test routing" explanation); null = matches. */
export function ruleMismatch(rule: RoutingRule, t: RouteInput): string | null {
  if (rule.operatorId && rule.operatorId !== t.operator.id) return "operator";
  if (!rule.operatorId && rule.operatorType && rule.operatorType !== t.operator.type) return "operator type";
  if (rule.circleId && rule.circleId !== t.circleId) return "circle";
  if (rule.minAmount !== null && t.amount < Number(rule.minAmount)) return "amount below minimum";
  if (rule.maxAmount !== null && t.amount > Number(rule.maxAmount)) return "amount above maximum";
  if (rule.amountList) {
    const list = rule.amountList.split(",").map((v) => Number(v.trim())).filter((v) => v > 0);
    if (list.length && !list.includes(t.amount)) return "amount not in list";
  }
  if (rule.userId && rule.userId !== t.userId) return "user";
  if (rule.source && rule.source !== t.source) return "source";
  if (rule.timeFrom && rule.timeTo) {
    const now = istMinutes(t.now);
    const from = toMin(rule.timeFrom);
    const to = toMin(rule.timeTo);
    const inside = from <= to ? now >= from && now < to : now >= from || now < to; // window may cross midnight
    if (!inside) return "time";
  }
  return null;
}

const mappingInclude = { apiProvider: true } satisfies Prisma.OperatorApiMappingInclude;
export type RouteMapping = Prisma.OperatorApiMappingGetPayload<{ include: typeof mappingInclude }>;

export interface RouteDecision {
  chain: RouteMapping[];
  rule: RoutingRule | null;
  /** Rules that matched every condition but were skipped (none of their vendors serve the operator). */
  skipped: { rule: RoutingRule; reason: string }[];
}

export async function resolveRoute(t: RouteInput): Promise<RouteDecision> {
  const [mappings, rules] = await Promise.all([
    prisma.operatorApiMapping.findMany({
      where: { operatorId: t.operator.id, isActive: true },
      orderBy: { priority: "asc" },
      include: mappingInclude,
    }),
    prisma.routingRule.findMany({ where: { isActive: true }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] }),
  ]);
  const skipped: RouteDecision["skipped"] = [];

  for (const rule of rules) {
    if (ruleMismatch(rule, t)) continue;
    const chosen = rule.providerIds.map((pid) => mappings.find((m) => m.apiProviderId === pid)).filter((m): m is RouteMapping => Boolean(m));
    if (!chosen.length) {
      skipped.push({ rule, reason: "none of its vendors is mapped to this operator" });
      continue;
    }
    const chain = rule.exclusive ? chosen : [...chosen, ...mappings.filter((m) => !chosen.includes(m))];
    return { chain, rule, skipped };
  }
  return { chain: mappings, rule: null, skipped };
}

/** Counts how often each rule is used (shown in the rules list). Fire-and-forget. */
export function recordRuleHit(ruleId: string) {
  void prisma.routingRule
    .update({ where: { id: ruleId }, data: { matchCount: { increment: 1 }, lastMatchedAt: new Date() } })
    .catch(() => null);
}
