import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { PageLoader } from "../ui/PageLoader";
import { Panel } from "../ui/Card";
import { Button } from "../ui/Button";
import { FormField, compactInputClasses, inputClasses } from "../ui/FormField";
import { errorText } from "../txn/types";
import { Notice } from "./shared";

interface Call {
  method: "GET" | "POST";
  url: string;
  contentType: "JSON" | "FORM";
  bodyTemplate: string;
  successField: string;
  successValues: string;
  errorField: string;
}

interface HttpConfig {
  headers: string;
  timeoutSeconds: number;
  pan: Call & { nameField: string };
  aadhaarOtp: Call & { refIdField: string };
  aadhaarVerify: Call & { nameField: string; dobField: string; genderField: string; addressField: string };
}

interface Settings {
  requiredForServices: boolean;
  ekyc: {
    mode: "OFF" | "MOCK" | "HTTP";
    name: string;
    apiKeyHint: string;
    hasApiKey: boolean;
    hasApiSecret: boolean;
    autoApprove: boolean;
    httpConfig: HttpConfig;
  };
}

type CallKey = "pan" | "aadhaarOtp" | "aadhaarVerify";

const EXTRA: Record<CallKey, { key: string; label: string; placeholder: string }[]> = {
  pan: [{ key: "nameField", label: "Name on PAN field", placeholder: "data.full_name" }],
  aadhaarOtp: [{ key: "refIdField", label: "Reference id field", placeholder: "data.ref_id" }],
  aadhaarVerify: [
    { key: "nameField", label: "Name field", placeholder: "data.name" },
    { key: "dobField", label: "Date of birth field", placeholder: "data.dob" },
    { key: "genderField", label: "Gender field", placeholder: "data.gender" },
    { key: "addressField", label: "Address field", placeholder: "data.address" },
  ],
};

const PLACEHOLDERS: Record<CallKey, string> = {
  pan: "{pan} {name} {dob}",
  aadhaarOtp: "{aadhaar}",
  aadhaarVerify: "{refid} {otp}",
};

function CallForm({ title, k, cfg, onChange }: { title: string; k: CallKey; cfg: HttpConfig; onChange: (c: HttpConfig) => void }) {
  const c = cfg[k] as unknown as Call & Record<string, string>;
  const set = (patch: Record<string, string>) => onChange({ ...cfg, [k]: { ...c, ...patch } });
  return (
    <div className="mb-4 rounded-sm border border-ink-200 p-3">
      <div className="mb-2 text-[13px] font-bold text-ink-700">
        {title} <span className="font-normal text-ink-400">— placeholders {PLACEHOLDERS[k]} {"{apikey} {apisecret} {clientref}"}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-4">
        <FormField label="Method">
          <select value={c.method} onChange={(e) => set({ method: e.target.value })} className={inputClasses}>
            <option>POST</option>
            <option>GET</option>
          </select>
        </FormField>
        <FormField label="URL" className="md:col-span-3">
          <input value={c.url} onChange={(e) => set({ url: e.target.value })} className={inputClasses} placeholder="https://api.vendor.in/..." />
        </FormField>
        {c.method === "POST" && (
          <>
            <FormField label="Body type">
              <select value={c.contentType} onChange={(e) => set({ contentType: e.target.value })} className={inputClasses}>
                <option value="JSON">JSON</option>
                <option value="FORM">Form</option>
              </select>
            </FormField>
            <FormField label="Body" className="md:col-span-3">
              <textarea value={c.bodyTemplate} onChange={(e) => set({ bodyTemplate: e.target.value })} className={`${inputClasses} font-mono`} rows={2} />
            </FormField>
          </>
        )}
        <FormField label="Success field" hint="Empty = any HTTP 2xx">
          <input value={c.successField} onChange={(e) => set({ successField: e.target.value })} className={inputClasses} placeholder="status" />
        </FormField>
        <FormField label="Success values" hint="Comma separated">
          <input value={c.successValues} onChange={(e) => set({ successValues: e.target.value })} className={inputClasses} placeholder="VALID,true" />
        </FormField>
        <FormField label="Error message field">
          <input value={c.errorField} onChange={(e) => set({ errorField: e.target.value })} className={inputClasses} placeholder="message" />
        </FormField>
        {EXTRA[k].map((x) => (
          <FormField key={x.key} label={x.label}>
            <input value={c[x.key] ?? ""} onChange={(e) => set({ [x.key]: e.target.value })} className={inputClasses} placeholder={x.placeholder} />
          </FormField>
        ))}
      </div>
    </div>
  );
}

