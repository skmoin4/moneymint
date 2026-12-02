import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../../api/client";
import { PageLoader } from "../ui/PageLoader";
import { Panel } from "../ui/Card";
import { Button } from "../ui/Button";
import { FormField, inputClasses } from "../ui/FormField";
import { errorText } from "../txn/types";

// One vendor integration (Admin → Integrations), described by a definition: mode, keys,
// kind-specific settings and the vendor API calls (URL, body, reply fields).

export interface FieldDef {
  key: string;
  label: string;
  type: "number" | "text" | "checkbox" | "textarea" | "select" | "password";
  hint?: string;
  options?: [string, string][];
  /** Shown only for these modes (default: all except OFF). */
  modes?: string[];
}

export interface CallDef {
  key: string;
  title: string;
  placeholders: string;
  extra: { key: string; label: string; placeholder?: string }[];
}

export interface KindDef {
  kind: string;
  title: string;
  description: ReactNode;
  modeLabels: Record<string, string>;
  modeHelp?: Record<string, ReactNode>;
  fields: FieldDef[];
  calls: CallDef[];
  apiKeyLabel?: string;
  apiSecretLabel?: string;
  /** Modes that use the HTTP call editors / keys (default ["HTTP"]). */
  httpModes?: string[];
  test?: ReactNode;
}

type Cfg = Record<string, unknown>;
type CallCfg = Record<string, string>;

function CallEditor({ def, value, onChange }: { def: CallDef; value: CallCfg; onChange: (v: CallCfg) => void }) {
  const set = (patch: CallCfg) => onChange({ ...value, ...patch });
  return (
    <div className="mb-4 rounded-sm border border-ink-200 p-3">
      <div className="mb-2 text-[13px] font-bold text-ink-700">
        {def.title} <span className="font-normal text-ink-400">— placeholders {def.placeholders}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-4">
        <FormField label="Method">
          <select value={value.method ?? "POST"} onChange={(e) => set({ method: e.target.value })} className={inputClasses}>
            <option>POST</option>
            <option>GET</option>
          </select>
        </FormField>
        <FormField label="URL" className="md:col-span-3">
          <input value={value.url ?? ""} onChange={(e) => set({ url: e.target.value })} className={inputClasses} placeholder="https://api.vendor.in/..." />
        </FormField>
        {(value.method ?? "POST") === "POST" && (
          <>
            <FormField label="Body type">
              <select value={value.contentType ?? "JSON"} onChange={(e) => set({ contentType: e.target.value })} className={inputClasses}>
                <option value="JSON">JSON</option>
                <option value="FORM">Form</option>
              </select>
            </FormField>
            <FormField label="Body" className="md:col-span-3">
              <textarea value={value.bodyTemplate ?? ""} onChange={(e) => set({ bodyTemplate: e.target.value })} className={`${inputClasses} font-mono`} rows={2} />
            </FormField>
          </>
        )}
        <FormField label="Success field" hint="Path in the JSON reply; empty = any HTTP 2xx">
          <input value={value.successField ?? ""} onChange={(e) => set({ successField: e.target.value })} className={inputClasses} placeholder="status" />
        </FormField>
        <FormField label="Success values" hint="Comma separated">
          <input value={value.successValues ?? ""} onChange={(e) => set({ successValues: e.target.value })} className={inputClasses} placeholder="SUCCESS" />
        </FormField>
        <FormField label="Error message field">
          <input value={value.errorField ?? ""} onChange={(e) => set({ errorField: e.target.value })} className={inputClasses} placeholder="message" />
        </FormField>
        {def.extra.map((x) => (
          <FormField key={x.key} label={x.label}>
            <input value={value[x.key] ?? ""} onChange={(e) => set({ [x.key]: e.target.value })} className={inputClasses} placeholder={x.placeholder} />
          </FormField>
        ))}
      </div>
    </div>
  );
}

