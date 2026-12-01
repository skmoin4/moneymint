import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Clock, ShieldCheck, Upload, XCircle } from "lucide-react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { FormField, inputClasses } from "../components/ui/FormField";
import { errorText, formatStamp } from "../components/txn/types";
import { DocThumb, DocViewer, Notice } from "../components/kyc/shared";
import { fileSize, type DocType, type KycDoc } from "../components/kyc/kycUtils";

interface KycRequestView {
  id: string;
  status: string;
  remarks: string | null;
  fullName: string;
  dateOfBirth: string | null;
  aadhaarMasked: string;
  panNumber: string;
  address: string;
  pincode: string;
  shopName: string | null;
  aadhaarVerified: boolean;
  createdAt: string;
  reviewedAt: string | null;
  documents: KycDoc[];
}

interface Me {
  kycStatus: "NOT_SUBMITTED" | "PENDING" | "APPROVED" | "REJECTED";
  latest: KycRequestView | null;
  drafts: KycDoc[];
  documentTypes: DocType[];
  maxFileBytes: number;
  aadhaarOtpAvailable: boolean;
  verifiedAadhaar: { sessionId: string; aadhaarMasked: string } | null;
}

type Msg = { ok: boolean; text: string } | null;

function StatusBanner({ me }: { me: Me }) {
  const l = me.latest;
  const map = {
    NOT_SUBMITTED: { icon: ShieldCheck, cls: "border-[#23c6c8] bg-[#e9fafa] text-[#178c8e]", text: "Complete your KYC: upload the documents and fill in your details below." },
    PENDING: { icon: Clock, cls: "border-[#f8ac59] bg-[#fff6ec] text-[#b26b16]", text: `Submitted on ${l ? formatStamp(l.createdAt) : ""}. Your KYC is under review.` },
    APPROVED: { icon: CheckCircle2, cls: "border-brand-300 bg-brand-50 text-brand-700", text: "Your KYC is approved." },
    REJECTED: { icon: XCircle, cls: "border-red-200 bg-red-50 text-red-700", text: `Your KYC was rejected${l?.remarks ? `: ${l.remarks}` : ""}. Correct it and submit again.` },
  }[me.kycStatus];
  const Icon = map.icon;
  return (
    <div className={`mb-5 flex items-center gap-3 rounded-sm border px-4 py-3 text-[13.5px] ${map.cls}`}>
      <Icon size={20} />
      <span>{map.text}</span>
    </div>
  );
}