export function EkycSettings({ onSaved }: { onSaved: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testPan, setTestPan] = useState("");
  const [testName, setTestName] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

  const load = () => {
    api.get("/kyc/settings").then((r) => setS(r.data));
  };
  useEffect(load, []);
  if (!s) return <PageLoader />;
  const e = s.ekyc;
  const setE = (patch: Partial<Settings["ekyc"]>) => setS({ ...s, ekyc: { ...e, ...patch } });

  async function save(ev: FormEvent) {
    ev.preventDefault();
    if (!s) return;
    setSaving(true);
    setMsg(null);
    try {
      await api.put("/kyc/settings", {
        requiredForServices: s.requiredForServices,
        ekyc: { mode: e.mode, name: e.name, autoApprove: e.autoApprove, httpConfig: e.httpConfig, ...(apiKey ? { apiKey } : {}), ...(apiSecret ? { apiSecret } : {}) },
      });
      setApiKey("");
      setApiSecret("");
      setMsg({ ok: true, text: "KYC settings saved." });
      load();
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setSaving(false);
    }
  }

  async function runTest(ev: FormEvent) {
    ev.preventDefault();
    setTestResult(null);
    try {
      const r = await api.post("/kyc/settings/test-pan", { panNumber: testPan, name: testName });
      const d = r.data as { checked: boolean; valid: boolean; nameOnPan: string | null; nameScore: number | null; error?: string };
      setTestResult(
        !d.checked ? `Vendor did not answer: ${d.error}` : d.valid ? `Valid PAN — name on PAN: ${d.nameOnPan ?? "(not returned)"}${d.nameScore !== null ? ` (${d.nameScore}% match)` : ""}` : `Invalid PAN: ${d.error ?? "not found"}`
      );
    } catch (err) {
      setTestResult(errorText(err));
    }
  }

  return (
    <div>
      <Notice msg={msg} />
      <form onSubmit={save}>
        <Panel title="KYC rules">
          <label className="flex items-start gap-2 text-[13px]">
            <input type="checkbox" className="mt-1" checked={s.requiredForServices} onChange={(ev) => setS({ ...s, requiredForServices: ev.target.checked })} />
            <span>
              <b>Approved KYC required for services</b>
              <span className="block text-ink-500">Users without approved KYC cannot do recharge, bill payment, money transfer or AEPS (app, panel and API). Admins are exempt.</span>
            </span>
          </label>
        </Panel>

        <Panel title="eKYC vendor (PAN verification + Aadhaar OTP)">
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label="Mode">
              <select value={e.mode} onChange={(ev) => setE({ mode: ev.target.value as Settings["ekyc"]["mode"] })} className={inputClasses}>
                <option value="OFF">Off — manual review only</option>
                <option value="MOCK">Test mode (fake answers)</option>
                <option value="HTTP">Live — HTTP vendor</option>
              </select>
            </FormField>
            <FormField label="Vendor name">
              <input value={e.name} onChange={(ev) => setE({ name: ev.target.value })} className={inputClasses} required minLength={2} />
            </FormField>
            {e.mode === "HTTP" && (
              <>
                <FormField label="API key" hint={e.hasApiKey ? `Saved: ${e.apiKeyHint} — leave empty to keep` : "Not set"}>
                  <input type="password" value={apiKey} onChange={(ev) => setApiKey(ev.target.value)} className={inputClasses} autoComplete="new-password" />
                </FormField>
                <FormField label="API secret (if the vendor uses one)" hint={e.hasApiSecret ? "Saved — leave empty to keep" : "Not set"}>
                  <input type="password" value={apiSecret} onChange={(ev) => setApiSecret(ev.target.value)} className={inputClasses} autoComplete="new-password" />
                </FormField>
              </>
            )}
          </div>
          {e.mode === "MOCK" && (
            <p className="mt-3 text-[12.5px] text-ink-500">
              Test rules: PAN ending in X = not found; PAN starting with ZZ = different name; Aadhaar ending in 0000 = not linked to a mobile; Aadhaar OTP is 123456.
            </p>
          )}
          {e.mode !== "OFF" && (
            <label className="mt-4 flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-1" checked={e.autoApprove} onChange={(ev) => setE({ autoApprove: ev.target.checked })} />
              <span>
                <b>Approve automatically</b> when the PAN is valid, Aadhaar is verified by OTP, both names match the submitted name and the Aadhaar/PAN is not used on another account.
                Everything else goes to manual review.
              </span>
            </label>
          )}
        </Panel>

        {e.mode === "HTTP" && (
          <Panel title="Vendor API (from the vendor's documentation)">
            <div className="mb-4 grid gap-3 md:grid-cols-4">
              <FormField label="Headers for every call (one per line)" className="md:col-span-3" hint="e.g. x-api-key: {apikey}">
                <textarea value={e.httpConfig.headers} onChange={(ev) => setE({ httpConfig: { ...e.httpConfig, headers: ev.target.value } })} className={`${inputClasses} font-mono`} rows={2} />
              </FormField>
              <FormField label="Timeout (seconds)">
                <input type="number" min={3} max={60} value={e.httpConfig.timeoutSeconds} onChange={(ev) => setE({ httpConfig: { ...e.httpConfig, timeoutSeconds: Number(ev.target.value) } })} className={inputClasses} />
              </FormField>
            </div>
            <CallForm title="PAN verification" k="pan" cfg={e.httpConfig} onChange={(c) => setE({ httpConfig: c })} />
            <CallForm title="Aadhaar — send OTP" k="aadhaarOtp" cfg={e.httpConfig} onChange={(c) => setE({ httpConfig: c })} />
            <CallForm title="Aadhaar — verify OTP" k="aadhaarVerify" cfg={e.httpConfig} onChange={(c) => setE({ httpConfig: c })} />
          </Panel>
        )}
        <div className="mb-5">
          <Button type="submit" loading={saving}>
            Save KYC settings
          </Button>
        </div>
      </form>

      {e.mode !== "OFF" && (
        <Panel title="Test PAN verification (uses the saved settings)">
          <form onSubmit={runTest} className="flex flex-wrap items-center gap-2">
            <input value={testPan} onChange={(ev) => setTestPan(ev.target.value.toUpperCase().slice(0, 10))} placeholder="PAN" className={`${compactInputClasses} w-36`} required />
            <input value={testName} onChange={(ev) => setTestName(ev.target.value)} placeholder="Name" className={`${compactInputClasses} w-56`} required />
            <Button type="submit" size="sm">
              Check
            </Button>
          </form>
          {testResult && <div className="mt-2 text-[13px]">{testResult}</div>}
        </Panel>
      )}
    </div>
  );
}
