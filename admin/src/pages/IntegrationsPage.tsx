import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { compactInputClasses } from "../components/ui/FormField";
import { errorText } from "../components/txn/types";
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

const KINDS: KindDef[] = [BANK_VERIFY, PAYOUT, AEPS];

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