function SubmittedDetails({ r }: { r: KycRequestView }) {
  const [open, setOpen] = useState<KycDoc | null>(null);
  const rows: [string, string][] = [
    ["Full name", r.fullName],
    ["Date of birth", r.dateOfBirth ?? "-"],
    ["Aadhaar", `${r.aadhaarMasked}${r.aadhaarVerified ? "  (verified by OTP)" : ""}`],
    ["PAN", r.panNumber],
    ["Address", `${r.address} — ${r.pincode}`],
    ["Shop name", r.shopName ?? "-"],
  ];
  return (
    <Panel title="Submitted details">
      <dl className="grid gap-x-6 gap-y-2 text-[13px] md:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-2">
            <dt className="w-32 shrink-0 font-bold text-ink-600">{k}</dt>
            <dd className="text-ink-800">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {r.documents.map((d) => (
          <DocThumb key={d.id} doc={d} onOpen={() => setOpen(d)} />
        ))}
      </div>
      {open && <DocViewer doc={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function DocumentRow({ t, draft, maxBytes, onChange }: { t: DocType; draft: KycDoc | undefined; maxBytes: number; onChange: (msg: Msg) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(false);

  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > maxBytes) return onChange({ ok: false, text: `${t.label}: file is larger than ${fileSize(maxBytes)}` });
    setBusy(true);
    const fd = new FormData();
    fd.append("type", t.type);
    fd.append("file", file);
    try {
      await api.post("/kyc/documents", fd);
      onChange({ ok: true, text: `${t.label} uploaded` });
    } catch (err) {
      onChange({ ok: false, text: `${t.label}: ${errorText(err)}` });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    if (!draft) return;
    await api.delete(`/kyc/documents/${draft.id}`);
    onChange(null);
  }

  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-ink-200 py-2.5 last:border-0">
      <div className="w-56 text-[13px] font-bold text-ink-700">
        {t.label} {t.required ? <span className="text-[#ed5565]">*</span> : <span className="font-normal text-ink-400">(optional)</span>}
        <div className="text-[11.5px] font-normal text-ink-400">{t.imagesOnly ? "JPG or PNG" : "JPG, PNG or PDF"}, max {fileSize(maxBytes)}</div>
      </div>
      <div className="flex flex-1 flex-wrap items-center gap-2 text-[12.5px]">
        {draft ? (
          <>
            <CheckCircle2 size={15} className="text-brand-600" />
            <span className="max-w-[220px] truncate">{draft.fileName}</span>
            <span className="text-ink-400">{fileSize(draft.sizeBytes)}</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => setView(true)}>
              View
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={remove}>
              Remove
            </Button>
          </>
        ) : (
          <span className="text-ink-400">Not uploaded</span>
        )}
      </div>
      <input ref={input} type="file" accept={t.accept.join(",")} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <Button type="button" size="sm" variant={draft ? "secondary" : "primary"} loading={busy} onClick={() => input.current?.click()}>
        <Upload size={13} /> {draft ? "Replace" : "Upload"}
      </Button>
      {view && draft && <DocViewer doc={draft} onClose={() => setView(false)} />}
    </div>
  );
}

function AadhaarOtp({ aadhaar, verified, onVerified }: { aadhaar: string; verified: Me["verifiedAadhaar"]; onVerified: () => void }) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  if (verified && aadhaar.endsWith(verified.aadhaarMasked.slice(-4))) {
    return (
      <div className="flex items-center gap-1.5 text-[12.5px] text-brand-700">
        <CheckCircle2 size={14} /> Aadhaar {verified.aadhaarMasked} verified by OTP
      </div>
    );
  }

  async function send() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post("/kyc/ekyc/aadhaar/otp", { aadhaarNumber: aadhaar });
      setSessionId(r.data.sessionId);
      setMsg({ ok: true, text: r.data.message });
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setMsg(null);
    try {
      await api.post("/kyc/ekyc/aadhaar/verify", { sessionId, otp });
      setSessionId(null);
      setOtp("");
      onVerified();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="text-[12.5px]">
      {!sessionId ? (
        <Button type="button" size="sm" variant="info" loading={busy} disabled={aadhaar.length !== 12} onClick={send}>
          Verify Aadhaar with OTP
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="OTP" className={`${inputClasses} w-28`} />
          <Button type="button" size="sm" loading={busy} disabled={otp.length < 4} onClick={verify}>
            Verify OTP
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSessionId(null)}>
            Cancel
          </Button>
        </div>
      )}
      {msg && <div className={`mt-1 ${msg.ok ? "text-ink-500" : "text-[#ed5565]"}`}>{msg.text}</div>}
    </div>
  );
}

