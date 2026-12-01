/**
 * Local stand-ins for an SMS provider and Firebase Cloud Messaging, for testing
 * services/sms.ts and services/push.ts without accounts.  node scripts/fake-messaging.mjs  (:4400)
 *
 * SMS:  POST /sms  JSON {sender, mobile, message, template_id, entity_id}, header "authkey: test-sms-key"
 *       → 200 {"type":"success","request_id":"..."} ; numbers ending 0000 → 400 {"type":"error","message":"Invalid mobile"}
 *       Configure the gateway: URL http://localhost:4400/sms, POST JSON, header "authkey: {apikey}",
 *       body {"sender":"{senderid}","mobile":"{mobile}","message":"{message}","template_id":"{templateid}","entity_id":"{entityid}"},
 *       success field "type" = "success", message id field "request_id", error field "message".
 * FCM:  POST /token (OAuth JWT-bearer; the JWT signature is verified with FAKE_FCM_PUBLIC_KEY, a PEM file path)
 *       POST /v1/projects/:id/messages:send — tokens starting "dead-" answer 404 UNREGISTERED.
 *       Run the backend with FCM_API_BASE=http://localhost:4400 and a service account whose token_uri is
 *       http://localhost:4400/token.
 * GET /received → everything received (for assertions).
 */
import http from "http";
import crypto from "crypto";
import fs from "fs";

const received = { sms: [], push: [] };
const publicKey = process.env.FAKE_FCM_PUBLIC_KEY ? fs.readFileSync(process.env.FAKE_FCM_PUBLIC_KEY, "utf8") : null;
const tokens = new Set();

http
  .createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const send = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    const url = new URL(req.url, "http://x");

    if (url.pathname === "/received") return send(200, received);

    if (url.pathname === "/sms" && req.method === "POST") {
      if (req.headers.authkey !== "test-sms-key") return send(401, { type: "error", message: "Authentication failure" });
      const p = JSON.parse(body || "{}");
      received.sms.push(p);
      if (String(p.mobile).endsWith("0000")) return send(400, { type: "error", message: "Invalid mobile" });
      return send(200, { type: "success", request_id: `req_${crypto.randomBytes(4).toString("hex")}` });
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const assertion = new URLSearchParams(body).get("assertion") ?? "";
      const [h, c, s] = assertion.split(".");
      if (publicKey) {
        const ok = crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
        if (!ok) return send(400, { error: "invalid_grant", error_description: "Invalid JWT signature" });
      }
      const claims = JSON.parse(Buffer.from(c, "base64").toString());
      if (claims.scope !== "https://www.googleapis.com/auth/firebase.messaging") return send(400, { error: "invalid_scope" });
      const t = `ya29.fake_${crypto.randomBytes(6).toString("hex")}`;
      tokens.add(t);
      return send(200, { access_token: t, expires_in: 3599, token_type: "Bearer" });
    }

    const m = url.pathname.match(/^\/v1\/projects\/([^/]+)\/messages:send$/);
    if (m && req.method === "POST") {
      const auth = (req.headers.authorization ?? "").replace("Bearer ", "");
      if (!tokens.has(auth)) return send(401, { error: { status: "UNAUTHENTICATED", message: "bad token" } });
      const p = JSON.parse(body);
      if (String(p.message?.token).startsWith("dead-")) {
        return send(404, { error: { code: 404, status: "NOT_FOUND", message: "Requested entity was not found.", details: [{ errorCode: "UNREGISTERED" }] } });
      }
      received.push.push(p.message);
      return send(200, { name: `projects/${m[1]}/messages/${Date.now()}` });
    }
    send(404, {});
  })
  .listen(4400, () => console.log("fake messaging on :4400"));
