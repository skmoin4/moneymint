import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { compactInputClasses } from "../components/ui/FormField";
import { errorText, formatStamp } from "../components/txn/types";
import { Badge } from "../components/ui/Badge";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { IntegrationForm, type KindDef } from "../components/integrations/IntegrationForm";

function BankTest() {
  const [f, setF] = useState({ accountNumber: "", ifsc: "", name: "" });
  const [out, setOut] = useState<string | null>(null);
  async function run(e: FormEvent) {
    e.preventDefault();
    setOut(null);
    try {
      const r = await api.post("/admin/integrations/bank_verify/test", f);
      const d = r.data as { checked: boolean; valid: boolean; nameAtBank: string | null; nameScore: number | null; error?: string };
      setOut(!d.checked ? `No answer from the vendor: ${d.error}` : d.valid ? `Valid — name at bank: ${d.nameAtBank ?? "(not returned)"}${d.nameScore !== null ? ` (${d.nameScore}% match)` : ""}` : `Invalid: ${d.error}`);
    } catch (err) {
      setOut(errorText(err));
    }
  }
  return (
    <Panel title="Test a bank account (no fee, uses the saved settings)">
      <form onSubmit={run} className="flex flex-wrap items-center gap-2">
        <input value={f.accountNumber} onChange={(e) => setF({ ...f, accountNumber: e.target.value.replace(/\D/g, "") })} placeholder="Account number" className={`${compactInputClasses} w-44`} required />
        <input value={f.ifsc} onChange={(e) => setF({ ...f, ifsc: e.target.value.toUpperCase() })} placeholder="IFSC" className={`${compactInputClasses} w-32`} required />
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Name" className={`${compactInputClasses} w-48`} required />
        <Button type="submit" size="sm">
          Check
        </Button>
      </form>
      {out && <div className="mt-2 text-[13px]">{out}</div>}
    </Panel>
  );
}

const BANK_VERIFY: KindDef = {
  kind: "BANK_VERIFY",
  title: "Bank account verification (penny-drop)",
  description:
    "Checks that a bank account exists and returns the account holder's name before money is sent to it — for money-transfer beneficiaries and payout accounts. Vendors: Cashfree, Razorpay Fund Account Validation, Decentro, Surepass.",
  modeLabels: { OFF: "Off", MOCK: "Test mode (fake answers)", HTTP: "Live — HTTP vendor" },
  modeHelp: { MOCK: "Test rules: account ending 0000 = does not exist; ending 1111 = a different name; anything else = valid." },
  fields: [
    { key: "feeAmount", label: "Fee per check (₹, charged to the user)", type: "number", hint: "0 = free. Refunded automatically when the vendor gives no answer." },
    { key: "requireForDmt", label: "Money transfer only to verified accounts", type: "checkbox", hint: "Retailers must verify a beneficiary before sending money to it." },
  ],
  calls: [
    {
      key: "verify",
      title: "Verify account",
      placeholders: "{account} {ifsc} {name} {apikey} {apisecret} {clientref}",
      extra: [
        { key: "nameField", label: "Name at bank field", placeholder: "data.name_at_bank" },
        { key: "refField", label: "Reference field", placeholder: "data.ref" },
      ],
    },
  ],
  apiSecretLabel: "API secret (if the vendor uses one)",
  test: <BankTest />,
};

function PayoutWebhook() {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    api.get("/admin/integrations/payout").then((r) => setUrl(r.data.webhookUrl ?? null));
  }, []);
  return (
    <Panel title="Webhook for the payout vendor">
      <p className="text-[13px] text-ink-600">
        Give this URL to the vendor for status updates (it carries a secret — keep it private):{" "}
        <code className="select-all break-all text-ink-800">{url ?? "saved after the first Save"}</code>
      </p>
      <p className="mt-1 text-[12px] text-ink-500">Payouts without a webhook are also checked automatically every few minutes with the status API.</p>
    </Panel>
  );
}

