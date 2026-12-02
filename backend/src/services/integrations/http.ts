import crypto from "crypto";
import { z } from "zod";
import { readPath, renderTemplate } from "../providerClient";

/**
 * A vendor API call described as data (URL, body template, headers, which reply field means
 * success) — shared by bank verification, payouts and WhatsApp, like the SMS gateway and the
 * recharge "API Parsing Setting". Placeholders are filled from `vars`.
 */
export const callSchema = z.object({
  method: z.enum(["GET", "POST"]).default("POST"),
  url: z.string().max(2000).default(""),
  contentType: z.enum(["JSON", "FORM"]).default("JSON"),
  bodyTemplate: z.string().max(4000).optional().default(""),
  // Success: HTTP 2xx and successField (if set) holds one of successValues.
  successField: z.string().max(200).optional().default(""),
  successValues: z.string().max(300).optional().default(""),
  errorField: z.string().max(200).optional().default(""),
});
export type CallSpec = z.infer<typeof callSchema>;

export interface CallResult {
  /** false = the request provably never reached the vendor (refused / bad URL / no URL). */
  delivered: boolean;
  /** false = no definite answer (timeout, connection dropped, non-2xx). */
  answered: boolean;
  success: boolean;
  status?: number;
  json?: unknown;
  text?: string;
  error?: string;
}

const NOT_DELIVERED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL"]);

export function parseHeaders(text: string, vars: Record<string, string>) {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim()] = renderTemplate(line.slice(i + 1).trim(), vars, "raw");
  }
  return headers;
}

export async function callVendor(spec: CallSpec, vars: Record<string, string>, opts: { headers?: string; timeoutSeconds?: number } = {}): Promise<CallResult> {
  if (!spec.url.trim()) return { delivered: false, answered: false, success: false, error: "Vendor URL not configured" };
  const all = { clientref: crypto.randomUUID(), ...vars };
  const headers = parseHeaders(opts.headers ?? "", all);
  let body: string | undefined;
  if (spec.method === "POST") {
    body = renderTemplate(spec.bodyTemplate, all, spec.contentType === "JSON" ? "json" : "form");
    headers["Content-Type"] ??= spec.contentType === "JSON" ? "application/json" : "application/x-www-form-urlencoded";
  }
  const timeout = (opts.timeoutSeconds ?? 30) * 1000;
  let res: Response;
  try {
    res = await fetch(renderTemplate(spec.url.trim(), all, "url"), { method: spec.method, headers, body, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    const code = err.cause?.code ?? "";
    if (NOT_DELIVERED.has(code) || /invalid url|bad port/i.test(`${err.message} ${err.cause?.message ?? ""}`)) {
      return { delivered: false, answered: false, success: false, error: `Vendor not reachable (${code || err.message})` };
    }
    const why = err.name === "TimeoutError" ? `No reply within ${timeout / 1000}s` : `Connection error: ${code || err.message}`;
    return { delivered: true, answered: false, success: false, error: why };
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const field = spec.successField && json !== undefined ? readPath(json, spec.successField) : undefined;
  const values = spec.successValues.split(",").map((v) => v.trim().toUpperCase()).filter(Boolean);
  const success = res.ok && (!spec.successField || (field !== undefined && values.includes(String(field).toUpperCase())));
  const errField = spec.errorField && json !== undefined ? readPath(json, spec.errorField) : undefined;
  return {
    delivered: true,
    answered: res.ok,
    success,
    status: res.status,
    json,
    text,
    error: success ? undefined : String(errField ?? (text.slice(0, 200) || `HTTP ${res.status}`)),
  };
}

export const pick = (json: unknown, path: string) => {
  if (!path || json === undefined) return null;
  const v = readPath(json, path);
  return v === undefined || v === null || v === "" ? null : typeof v === "object" ? JSON.stringify(v) : String(v);
};
