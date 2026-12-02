import { useState, type FormEvent } from "react";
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

const KINDS: KindDef[] = [BANK_VERIFY];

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