export function MyKycPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({ fullName: "", dateOfBirth: "", aadhaarNumber: "", panNumber: "", address: "", pincode: "", shopName: "" });

  const load = () => {
    api.get("/kyc/me").then((r) => setMe(r.data));
  };
  useEffect(load, []);

  // After a rejection, start from the previous answers (the Aadhaar number is never sent back).
  const prev = me?.kycStatus === "REJECTED" ? me.latest : null;
  useEffect(() => {
    if (!prev) return;
    setForm((f) =>
      f.fullName
        ? f
        : { ...f, fullName: prev.fullName, dateOfBirth: prev.dateOfBirth ?? "", panNumber: prev.panNumber, address: prev.address, pincode: prev.pincode, shopName: prev.shopName ?? "" }
    );
  }, [prev]);

  if (!me) return <PageLoader />;
  const canSubmit = me.kycStatus === "NOT_SUBMITTED" || me.kycStatus === "REJECTED";
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!me) return;
    setSubmitting(true);
    setMsg(null);
    try {
      const useSession = me.verifiedAadhaar && form.aadhaarNumber.endsWith(me.verifiedAadhaar.aadhaarMasked.slice(-4));
      const r = await api.post("/kyc", { ...form, shopName: form.shopName || null, ekycSessionId: useSession ? me.verifiedAadhaar!.sessionId : null });
      setMsg({ ok: true, text: r.data.request.status === "APPROVED" ? "KYC verified and approved." : "KYC submitted. You will be notified once it is reviewed." });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setSubmitting(false);
    }
  }

  const missing = me.documentTypes.filter((t) => t.required && !me.drafts.some((d) => d.type === t.type));

  return (
    <div>
      <PageHeader title="My KYC" subtitle="Identity verification required by regulations for payment services." />
      <StatusBanner me={me} />
      <Notice msg={msg} />

      {!canSubmit && me.latest && <SubmittedDetails r={me.latest} />}

      {canSubmit && (
        <form onSubmit={submit}>
          <Panel title="1. Documents">
            {me.documentTypes.map((t) => (
              <DocumentRow
                key={t.type}
                t={t}
                draft={me.drafts.find((d) => d.type === t.type)}
                maxBytes={me.maxFileBytes}
                onChange={(m) => {
                  setMsg(m);
                  load();
                }}
              />
            ))}
          </Panel>

          <Panel title="2. Your details">
            <div className="grid gap-4 md:grid-cols-2">
              <FormField label="Full name (as on PAN)">
                <input value={form.fullName} onChange={set("fullName")} className={inputClasses} required minLength={3} maxLength={100} />
              </FormField>
              <FormField label="Date of birth">
                <input type="date" value={form.dateOfBirth} onChange={set("dateOfBirth")} className={inputClasses} required />
              </FormField>
              <FormField label="Aadhaar number" hint="Stored encrypted; only the last 4 digits are ever shown.">
                <input
                  value={form.aadhaarNumber}
                  onChange={(e) => setForm({ ...form, aadhaarNumber: e.target.value.replace(/\D/g, "").slice(0, 12) })}
                  className={inputClasses}
                  inputMode="numeric"
                  required
                  pattern="\d{12}"
                  autoComplete="off"
                />
              </FormField>
              <FormField label="PAN">
                <input
                  value={form.panNumber}
                  onChange={(e) => setForm({ ...form, panNumber: e.target.value.toUpperCase().slice(0, 10) })}
                  className={inputClasses}
                  required
                  pattern="[A-Z]{5}[0-9]{4}[A-Z]"
                  placeholder="ABCDE1234F"
                />
              </FormField>
              {me.aadhaarOtpAvailable && (
                <div className="md:col-span-2">
                  <AadhaarOtp aadhaar={form.aadhaarNumber} verified={me.verifiedAadhaar} onVerified={load} />
                </div>
              )}
              <FormField label="Address" className="md:col-span-2">
                <textarea value={form.address} onChange={set("address")} className={inputClasses} rows={2} required minLength={10} maxLength={300} />
              </FormField>
              <FormField label="Pincode">
                <input value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })} className={inputClasses} required pattern="[1-9][0-9]{5}" />
              </FormField>
              <FormField label="Shop name (optional)">
                <input value={form.shopName} onChange={set("shopName")} className={inputClasses} maxLength={100} />
              </FormField>
            </div>
          </Panel>

          <div className="mb-6 flex flex-wrap items-center gap-3">
            <Button type="submit" loading={submitting} disabled={missing.length > 0}>
              Submit KYC
            </Button>
            {missing.length > 0 && <span className="text-[12.5px] text-ink-500">Upload first: {missing.map((m) => m.label).join(", ")}</span>}
          </div>
        </form>
      )}
    </div>
  );
}
