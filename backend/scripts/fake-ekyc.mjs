/**
 * Local stand-in for an eKYC vendor (PAN verification + Aadhaar OTP), for testing the
 * "HTTP" eKYC mode without an account.  node scripts/fake-ekyc.mjs   (:4401)
 *
 * All calls need header "x-api-key: test-ekyc-key"; JSON in, JSON out.
 *   POST /pan/verify   {pan, name}  → {"status":"VALID","data":{"full_name":"..."}}; PAN ending X → {"status":"INVALID","message":"PAN not found"}
 *   POST /aadhaar/otp  {aadhaar}    → {"success":true,"data":{"ref_id":"..."}}; ending 0000 → {"success":false,"message":"Mobile not linked"}
 *   POST /aadhaar/verify {ref_id, otp} → OTP 654321: {"success":true,"data":{"name":"ASHA VERMA","dob":"1992-04-01","gender":"F","address":{"city":"Delhi"}}}
 * Settings to use (eKYC Settings → HTTP): header "x-api-key: {apikey}";
 *   PAN:     URL http://localhost:4401/pan/verify, body {"pan":"{pan}","name":"{name}"}, success field status = VALID, name field data.full_name, error field message
 *   OTP:     URL http://localhost:4401/aadhaar/otp, body {"aadhaar":"{aadhaar}"}, success field success = true, ref id field data.ref_id, error field message
 *   Verify:  URL http://localhost:4401/aadhaar/verify, body {"ref_id":"{refid}","otp":"{otp}"}, success field success = true,
 *            name data.name, dob data.dob, gender data.gender, address data.address, error field message
 * GET /received → requests received (for assertions).
 */
import http from "http";
import crypto from "crypto";

const received = [];
const refs = new Map();

http
  .createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const send = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.url === "/received") return send(200, received);
    if (req.headers["x-api-key"] !== "test-ekyc-key") return send(401, { message: "Invalid API key" });
    const p = JSON.parse(body || "{}");
    received.push({ path: req.url, body: p });
    if (req.url === "/pan/verify") {
      if (String(p.pan).endsWith("X")) return send(200, { status: "INVALID", message: "PAN not found" });
      return send(200, { status: "VALID", data: { full_name: String(p.name).toUpperCase(), pan: p.pan } });
    }
    if (req.url === "/aadhaar/otp") {
      if (String(p.aadhaar).endsWith("0000")) return send(200, { success: false, message: "Mobile not linked" });
      const ref = crypto.randomBytes(5).toString("hex");
      refs.set(ref, true);
      return send(200, { success: true, data: { ref_id: ref } });
    }
    if (req.url === "/aadhaar/verify") {
      if (!refs.has(p.ref_id)) return send(200, { success: false, message: "Invalid reference" });
      if (p.otp !== "654321") return send(200, { success: false, message: "Invalid OTP" });
      return send(200, { success: true, data: { name: "ASHA VERMA", dob: "1992-04-01", gender: "F", address: { city: "Delhi", pincode: "110001" } } });
    }
    send(404, { message: "not found" });
  })
  .listen(4401, () => console.log("fake eKYC on :4401"));
