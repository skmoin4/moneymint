import dns from "dns";
import net from "net";
import { Agent, fetch as undiciFetch } from "undici";
import { isPrivateIp } from "./safeUrl";

/**
 * fetch() for URLs typed in by users (partner callback URLs). The address is checked at the
 * moment of connecting — not only when the URL is saved — so a hostname that later resolves
 * to an internal address (DNS rebinding) is refused. Redirects are not followed (a public
 * URL could otherwise redirect into our network).
 */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => isPrivateIp(a.address));
    if (bad) return callback(Object.assign(new Error(`${hostname} resolves to a private address`), { code: "EPRIVATE" }), "", 0);
    if ((options as dns.LookupOptions).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

const publicAgent = new Agent({ connect: { lookup: guardedLookup } });

export async function safeFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}) {
  const u = new URL(url);
  if (process.env.ALLOW_PRIVATE_CALLBACKS !== "true" && net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && isPrivateIp(u.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error("URL points to a private or local address");
  }
  return undiciFetch(url, {
    method: init.method ?? "GET",
    headers: init.headers,
    body: init.body,
    redirect: "manual",
    signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
    ...(process.env.ALLOW_PRIVATE_CALLBACKS === "true" ? {} : { dispatcher: publicAgent }),
  });
}
