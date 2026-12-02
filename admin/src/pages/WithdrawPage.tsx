import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { FormField, inputClasses } from "../components/ui/FormField";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { errorText, formatStamp } from "../components/txn/types";

interface Config {
  available: boolean;
  minAmount: number;
  maxAmount: number;
  dailyLimit: number;
  feeType: "FLAT" | "PERCENT";
  feeValue: number;
  approval: "ALL" | "ABOVE" | "NONE";
  autoApproveUpTo: number;
  requireKyc: boolean;
  accountVerification: { available: boolean; fee: number; required: boolean };
}
interface Account {
  id: string;
  accountNumber: string;
  ifsc: string;
  holderName: string;
  bankName: string;
  verified: boolean | null;
  verifiedName: string | null;
  nameMatchesKyc: boolean | null;
}
interface Payout {
  id: string;
  amount: number;
  fee: number;
  mode: string;
  status: string;
  utr: string | null;
  failureReason: string | null;
  createdAt: string;
  account?: Account;
}

const STATUS_BADGE: Record<string, "success" | "danger" | "warning" | "info" | "neutral"> = {
  SUCCESS: "success",
  FAILED: "danger",
  REJECTED: "danger",
  REQUESTED: "warning",
  PROCESSING: "info",
};
const STATUS_TEXT: Record<string, string> = { REQUESTED: "WAITING FOR APPROVAL", PROCESSING: "PROCESSING" };
const newRef = () => `wd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function WithdrawPage() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [acc, setAcc] = useState({ accountNumber: "", ifsc: "", holderName: "", bankName: "" });
  const [form, setForm] = useState({ accountId: "", amount: "", mode: "IMPS", pin: "" });
  const [clientRef, setClientRef] = useState(newRef);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => {
    api.get("/payouts/config").then((r) => setCfg(r.data));
    api.get("/payouts/accounts").then((r) => {
      setAccounts(r.data.accounts);
      setForm((f) => ({ ...f, accountId: f.accountId || r.data.accounts.find((a: Account) => a.verified !== false)?.id || "" }));
    });
    api.get("/payouts").then((r) => setPayouts(r.data.payouts));
  };
  useEffect(() => {
    load();
    api.get("/auth/pin/status").then((r) => setPinEnabled(Boolean(r.data.pinEnabled))).catch(() => null);
  }, []);

  if (!cfg) return <PageLoader />;
  const amount = Number(form.amount) || 0;
  const fee = cfg.feeType === "PERCENT" ? Math.round(amount * cfg.feeValue) / 100 : cfg.feeValue;

  async function addAccount(e: FormEvent) {
    e.preventDefault();
    if (cfg?.accountVerification.fee && !window.confirm(`The bank account will be verified — ₹${cfg.accountVerification.fee} will be charged.`)) return;
    setBusy("account");
    setMsg(null);
    try {
      const r = await api.post("/payouts/accounts", acc);
      const a: Account = r.data.account;
      setMsg({ ok: true, text: a.verified ? `Account added and verified — name at bank: ${a.verifiedName ?? "-"}` : "Account added." });
      setAcc({ accountNumber: "", ifsc: "", holderName: "", bankName: "" });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  }

  async function removeAccount(a: Account) {
    if (!window.confirm(`Remove account ${a.accountNumber}?`)) return;
    await api.delete(`/payouts/accounts/${a.id}`);
    load();
  }

  async function withdraw(e: FormEvent) {
    e.preventDefault();
    setBusy("withdraw");
    setMsg(null);
    try {
      const r = await api.post("/payouts", { accountId: form.accountId, amount, mode: form.mode, clientRef, ...(pinEnabled ? { pin: form.pin } : {}) });
      const p: Payout = r.data.payout;
      setMsg({
        ok: p.status !== "FAILED",
        text:
          p.status === "SUCCESS"
            ? `₹${p.amount} sent to your bank${p.utr ? ` — UTR ${p.utr}` : ""}.`
            : p.status === "REQUESTED"
              ? `Request for ₹${p.amount} sent for approval. The amount is held from your wallet until then.`
              : p.status === "PROCESSING"
                ? `₹${p.amount} is being sent — you'll be notified when the bank confirms.`
                : `Withdrawal failed: ${p.failureReason}. The amount is back in your wallet.`,
      });
      setForm((f) => ({ ...f, amount: "", pin: "" }));
      setClientRef(newRef());
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader title="Withdraw to Bank" subtitle="Send your wallet balance to your own bank account." />
      {!cfg.available && <div className="mb-4 rounded-sm border border-ink-200 bg-white px-4 py-3 text-[13px] text-ink-600">Withdrawals to bank are not available yet.</div>}
      {msg && <div className={`mb-4 rounded-sm border px-3 py-2 text-[13px] ${msg.ok ? "border-brand-200 bg-brand-50 text-brand-700" : "border-red-200 bg-red-50 text-red-700"}`}>{msg.text}</div>}

      {cfg.available && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel title="Withdraw">
            <form onSubmit={withdraw} className="grid gap-3">
              <FormField label="To account">
                <select value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })} className={inputClasses} required>
                  <option value="">Choose…</option>
                  {accounts
                    .filter((a) => a.verified !== false)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.holderName} · {a.accountNumber} · {a.ifsc}
                      </option>
                    ))}
                </select>
              </FormField>
              <div className="grid grid-cols-2 gap-3">
                <FormField label="Amount (₹)" hint={`₹${cfg.minAmount} – ₹${cfg.maxAmount}, up to ₹${cfg.dailyLimit} a day`}>
                  <input type="number" min={cfg.minAmount} max={cfg.maxAmount} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={inputClasses} required />
                </FormField>
                <FormField label="Mode">
                  <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })} className={inputClasses}>
                    <option value="IMPS">IMPS (instant)</option>
                    <option value="NEFT">NEFT</option>
                  </select>
                </FormField>
              </div>
              {pinEnabled && (
                <FormField label="Transaction PIN">
                  <input type="password" inputMode="numeric" value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, "").slice(0, 6) })} className={`${inputClasses} w-32`} required />
                </FormField>
              )}
              <div className="text-[12.5px] text-ink-600">
                Fee: <b>₹{fee.toFixed(2)}</b> · Total from wallet: <b>₹{(amount + fee).toFixed(2)}</b>
                {cfg.approval === "ALL" && " · Each withdrawal is approved by the admin."}
                {cfg.approval === "ABOVE" && ` · Above ₹${cfg.autoApproveUpTo} needs admin approval.`}
              </div>
              <Button type="submit" loading={busy === "withdraw"} disabled={!form.accountId || amount <= 0}>
                Withdraw
              </Button>
            </form>
          </Panel>

          <Panel title="My bank accounts">
            {accounts.length === 0 && <p className="mb-3 text-[13px] text-ink-500">Add your own bank account (in your name, as on your KYC).</p>}
            {accounts.map((a) => (
              <div key={a.id} className="mb-2 flex items-start justify-between gap-2 rounded-sm border border-ink-200 px-3 py-2 text-[13px]">
                <div>
                  <b>{a.holderName}</b> · {a.accountNumber} · {a.ifsc} {a.bankName && `· ${a.bankName}`}
                  <div className="text-[12px]">
                    {a.verified === true ? <span className="text-brand-600">✓ Verified — name at bank: {a.verifiedName}</span> : a.verified === false ? <span className="text-[#ed5565]">✗ Not valid</span> : <span className="text-ink-400">Not verified</span>}
                    {a.nameMatchesKyc === false && <span className="ml-2 text-[#f39c3c]">Name differs from your KYC — withdrawals need approval</span>}
                  </div>
                </div>
                <button onClick={() => removeAccount(a)} className="text-[12px] text-ink-400 hover:text-[#ed5565]">
                  Remove
                </button>
              </div>
            ))}
            {accounts.length < 3 && (
              <form onSubmit={addAccount} className="mt-3 grid gap-2 sm:grid-cols-2">
                <input value={acc.holderName} onChange={(e) => setAcc({ ...acc, holderName: e.target.value })} placeholder="Account holder name" className={inputClasses} required minLength={3} />
                <input value={acc.accountNumber} onChange={(e) => setAcc({ ...acc, accountNumber: e.target.value.replace(/\D/g, "").slice(0, 18) })} placeholder="Account number" className={inputClasses} required />
                <input value={acc.ifsc} onChange={(e) => setAcc({ ...acc, ifsc: e.target.value.toUpperCase().slice(0, 11) })} placeholder="IFSC" className={inputClasses} required pattern="[A-Z]{4}0[A-Z0-9]{6}" />
                <input value={acc.bankName} onChange={(e) => setAcc({ ...acc, bankName: e.target.value })} placeholder="Bank name (optional)" className={inputClasses} />
                <Button type="submit" variant="secondary" loading={busy === "account"} className="sm:col-span-2">
                  Add account{cfg.accountVerification.available ? ` & verify${cfg.accountVerification.fee ? ` (₹${cfg.accountVerification.fee})` : ""}` : ""}
                </Button>
              </form>
            )}
          </Panel>
        </div>
      )}

      <Panel title="My withdrawals" bodyClassName="">
        <Table className="border-0">
          <THead>
            <Th>Date</Th>
            <Th>Account</Th>
            <Th>Amount</Th>
            <Th>Fee</Th>
            <Th>Status</Th>
            <Th>UTR / reason</Th>
          </THead>
          <tbody>
            {payouts.length === 0 && (
              <Tr>
                <Td colSpan={6} className="py-6 text-center text-ink-400">
                  No withdrawals yet.
                </Td>
              </Tr>
            )}
            {payouts.map((p) => (
              <Tr key={p.id}>
                <Td className="whitespace-nowrap">{formatStamp(p.createdAt)}</Td>
                <Td>{p.account ? `${p.account.accountNumber} · ${p.account.ifsc}` : "-"}</Td>
                <Td>₹{p.amount.toFixed(2)}</Td>
                <Td>₹{p.fee.toFixed(2)}</Td>
                <Td>
                  <Badge variant={STATUS_BADGE[p.status] ?? "neutral"}>{STATUS_TEXT[p.status] ?? p.status}</Badge>
                </Td>
                <Td className="text-[12px]">{p.utr ?? p.failureReason ?? "-"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </div>
  );
}
