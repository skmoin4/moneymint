/**
 * A stand-in for a fingerprint device's RD service (UIDAI "Registered Device"), for testing
 * AEPS capture in the panel without a device.  node scripts/fake-rdservice.mjs   (:11100)
 *
 * Answers the RD service protocol the way Mantra / Morpho / Startek services do:
 *   RDSERVICE  /         → device status + interface paths
 *   DEVICEINFO /rd/info  → DeviceInfo
 *   CAPTURE    /rd/capture (body: PidOptions XML) → PidData XML (errCode 0, fake encrypted blocks)
 * FAKE_RD_FAIL=1 makes every capture fail with errCode 700 ("Capture timed out").
 * It sends CORS + Private-Network headers so a browser page can call it.
 */
import net from "net";
import crypto from "crypto";

// Node's HTTP parser refuses custom methods (RDSERVICE, CAPTURE...), so this speaks HTTP/1.1
// over a plain TCP socket — just enough for one request per connection.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "RDSERVICE, DEVICEINFO, CAPTURE, GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Private-Network": "true",
};
const deviceInfo = '<DeviceInfo dpId="FAKE.TEST" rdsId="FAKE.WIN.001" rdsVer="1.0.0" mi="FAKE100" mc="MIIFAKECERT" dc="00000000-0000-0000-0000-000000000000"><additional_info><Param name="srno" value="1234567"/></additional_info></DeviceInfo>';

function reply(sock, status, body = "", type = "text/xml") {
  const head = [`HTTP/1.1 ${status}`, `Content-Type: ${type}`, `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close", ...Object.entries(cors).map(([k, v]) => `${k}: ${v}`)];
  sock.end(head.join("\r\n") + "\r\n\r\n" + body);
}

function handle(sock, method, body) {
  if (method === "OPTIONS") return reply(sock, "204 No Content");
  if (method === "RDSERVICE") return reply(sock, "200 OK", '<RDService status="READY" info="Fake RD Service"><Interface id="DEVICEINFO" path="/rd/info"/><Interface id="CAPTURE" path="/rd/capture"/></RDService>');
  if (method === "DEVICEINFO") return reply(sock, "200 OK", deviceInfo);
  if (method === "CAPTURE") {
    console.log("capture with", body.slice(0, 120));
    if (process.env.FAKE_RD_FAIL) return reply(sock, "200 OK", '<PidData><Resp errCode="700" errInfo="Capture timed out" fCount="0" fType="2" nmPoints="0" qScore="0"/></PidData>');
    const b64 = (n) => crypto.randomBytes(n).toString("base64");
    return reply(
      sock,
      "200 OK",
      `<PidData><Resp errCode="0" errInfo="Success" fCount="1" fType="2" nmPoints="38" qScore="72"/>${deviceInfo}` +
        `<Skey ci="20250930">${b64(256)}</Skey><Hmac>${b64(48)}</Hmac><Data type="X">${b64(600)}</Data></PidData>`
    );
  }
  reply(sock, "405 Method Not Allowed");
}

net
  .createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = buf.subarray(0, end).toString();
      const method = head.split(" ")[0].toUpperCase();
      const len = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
      if (buf.length - end - 4 < len) return;
      handle(sock, method, buf.subarray(end + 4, end + 4 + len).toString());
    });
    sock.on("error", () => null);
  })
  .listen(11100, "127.0.0.1", () => console.log("fake RD service on http://127.0.0.1:11100"));