const PAYOUT: KindDef = {
  kind: "PAYOUT",
  title: "Payouts (wallet to bank)",
  description:
    "Lets retailers and distributors withdraw their wallet balance to their own verified bank account. Vendors: RazorpayX Payouts, Cashfree Payouts, Decentro. The money is held from the wallet when requested and refunded automatically if the bank transfer fails or is rejected.",
  modeLabels: { OFF: "Off", MOCK: "Test mode (no real transfer)", HTTP: "Live — HTTP vendor" },
  modeHelp: { MOCK: "Test rules: account ending 2222 = transfer fails; ending 3333 = pending, then success on the next status check." },
  fields: [
    { key: "feeType", label: "Fee type", type: "select", options: [["FLAT", "Flat ₹"], ["PERCENT", "% of amount"]] },
    { key: "feeValue", label: "Fee value", type: "number" },
    { key: "minAmount", label: "Minimum per withdrawal (₹)", type: "number" },
    { key: "maxAmount", label: "Maximum per withdrawal (₹)", type: "number" },
    { key: "dailyLimit", label: "Daily limit per user (₹)", type: "number" },
    { key: "approval", label: "Admin approval", type: "select", options: [["ALL", "Every withdrawal"], ["ABOVE", "Only above an amount"], ["NONE", "None (automatic)"]] },
    { key: "autoApproveUpTo", label: "Automatic up to (₹)", type: "number", hint: "With 'Only above an amount'" },
    { key: "requireKyc", label: "Approved KYC required", type: "checkbox" },
    { key: "requireVerifiedAccount", label: "Only bank-verified accounts (needs Bank verification on)", type: "checkbox", hint: "Accounts whose bank name differs from the KYC name always need approval." },
    { key: "webhookRefParam", label: "Webhook: our reference parameter", type: "text", modes: ["HTTP"] },
    { key: "webhookStatusParam", label: "Webhook: status parameter", type: "text", modes: ["HTTP"] },
    { key: "webhookUtrParam", label: "Webhook: UTR parameter", type: "text", modes: ["HTTP"] },
  ],
  calls: [
    {
      key: "transfer",
      title: "Send money",
      placeholders: "{ref} {account} {ifsc} {name} {amount} {amountpaise} {mode} {apikey} {apisecret}",
      extra: [
        { key: "statusField", label: "Status field", placeholder: "status" },
        { key: "failureValues", label: "Failure values", placeholder: "FAILED,REVERSED" },
        { key: "utrField", label: "UTR field", placeholder: "utr" },
        { key: "vendorRefField", label: "Vendor id field", placeholder: "id" },
      ],
    },
    {
      key: "status",
      title: "Check status",
      placeholders: "{ref} {vendorref} {apikey} {apisecret}",
      extra: [
        { key: "statusField", label: "Status field", placeholder: "status" },
        { key: "failureValues", label: "Failure values", placeholder: "FAILED,REVERSED" },
        { key: "utrField", label: "UTR field", placeholder: "utr" },
      ],
    },
  ],
  apiSecretLabel: "API secret",
  test: <PayoutWebhook />,
};

const aepsCall = (key: string, title: string) => ({
  key,
  title,
  placeholders: "{ref} {outletid} {aadhaar} {mobile} {iin} {amount} {piddata} {pid_encoded} {lat} {long} {apikey} {apisecret}" + (key === "status" ? " {vendorref}" : ""),
  extra: [
    { key: "statusField", label: "Status field", placeholder: "status" },
    { key: "failureValues", label: "Failure values", placeholder: "FAILED" },
    { key: "rrnField", label: "Bank RRN field", placeholder: "data.rrn" },
    { key: "vendorRefField", label: "Vendor id field", placeholder: "data.txn_id" },
    ...(key === "balance" || key === "withdraw" ? [{ key: "balanceField", label: "Account balance field", placeholder: "data.balance" }] : []),
    ...(key === "statement" ? [{ key: "statementField", label: "Statement list field", placeholder: "data.ministatement" }] : []),
  ],
});

const AEPS: KindDef = {
  kind: "AEPS",
  title: "AEPS (Aadhaar banking)",
  description:
    "Cash withdrawal, balance enquiry and mini statement with a certified fingerprint device. Needs an AEPS switch (PaySprint, Fingpay, ...) and each retailer onboarded with it — set the outlet id the switch gives under Users. Aadhaar numbers and fingerprint data are passed through, never stored.",
  modeLabels: { OFF: "Off", MOCK: "Test mode (no bank)", HTTP: "Live — HTTP AEPS switch" },
  modeHelp: { MOCK: "Test rules: Aadhaar ending 0000 = biometric mismatch; withdrawal amount ending in 7 = pending (status check → success). Use scripts/fake-rdservice.mjs as a device." },
  fields: [
    { key: "minWithdrawal", label: "Minimum withdrawal (₹)", type: "number" },
    { key: "maxWithdrawal", label: "Maximum withdrawal (₹)", type: "number" },
    { key: "pidOptions", label: "RD service capture options (PidOptions XML)", type: "textarea", hint: "As required by the AEPS switch (fType, env, wadh)." },
  ],
  calls: [aepsCall("withdraw", "Cash withdrawal"), aepsCall("balance", "Balance enquiry"), aepsCall("statement", "Mini statement"), aepsCall("status", "Check status")],
  apiSecretLabel: "API secret",
};

