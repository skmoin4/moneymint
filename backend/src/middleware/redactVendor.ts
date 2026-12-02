import type { Request, Response, NextFunction } from "express";

/**
 * Which vendor (API provider) handles a transaction, what it answered, our reference with it and
 * the margin it pays us are the platform's business — not the retailer's, distributor's or master
 * distributor's. For every logged-in user except the admin these fields are removed from JSON
 * responses, wherever they appear (transactions, complaints, dashboards…), so a new endpoint can't
 * leak them by accident. The operator reference (`providerRefId`) stays: it is on the receipt.
 */
export const VENDOR_FIELDS = new Set([
  "apiProvider",
  "apiProviderId",
  "apiResponse",
  "vendorRefId",
  "vendorRef",
  "vendorCommission",
  "vendorMargin",
  "routingRuleId",
]);

function strip(value: unknown, depth: number): unknown {
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => strip(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Date, Decimal… serialise themselves
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!VENDOR_FIELDS.has(k)) out[k] = strip(v, depth + 1);
  }
  return out;
}

export function redactVendorData(req: Request, res: Response, next: NextFunction) {
  const json = res.json.bind(res);
  res.json = (body: unknown) => (req.user && req.user.role !== "ADMIN" ? json(strip(body, 0)) : json(body));
  next();
}
