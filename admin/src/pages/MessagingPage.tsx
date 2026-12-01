import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Modal } from "../components/ui/Modal";
import { FormField, inputClasses, compactInputClasses } from "../components/ui/FormField";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { Badge } from "../components/ui/Badge";
import { Pagination } from "../components/ui/Pagination";
import { errorText, formatStamp } from "../components/txn/types";

// Admin "SMS & Push": SMS gateway (any HTTP provider, configured as data), DLT templates,
// test sends, SMS logs, and Firebase push status / test / logs.

type Tab = "SMS Gateway" | "SMS Templates" | "SMS Logs" | "Push Notifications";
const TABS: Tab[] = ["SMS Gateway", "SMS Templates", "SMS Logs", "Push Notifications"];

interface HttpConfig {
  method: "GET" | "POST";
  url: string;
  contentType: "FORM" | "JSON";
  bodyTemplate: string;
  headers: string;
  timeoutSeconds: number;
  mobileFormat: "10" | "91";
  varsSeparator: string;
  successField: string;
  successValues: string;
  messageIdField: string;
  errorField: string;
}

interface Gateway {
  mode: "MOCK" | "HTTP";
  name: string;
  senderId: string;
  entityId: string;
  apiKeyHint: string;
  hasApiKey: boolean;
  httpConfig: HttpConfig;
}

interface Template {
  purpose: string;
  label: string;
  defaultContent: string;
  content: string;
  variables: string[];
  dltTemplateId: string | null;
  vendorTemplateId: string | null;
  isActive: boolean;
}

interface SmsLog {
  id: string;
  toPhone: string;
  message: string;
  purpose: string | null;
  provider: string;
  status: string;
  dltTemplateId: string | null;
  providerMessageId: string | null;
  httpStatus: number | null;
  error: string | null;
  createdAt: string;
}

type Msg = { ok: boolean; text: string } | null;

function Notice({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <div className={`mb-3 rounded-sm border px-3 py-2 text-[13px] ${msg.ok ? "border-brand-200 bg-brand-50 text-brand-700" : "border-red-200 bg-red-50 text-red-700"}`}>
      {msg.text}
    </div>
  );
}

const PLACEHOLDERS = "{apikey} {senderid} {entityid} {templateid} {vendortemplateid} {mobile} {message} {vars} {var1}…{var9}";

const SAMPLE_JSON =
  '{"sender":"{senderid}","mobile":"{mobile}","message":"{message}","template_id":"{templateid}","entity_id":"{entityid}"}';