interface MsgLog {
  id: string;
  toPhone?: string;
  toEmail?: string;
  subject?: string;
  message: string;
  purpose?: string | null;
  template?: string | null;
  status: string;
  error: string | null;
  createdAt: string;
}

function MessageLogs({ kind, tick }: { kind: "whatsapp" | "email"; tick: number }) {
  const [logs, setLogs] = useState<MsgLog[] | null>(null);
  useEffect(() => {
    api.get(`/admin/integrations/${kind}/logs`).then((r) => setLogs(r.data.logs));
  }, [kind, tick]);
  if (!logs) return null;
  return (
    <Panel title="Recent messages" bodyClassName="">
      <Table className="border-0">
        <THead>
          <Th>Time</Th>
          <Th>To</Th>
          <Th>{kind === "email" ? "Subject" : "Type / template"}</Th>
          <Th>Message</Th>
          <Th>Status</Th>
        </THead>
        <tbody>
          {logs.length === 0 && (
            <Tr>
              <Td colSpan={5} className="py-6 text-center text-ink-400">
                Nothing sent yet.
              </Td>
            </Tr>
          )}
          {logs.map((l) => (
            <Tr key={l.id}>
              <Td className="whitespace-nowrap">{formatStamp(l.createdAt)}</Td>
              <Td>{l.toPhone ?? l.toEmail}</Td>
              <Td className="text-[12px]">{kind === "email" ? l.subject : `${l.purpose ?? "-"}${l.template ? ` · ${l.template}` : ""}`}</Td>
              <Td className="max-w-[360px] truncate text-[12px]" title={l.message}>
                {l.message}
              </Td>
              <Td>
                <Badge variant={l.status === "SENT" ? "success" : l.status === "FAILED" ? "danger" : "neutral"}>{l.status}</Badge>
                {l.error && <div className="text-[11.5px] text-ink-500">{l.error}</div>}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

const PURPOSES = ["ANNOUNCEMENT", "TRANSACTION_SUCCESS", "TRANSACTION_FAILED", "WALLET_TOPUP", "BALANCE_REQUEST_APPROVED", "LOGIN_OTP", "PASSWORD_RESET_OTP", "PIN_RESET_OTP"];

function WhatsappTest() {
  const [f, setF] = useState({ phone: "", purpose: "ANNOUNCEMENT" });
  const [out, setOut] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  async function run(e: FormEvent) {
    e.preventDefault();
    setOut(null);
    try {
      const r = await api.post("/admin/integrations/whatsapp/test", f);
      setOut(r.data.ok ? "Sent." : `Not sent: ${r.data.log?.error ?? "unknown error"}`);
    } catch (err) {
      setOut(errorText(err));
    }
    setTick((t) => t + 1);
  }
  return (
    <>
      <Panel title="Send a test message (sample values)">
        <form onSubmit={run} className="flex flex-wrap items-center gap-2">
          <input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, "").slice(0, 10) })} placeholder="Mobile number" className={`${compactInputClasses} w-40`} required />
          <select value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} className={`${compactInputClasses} w-56`}>
            {PURPOSES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <Button type="submit" size="sm">
            Send test
          </Button>
        </form>
        {out && <div className="mt-2 text-[13px]">{out}</div>}
      </Panel>
      <MessageLogs kind="whatsapp" tick={tick} />
    </>
  );
}

function EmailTest() {
  const [to, setTo] = useState("");
  const [out, setOut] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  async function run(e: FormEvent) {
    e.preventDefault();
    setOut(null);
    try {
      const r = await api.post("/admin/integrations/email/test", { to });
      setOut(r.data.ok ? "Sent — check the inbox (and spam folder)." : `Not sent: ${r.data.log?.error ?? "unknown error"}`);
    } catch (err) {
      setOut(errorText(err));
    }
    setTick((t) => t + 1);
  }
  return (
    <>
      <Panel title="Send a test email">
        <form onSubmit={run} className="flex flex-wrap items-center gap-2">
          <input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" className={`${compactInputClasses} w-64`} required />
          <Button type="submit" size="sm">
            Send test
          </Button>
        </form>
        {out && <div className="mt-2 text-[13px]">{out}</div>}
      </Panel>
      <MessageLogs kind="email" tick={tick} />
    </>
  );
}

const WHATSAPP: KindDef = {
  kind: "WHATSAPP",
  title: "WhatsApp",
  description: (
    <>
      WhatsApp Business messages through any provider's API — Meta WhatsApp Cloud API, Gupshup, Interakt, AiSensy, Wati. Messages we start must use templates approved by Meta: create one per message type at the provider (same variables, same
      order as the SMS text on the SMS &amp; Push page), then map them below. Broadcasts use ANNOUNCEMENT.
    </>
  ),
  modeLabels: { OFF: "Off", MOCK: "Test mode (log only)", HTTP: "Live — HTTP provider" },
  fields: [
    { key: "templates", label: "Approved templates (one per line: TYPE=template_name:language)", type: "textarea", modes: ["HTTP"], hint: "e.g. ANNOUNCEMENT=announcement:en · TRANSACTION_SUCCESS=txn_success:en_US" },
    { key: "autoPurposes", label: "Also send on WhatsApp automatically (comma separated)", type: "text", hint: "Message types sent with the SMS, e.g. TRANSACTION_SUCCESS,TRANSACTION_FAILED,WALLET_TOPUP" },
  ],
  calls: [
    {
      key: "send",
      title: "Send template message",
      placeholders: "{mobile} (91…) {mobile10} {template} {language} {var1}…{var9} {params_json} {params_meta} {message} {apikey}",
      extra: [{ key: "messageIdField", label: "Message id field", placeholder: "messages.0.id" }],
    },
  ],
  apiKeyLabel: "Access token / API key",
  apiSecretLabel: "API secret (if used)",
  test: <WhatsappTest />,
};