export function IntegrationForm({ def }: { def: KindDef }) {
  const [data, setData] = useState<{ mode: string; name: string; apiKeyHint: string; hasApiKey: boolean; hasApiSecret: boolean; config: Cfg; modes: string[] } | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => {
    api.get(`/admin/integrations/${def.kind.toLowerCase()}`).then((r) => setData(r.data));
  };
  useEffect(load, [def.kind]);
  if (!data) return <PageLoader />;
  const cfg = data.config;
  const setCfg = (patch: Cfg) => setData({ ...data, config: { ...cfg, ...patch } });
  const httpModes = def.httpModes ?? ["HTTP"];
  const isHttp = httpModes.includes(data.mode);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!data) return;
    setSaving(true);
    setMsg(null);
    try {
      await api.put(`/admin/integrations/${def.kind.toLowerCase()}`, { mode: data.mode, name: data.name, config: data.config, ...(apiKey ? { apiKey } : {}), ...(apiSecret ? { apiSecret } : {}) });
      setApiKey("");
      setApiSecret("");
      setMsg({ ok: true, text: "Saved." });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setSaving(false);
    }
  }

  const visible = (f: FieldDef) => (f.modes ? f.modes.includes(data.mode) : data.mode !== "OFF");
  return (
    <div>
      <p className="mb-4 text-[13px] text-ink-600">{def.description}</p>
      {msg && <div className={`mb-3 rounded-sm border px-3 py-2 text-[13px] ${msg.ok ? "border-brand-200 bg-brand-50 text-brand-700" : "border-red-200 bg-red-50 text-red-700"}`}>{msg.text}</div>}
      <form onSubmit={save}>
        <Panel title={def.title}>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label="Mode">
              <select value={data.mode} onChange={(e) => setData({ ...data, mode: e.target.value })} className={inputClasses}>
                {data.modes.map((m) => (
                  <option key={m} value={m}>
                    {def.modeLabels[m] ?? m}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Provider name">
              <input value={data.name} onChange={(e) => setData({ ...data, name: e.target.value })} className={inputClasses} maxLength={60} />
            </FormField>
            {isHttp && def.apiKeyLabel !== "" && (
              <FormField label={def.apiKeyLabel ?? "API key"} hint={data.hasApiKey ? `Saved: ${data.apiKeyHint} — leave empty to keep` : "Not set"}>
                <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={inputClasses} autoComplete="new-password" />
              </FormField>
            )}
            {isHttp && def.apiSecretLabel && (
              <FormField label={def.apiSecretLabel} hint={data.hasApiSecret ? "Saved — leave empty to keep" : "Not set"}>
                <input type="password" value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} className={inputClasses} autoComplete="new-password" />
              </FormField>
            )}
            {def.fields.filter(visible).map((f) =>
              f.type === "checkbox" ? (
                <label key={f.key} className="flex items-start gap-2 text-[13px] md:col-span-2">
                  <input type="checkbox" className="mt-1" checked={Boolean(cfg[f.key])} onChange={(e) => setCfg({ [f.key]: e.target.checked })} />
                  <span>
                    <b>{f.label}</b>
                    {f.hint && <span className="block text-ink-500">{f.hint}</span>}
                  </span>
                </label>
              ) : (
                <FormField key={f.key} label={f.label} hint={f.hint} className={f.type === "textarea" ? "md:col-span-2" : undefined}>
                  {f.type === "select" ? (
                    <select value={String(cfg[f.key] ?? "")} onChange={(e) => setCfg({ [f.key]: e.target.value })} className={inputClasses}>
                      {f.options!.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  ) : f.type === "textarea" ? (
                    <textarea value={String(cfg[f.key] ?? "")} onChange={(e) => setCfg({ [f.key]: e.target.value })} className={`${inputClasses} font-mono`} rows={3} />
                  ) : (
                    <input
                      type={f.type === "number" ? "number" : f.type === "password" ? "password" : "text"}
                      step="any"
                      value={String(cfg[f.key] ?? "")}
                      onChange={(e) => setCfg({ [f.key]: f.type === "number" ? Number(e.target.value) : e.target.value })}
                      className={inputClasses}
                    />
                  )}
                </FormField>
              )
            )}
          </div>
          {def.modeHelp?.[data.mode] && <div className="mt-3 text-[12.5px] text-ink-500">{def.modeHelp[data.mode]}</div>}
        </Panel>

        {isHttp && def.calls.length > 0 && (
          <Panel title="Vendor API (from the vendor's documentation)">
            <div className="mb-4 grid gap-3 md:grid-cols-4">
              <FormField label="Headers for every call (one per line)" className="md:col-span-3" hint="e.g. x-api-key: {apikey}">
                <textarea value={String(cfg.headers ?? "")} onChange={(e) => setCfg({ headers: e.target.value })} className={`${inputClasses} font-mono`} rows={2} />
              </FormField>
              <FormField label="Timeout (seconds)">
                <input type="number" min={3} max={60} value={Number(cfg.timeoutSeconds ?? 30)} onChange={(e) => setCfg({ timeoutSeconds: Number(e.target.value) })} className={inputClasses} />
              </FormField>
            </div>
            {def.calls.map((c) => (
              <CallEditor key={c.key} def={c} value={(cfg[c.key] as CallCfg) ?? {}} onChange={(v) => setCfg({ [c.key]: v })} />
            ))}
          </Panel>
        )}
        <div className="mb-5">
          <Button type="submit" loading={saving}>
            Save
          </Button>
        </div>
      </form>
      {data.mode !== "OFF" && def.test}
    </div>
  );
}