function GatewayTab({ templates }: { templates: Template[] }) {
  const [gw, setGw] = useState<Gateway | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ method: string; url: string; body?: string; headers: Record<string, string> } | null>(null);
  const [previewPurpose, setPreviewPurpose] = useState("LOGIN_OTP");
  const [testPhone, setTestPhone] = useState("");
  const [testPurpose, setTestPurpose] = useState("LOGIN_OTP");
  const [testResult, setTestResult] = useState<{ ok: boolean; error: string | null; log: SmsLog } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    api.get("/messaging/sms/gateway").then((r) => setGw(r.data));
  }, []);

  if (!gw) return <PageLoader />;
  const cfg = gw.httpConfig;
  const setCfg = (patch: Partial<HttpConfig>) => setGw({ ...gw, httpConfig: { ...cfg, ...patch } });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!gw) return;
    setSaving(true);
    setMsg(null);
    try {
      await api.put("/messaging/sms/gateway", {
        mode: gw.mode,
        name: gw.name,
        senderId: gw.senderId,
        entityId: gw.entityId,
        httpConfig: gw.httpConfig,
        ...(apiKey ? { apiKey } : {}),
      });
      const r = await api.get("/messaging/sms/gateway");
      setGw(r.data);
      setApiKey("");
      setMsg({ ok: true, text: "Gateway saved. Send a test SMS below to confirm it works." });
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setSaving(false);
    }
  }

  async function showPreview() {
    if (!gw) return;
    try {
      const r = await api.post("/messaging/sms/preview", { purpose: previewPurpose, httpConfig: gw.httpConfig, senderId: gw.senderId, entityId: gw.entityId });
      setPreview(r.data.request);
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    }
  }

  async function sendTest(e: FormEvent) {
    e.preventDefault();
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api.post("/messaging/sms/test", { phone: testPhone, purpose: testPurpose });
      setTestResult(r.data);
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div>
      <Notice msg={msg} />
      <form onSubmit={save}>
        <Panel title="SMS Gateway">
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label="Mode" hint="Test mode only writes SMS to the log (OTPs readable there). Live sends through your provider.">
              <select value={gw.mode} onChange={(e) => setGw({ ...gw, mode: e.target.value as Gateway["mode"] })} className={inputClasses}>
                <option value="MOCK">Test mode (no SMS sent)</option>
                <option value="HTTP">Live — HTTP provider</option>
              </select>
            </FormField>
            <FormField label="Provider name">
              <input value={gw.name} onChange={(e) => setGw({ ...gw, name: e.target.value })} className={inputClasses} required minLength={2} />
            </FormField>
            <FormField label="Sender ID (header)" hint="6-letter DLT-approved header, e.g. MNYMNT">
              <input value={gw.senderId} onChange={(e) => setGw({ ...gw, senderId: e.target.value })} className={inputClasses} maxLength={20} />
            </FormField>
            <FormField label="DLT Entity ID (PE ID)">
              <input value={gw.entityId} onChange={(e) => setGw({ ...gw, entityId: e.target.value })} className={inputClasses} maxLength={40} />
            </FormField>
            <FormField label="API key" hint={gw.hasApiKey ? `Saved: ${gw.apiKeyHint} — leave empty to keep it` : "Not set"}>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={inputClasses} autoComplete="new-password" placeholder={gw.hasApiKey ? "••••••••" : ""} />
            </FormField>
          </div>
        </Panel>

        {gw.mode === "HTTP" && (
          <Panel title="Provider API (from your SMS provider's documentation)">
            <p className="mb-3 text-[12.5px] text-ink-500">
              Placeholders: <code className="text-ink-700">{PLACEHOLDERS}</code>. <b>{"{message}"}</b> is the filled-in template text;{" "}
              <b>{"{vars}"}</b> / <b>{"{var1}"}</b>… are the variable values in template order, for providers that take the DLT template ID plus variables.
            </p>
            <div className="grid gap-4 md:grid-cols-4">
              <FormField label="Method">
                <select value={cfg.method} onChange={(e) => setCfg({ method: e.target.value as HttpConfig["method"] })} className={inputClasses}>
                  <option>POST</option>
                  <option>GET</option>
                </select>
              </FormField>
              <FormField label="API URL" className="md:col-span-3">
                <input value={cfg.url} onChange={(e) => setCfg({ url: e.target.value })} className={inputClasses} placeholder="https://api.provider.in/sms/send?key={apikey}&to={mobile}" required />
              </FormField>
              {cfg.method === "POST" && (
                <>
                  <FormField label="Body type">
                    <select value={cfg.contentType} onChange={(e) => setCfg({ contentType: e.target.value as HttpConfig["contentType"] })} className={inputClasses}>
                      <option value="JSON">JSON</option>
                      <option value="FORM">Form (x-www-form-urlencoded)</option>
                    </select>
                  </FormField>
                  <FormField label="Body" className="md:col-span-3" hint={cfg.contentType === "FORM" ? "e.g. key={apikey}&to={mobile}&msg={message}&tid={templateid}" : undefined}>
                    <textarea value={cfg.bodyTemplate} onChange={(e) => setCfg({ bodyTemplate: e.target.value })} className={`${inputClasses} font-mono`} rows={3} placeholder={SAMPLE_JSON} />
                  </FormField>
                </>
              )}
              <FormField label="Headers (one per line)" className="md:col-span-2" hint="e.g. authkey: {apikey}">
                <textarea value={cfg.headers} onChange={(e) => setCfg({ headers: e.target.value })} className={`${inputClasses} font-mono`} rows={2} />
              </FormField>
              <FormField label="Mobile format">
                <select value={cfg.mobileFormat} onChange={(e) => setCfg({ mobileFormat: e.target.value as HttpConfig["mobileFormat"] })} className={inputClasses}>
                  <option value="91">919876543210</option>
                  <option value="10">9876543210</option>
                </select>
              </FormField>
              <FormField label="Timeout (seconds)">
                <input type="number" min={3} max={60} value={cfg.timeoutSeconds} onChange={(e) => setCfg({ timeoutSeconds: Number(e.target.value) })} className={inputClasses} />
              </FormField>
              <FormField label="Success field" hint="Path in the JSON reply, e.g. type or data.status. Empty = any HTTP 2xx is success.">
                <input value={cfg.successField} onChange={(e) => setCfg({ successField: e.target.value })} className={inputClasses} />
              </FormField>
              <FormField label="Success values" hint="Comma separated, e.g. success,200">
                <input value={cfg.successValues} onChange={(e) => setCfg({ successValues: e.target.value })} className={inputClasses} />
              </FormField>
              <FormField label="Message ID field">
                <input value={cfg.messageIdField} onChange={(e) => setCfg({ messageIdField: e.target.value })} className={inputClasses} placeholder="request_id" />
              </FormField>
              <FormField label="Error field">
                <input value={cfg.errorField} onChange={(e) => setCfg({ errorField: e.target.value })} className={inputClasses} placeholder="message" />
              </FormField>
              <FormField label="{vars} separator">
                <input value={cfg.varsSeparator} onChange={(e) => setCfg({ varsSeparator: e.target.value })} className={inputClasses} maxLength={5} />
              </FormField>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ink-200 pt-3">
              <span className="text-[12.5px] font-bold">Preview request for:</span>
              <select value={previewPurpose} onChange={(e) => setPreviewPurpose(e.target.value)} className={compactInputClasses}>
                {templates.map((t) => (
                  <option key={t.purpose} value={t.purpose}>
                    {t.label}
                  </option>
                ))}
              </select>
              <Button type="button" variant="secondary" size="sm" onClick={showPreview}>
                Preview
              </Button>
            </div>
          </Panel>
        )}
        <div className="mb-5">
          <Button type="submit" loading={saving}>
            Save gateway
          </Button>
        </div>
      </form>

      <Panel title="Send a test SMS">
        <form onSubmit={sendTest} className="flex flex-wrap items-center gap-2">
          <input value={testPhone} onChange={(e) => setTestPhone(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="10-digit mobile" className={`${compactInputClasses} w-40`} required pattern="\d{10}" />
          <select value={testPurpose} onChange={(e) => setTestPurpose(e.target.value)} className={compactInputClasses}>
            {templates.map((t) => (
              <option key={t.purpose} value={t.purpose}>
                {t.label}
              </option>
            ))}
          </select>
          <Button type="submit" loading={testing}>
            Send test
          </Button>
          <span className="text-[12px] text-ink-400">Uses sample values and the saved gateway.</span>
        </form>
        {testResult && (
          <div className={`mt-3 rounded-sm border px-3 py-2 text-[12.5px] ${testResult.ok ? "border-brand-200 bg-brand-50" : "border-red-200 bg-red-50"}`}>
            <div className="mb-1 flex items-center gap-2">
              <Badge>{testResult.log.status === "SENT" ? "SUCCESS" : testResult.log.status === "SKIPPED" ? "INACTIVE" : "FAILED"}</Badge>
              <span>{testResult.ok ? `Accepted by ${testResult.log.provider}` : testResult.error}</span>
            </div>
            <div className="text-ink-600">“{testResult.log.message}”</div>
            {testResult.log.providerMessageId && <div className="text-ink-500">Provider message ID: {testResult.log.providerMessageId}</div>}
            {testResult.log.httpStatus && <div className="text-ink-500">HTTP {testResult.log.httpStatus}</div>}
          </div>
        )}
      </Panel>

      {preview && (
        <Modal title="Request preview (sample values)" onClose={() => setPreview(null)} wide>
          <div className="space-y-3 text-[12.5px]">
            <div>
              <b>{preview.method}</b> <code className="break-all">{preview.url}</code>
            </div>
            {Object.keys(preview.headers).length > 0 && (
              <pre className="overflow-x-auto rounded-sm bg-ink-50 p-2">{Object.entries(preview.headers).map(([k, v]) => `${k}: ${v}`).join("\n")}</pre>
            )}
            {preview.body && <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-sm bg-ink-50 p-2">{preview.body}</pre>}
            <p className="text-ink-500">The API key is shown as {"{apikey}"}; the real key is filled in only when sending.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}

function TemplatesTab({ templates, reload }: { templates: Template[]; reload: () => void }) {
  const [editing, setEditing] = useState<Template | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setMsg(null);
    try {
      await api.put(`/messaging/sms/templates/${editing.purpose}`, {
        content: editing.content,
        dltTemplateId: editing.dltTemplateId?.trim() || null,
        vendorTemplateId: editing.vendorTemplateId?.trim() || null,
        isActive: editing.isActive,
      });
      setEditing(null);
      setMsg({ ok: true, text: "Template saved." });
      reload();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <p className="mb-3 text-[12.5px] text-ink-500">
        Indian operators deliver an SMS only if its text matches a template registered on the DLT portal (character for character, with the
        variables in place). Register each text below on DLT, then paste the DLT template ID here.
      </p>
      <Notice msg={msg} />
      <Table>
        <THead>
          <Th>SMS type</Th>
          <Th>Text</Th>
          <Th>DLT template ID</Th>
          <Th>Status</Th>
          <Th />
        </THead>
        <tbody>
          {templates.map((t) => (
            <Tr key={t.purpose}>
              <Td className="whitespace-nowrap font-bold">{t.label}</Td>
              <Td>{t.content}</Td>
              <Td className="whitespace-nowrap">{t.dltTemplateId ?? <span className="text-[#ed5565]">Not set</span>}</Td>
              <Td>
                <Badge>{t.isActive ? "ACTIVE" : "INACTIVE"}</Badge>
              </Td>
              <Td>
                <Button size="sm" variant="secondary" onClick={() => setEditing({ ...t })}>
                  Edit
                </Button>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>

      {editing && (
        <Modal title={`Edit template — ${editing.label}`} onClose={() => setEditing(null)}>
          <form onSubmit={save} className="space-y-4">
            <FormField label="Text" hint={`Allowed placeholders: ${editing.variables.map((v) => `{${v}}`).join(" ")}`}>
              <textarea value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} className={inputClasses} rows={4} required minLength={3} maxLength={500} />
            </FormField>
            <div className="-mt-2 flex justify-between text-[11.5px] text-ink-400">
              <span>{editing.content.length} characters</span>
              <button type="button" className="text-brand-600 hover:underline" onClick={() => setEditing({ ...editing, content: editing.defaultContent })}>
                Reset to default text
              </button>
            </div>
            <FormField label="DLT template ID" hint="The 19-digit ID from the DLT portal">
              <input value={editing.dltTemplateId ?? ""} onChange={(e) => setEditing({ ...editing, dltTemplateId: e.target.value })} className={inputClasses} maxLength={40} />
            </FormField>
            <FormField label="Provider template ID (optional)" hint="Only if your SMS provider gives its own ID for the template — use {vendortemplateid} in the gateway">
              <input value={editing.vendorTemplateId ?? ""} onChange={(e) => setEditing({ ...editing, vendorTemplateId: e.target.value })} className={inputClasses} maxLength={80} />
            </FormField>
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={editing.isActive} onChange={(e) => setEditing({ ...editing, isActive: e.target.checked })} />
              Send this SMS {editing.purpose.endsWith("_OTP") && <span className="text-[#ed5565]">(turning an OTP SMS off blocks that login/reset)</span>}
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={saving}>
                Save
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function SmsLogsTab({ templates }: { templates: Template[] }) {
  const [data, setData] = useState<{ logs: SmsLog[]; total: number; page: number; pageSize: number } | null>(null);
  const [status, setStatus] = useState("");
  const [purpose, setPurpose] = useState("");
  const [phone, setPhone] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    api.get("/messaging/sms/logs", { params: { status: status || undefined, purpose: purpose || undefined, phone: phone || undefined, page } }).then((r) => setData(r.data));
  }, [status, purpose, phone, page]);

  const label = (p: string | null) => templates.find((t) => t.purpose === p)?.label ?? p ?? "-";

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className={compactInputClasses}>
          <option value="">All statuses</option>
          <option value="SENT">Sent</option>
          <option value="FAILED">Failed</option>
          <option value="SKIPPED">Skipped</option>
        </select>
        <select value={purpose} onChange={(e) => { setPurpose(e.target.value); setPage(1); }} className={compactInputClasses}>
          <option value="">All types</option>
          {templates.map((t) => (
            <option key={t.purpose} value={t.purpose}>
              {t.label}
            </option>
          ))}
        </select>
        <input value={phone} onChange={(e) => { setPhone(e.target.value.replace(/\D/g, "")); setPage(1); }} placeholder="Mobile" className={`${compactInputClasses} w-36`} />
      </div>
      {!data ? (
        <PageLoader />
      ) : (
        <>
          <Table>
            <THead>
              <Th>Time</Th>
              <Th>Mobile</Th>
              <Th>Type</Th>
              <Th>Message</Th>
              <Th>Provider</Th>
              <Th>Status</Th>
              <Th>Details</Th>
            </THead>
            <tbody>
              {data.logs.length === 0 && (
                <Tr>
                  <Td colSpan={7} className="py-6 text-center text-ink-400">
                    No SMS found.
                  </Td>
                </Tr>
              )}
              {data.logs.map((l) => (
                <Tr key={l.id}>
                  <Td className="whitespace-nowrap">{formatStamp(l.createdAt)}</Td>
                  <Td>{l.toPhone}</Td>
                  <Td className="whitespace-nowrap">{label(l.purpose)}</Td>
                  <Td className="max-w-md">{l.message}</Td>
                  <Td>{l.provider}</Td>
                  <Td>
                    <Badge>{l.status === "SENT" ? "SUCCESS" : l.status === "SKIPPED" ? "INACTIVE" : "FAILED"}</Badge>
                  </Td>
                  <Td className="text-[11.5px] text-ink-500">
                    {l.error && <div className="text-[#ed5565]">{l.error}</div>}
                    {l.providerMessageId && <div>ID {l.providerMessageId}</div>}
                    {l.httpStatus && <div>HTTP {l.httpStatus}</div>}
                    {l.dltTemplateId && <div>DLT {l.dltTemplateId}</div>}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />
        </>
      )}
    </div>
  );
}

interface PushLog {
  id: string;
  title: string;
  body: string;
  status: string;
  devices: number;
  delivered: number;
  error: string | null;
  createdAt: string;
  user: { name: string; phone: string } | null;
}

function PushTab() {
  const [status, setStatus] = useState<{ configured: boolean; projectId: string | null; devices: number; usersWithDevices: number } | null>(null);
  const [logs, setLogs] = useState<PushLog[]>([]);
  const [phone, setPhone] = useState("");
  const [title, setTitle] = useState("Test notification");
  const [body, setBody] = useState("Push notifications are working.");
  const [msg, setMsg] = useState<Msg>(null);
  const [sending, setSending] = useState(false);

  function load() {
    api.get("/messaging/push/status").then((r) => setStatus(r.data));
    api.get("/messaging/push/logs").then((r) => setLogs(r.data.logs));
  }
  useEffect(load, []);

  async function send(e: FormEvent) {
    e.preventDefault();
    setSending(true);
    setMsg(null);
    try {
      const r = await api.post("/messaging/push/test", { phone, title, body });
      const d = r.data as { status: string; devices?: number; delivered?: number; error?: string };
      const text =
        d.status === "NO_DEVICE"
          ? "This user has no app device registered (they need to log in on the app)."
          : `${d.status}: delivered to ${d.delivered ?? 0} of ${d.devices ?? 0} device(s)${d.error ? ` — ${d.error}` : ""}`;
      setMsg({ ok: d.status === "SENT" || d.status === "PARTIAL", text });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setSending(false);
    }
  }

  if (!status) return <PageLoader />;
  return (
    <div>
      <Panel title="Firebase Cloud Messaging">
        {status.configured ? (
          <div className="text-[13px]">
            <Badge>ACTIVE</Badge> <span className="ml-1">Connected to Firebase project <b>{status.projectId}</b>.</span>
          </div>
        ) : (
          <div className="text-[13px] text-ink-600">
            <Badge variant="warning">NOT CONFIGURED</Badge>
            <p className="mt-2">
              Push is off. In the Firebase console create a project → Project settings → Service accounts → <i>Generate new private key</i>, then set the
              downloaded JSON as <code>FCM_SERVICE_ACCOUNT</code> in the server's environment (file path, JSON or base64) and restart the server. In-app
              notifications keep working without it.
            </p>
          </div>
        )}
        <div className="mt-3 text-[12.5px] text-ink-500">
          {status.devices} registered app device(s) from {status.usersWithDevices} user(s).
        </div>
      </Panel>

      {status.configured && (
        <Panel title="Send a test push">
          <Notice msg={msg} />
          <form onSubmit={send} className="grid gap-3 md:grid-cols-4">
            <input value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="User's mobile" className={inputClasses} required pattern="\d{10}" />
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className={inputClasses} required maxLength={80} />
            <input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Message" className={inputClasses} required maxLength={300} />
            <Button type="submit" loading={sending}>
              Send push
            </Button>
          </form>
        </Panel>
      )}

      <Panel title="Recent pushes" bodyClassName="">
        <Table className="border-0">
          <THead>
            <Th>Time</Th>
            <Th>User</Th>
            <Th>Notification</Th>
            <Th>Status</Th>
            <Th>Devices</Th>
          </THead>
          <tbody>
            {logs.length === 0 && (
              <Tr>
                <Td colSpan={5} className="py-6 text-center text-ink-400">
                  No pushes sent yet.
                </Td>
              </Tr>
            )}
            {logs.map((l) => (
              <Tr key={l.id}>
                <Td className="whitespace-nowrap">{formatStamp(l.createdAt)}</Td>
                <Td className="whitespace-nowrap">{l.user ? `${l.user.name} (${l.user.phone})` : "-"}</Td>
                <Td>
                  <b>{l.title}</b> — {l.body}
                  {l.error && <div className="text-[11.5px] text-[#ed5565]">{l.error}</div>}
                </Td>
                <Td>
                  <Badge variant={l.status === "SENT" ? "success" : l.status === "PARTIAL" ? "warning" : l.status === "NO_DEVICE" ? "neutral" : "danger"}>{l.status}</Badge>
                </Td>
                <Td>
                  {l.delivered}/{l.devices}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </div>
  );
}

export function MessagingPage() {
  const [tab, setTab] = useState<Tab>("SMS Gateway");
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const loadTemplates = () => {
    api.get("/messaging/sms/templates").then((r) => setTemplates(r.data.templates));
  };
  useEffect(loadTemplates, []);

  return (
    <div>
      <PageHeader title="SMS & Push" subtitle="SMS gateway, DLT templates and push notifications." />
      <div className="mb-5 flex flex-wrap gap-2 border-b border-ink-200">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${
              tab === t ? "border-brand-600 text-brand-600" : "border-transparent text-ink-500 hover:text-ink-800"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      {!templates ? (
        <PageLoader />
      ) : (
        <>
          {tab === "SMS Gateway" && <GatewayTab templates={templates} />}
          {tab === "SMS Templates" && <TemplatesTab templates={templates} reload={loadTemplates} />}
          {tab === "SMS Logs" && <SmsLogsTab templates={templates} />}
          {tab === "Push Notifications" && <PushTab />}
        </>
      )}
    </div>
  );
}