const EMAIL: KindDef = {
  kind: "EMAIL",
  title: "Email (SMTP)",
  description: "Emails (broadcasts, and optionally a copy of every notification) through any SMTP service — Amazon SES, Zoho Mail, SendGrid, Brevo, Google Workspace. Use a sender domain with SPF/DKIM set up, or mail lands in spam.",
  modeLabels: { OFF: "Off", MOCK: "Test mode (log only)", SMTP: "Live — SMTP server" },
  httpModes: ["SMTP"],
  apiKeyLabel: "",
  apiSecretLabel: "SMTP password",
  fields: [
    { key: "host", label: "SMTP host", type: "text", modes: ["SMTP"], hint: "e.g. email-smtp.ap-south-1.amazonaws.com, smtp.zoho.in" },
    { key: "port", label: "Port", type: "number", modes: ["SMTP"], hint: "587 (STARTTLS) or 465 (SSL)" },
    { key: "secure", label: "SSL from the start (port 465)", type: "checkbox", modes: ["SMTP"] },
    { key: "username", label: "SMTP username", type: "text", modes: ["SMTP"] },
    { key: "fromAddress", label: "From address", type: "text", modes: ["SMTP"], hint: "e.g. no-reply@yourdomain.in" },
    { key: "fromName", label: "From name", type: "text", modes: ["SMTP"] },
    { key: "copyNotifications", label: "Email a copy of every notification to users who have an email", type: "checkbox", hint: "Transactions, top-ups, payouts, complaints, KYC…" },
  ],
  calls: [],
  test: <EmailTest />,
};

const KINDS: KindDef[] = [BANK_VERIFY, PAYOUT, AEPS, WHATSAPP, EMAIL];

export function IntegrationsPage() {
  const [tab, setTab] = useState(KINDS[0].kind);
  const def = KINDS.find((k) => k.kind === tab)!;
  return (
    <div>
      <PageHeader title="Integrations" subtitle="Outside services the platform uses — each one set up from the vendor's API documentation, no code changes." />
      <div className="mb-5 flex flex-wrap gap-2 border-b border-ink-200">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            onClick={() => setTab(k.kind)}
            className={`border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${tab === k.kind ? "border-brand-600 text-brand-600" : "border-transparent text-ink-500 hover:text-ink-800"}`}
          >
            {k.title.split(" (")[0]}
          </button>
        ))}
      </div>
      <IntegrationForm key={def.kind} def={def} />
    </div>
  );
}
