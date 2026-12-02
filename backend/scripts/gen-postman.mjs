/**
 * Regenerates docs/app-api/MoneyMint-App.postman_collection.json from openapi.yaml.
 *   node scripts/gen-postman.mjs      (needs network for npx the first time)
 * Adds: collection description, baseUrl/bearerToken variables, the X-Client-Source: APP
 * header on every request, and a test script on login / OTP verify that saves the token.
 */
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const spec = path.join(root, "docs/app-api/openapi.yaml");
const out = path.join(root, "docs/app-api/MoneyMint-App.postman_collection.json");
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pm-")), "pm.json");

execFileSync(
  "npx",
  ["-y", "openapi-to-postmanv2@4.24.0", "-s", spec, "-o", tmp, "-p", "-O", "folderStrategy=Tags,requestParametersResolution=Example,exampleParametersResolution=Example"],
  { stdio: "ignore" }
);

const d = JSON.parse(fs.readFileSync(tmp, "utf8"));
d.info.description =
  "MoneyMint app API. 1) Set baseUrl. 2) Run Auth → Login (or OTP request + verify) — the token is saved to bearerToken automatically. 3) Call anything else. See docs/app-api/APP_INTEGRATION.md.";
d.variable = [
  { key: "baseUrl", value: "http://localhost:4000" },
  { key: "bearerToken", value: "" },
];
d.event = [{ listen: "prerequest", script: { type: "text/javascript", exec: ["pm.request.headers.upsert({ key: 'X-Client-Source', value: 'APP' });"] } }];
const save = [
  "const j = pm.response.json();",
  "if (j && j.token) { pm.collectionVariables.set('bearerToken', j.token); console.log('Saved bearerToken'); }",
  "if (j && j.refreshToken) { pm.collectionVariables.set('refreshToken', j.refreshToken); console.log('Saved refreshToken'); }",
];
let count = 0;
(function walk(items) {
  for (const it of items) {
    if (it.item) {
      walk(it.item);
      continue;
    }
    count++;
    const url = it.request.url;
    const p = typeof url === "object" ? (url.path ?? []).join("/") : String(url);
    if (["auth/login", "auth/otp/verify", "auth/login/2fa", "auth/refresh", "auth/password/change"].includes(p)) it.event = [{ listen: "test", script: { type: "text/javascript", exec: save } }];
    // Refresh / logout send the saved refresh token.
    if ((p === "auth/refresh" || p === "auth/logout") && it.request.body) it.request.body.raw = JSON.stringify({ refreshToken: "{{refreshToken}}" }, null, 2);
  }
})(d.item);
fs.writeFileSync(out, JSON.stringify(d, null, 2));
console.log(`Postman collection written: ${count} requests`);
