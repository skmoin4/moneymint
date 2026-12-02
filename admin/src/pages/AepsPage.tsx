import { useEffect, useState, type FormEvent } from "react";
import { Fingerprint, Printer } from "lucide-react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { FormField, inputClasses } from "../components/ui/FormField";
import { errorText, formatStamp } from "../components/txn/types";

type Op = "withdrawal" | "balance-enquiry" | "mini-statement";
const OPS: [Op, string][] = [
  ["withdrawal", "Cash Withdrawal"],
  ["balance-enquiry", "Balance Enquiry"],
  ["mini-statement", "Mini Statement"],
];
interface Config {
  available: boolean;
  outletActive: boolean;
  minWithdrawal: number;
  maxWithdrawal: number;
  pidOptions: string;
}
interface Receipt {
  op: Op;
  status: string;
  amount: number;
  identifier: string;
  rrn: string | null;
  balance: string | null;
  statement: { date?: string; narration?: string; type?: string; amount?: string }[] | null;
  bankName: string | null;
  message: string | null;
  time: string;
  id: string;
}

// RD services (Mantra, Morpho/IDEMIA, Startek, SecuGen...) listen on 127.0.0.1, port 11100–11120,
// and answer the custom HTTP methods RDSERVICE / DEVICEINFO / CAPTURE.
async function findRdService(): Promise<{ base: string; info: string; capturePath: string } | null> {
  for (let port = 11100; port <= 11120; port++) {
    const base = `http://127.0.0.1:${port}`;
    try {
      const r = await fetch(base, { method: "RDSERVICE", signal: AbortSignal.timeout(800) });
      const text = await r.text();
      if (!/<RDService/i.test(text)) continue;
      const status = /status="([^"]+)"/i.exec(text)?.[1] ?? "";
      const info = /info="([^"]+)"/i.exec(text)?.[1] ?? "RD service";
      const capturePath = /id="CAPTURE"[^>]*path="([^"]+)"/i.exec(text)?.[1] ?? "/rd/capture";
      if (status.toUpperCase() !== "READY") throw new Error(`${info}: device is ${status || "not ready"} — connect the fingerprint device`);
      return { base, info, capturePath };
    } catch (e) {
      if (e instanceof Error && e.message.includes("device is")) throw e;
    }
  }
  return null;
}

async function capture(pidOptions: string) {
  const rd = await findRdService();
  if (!rd) throw new Error("No fingerprint device found. Install the device's RD service, connect the device, and try again.");
  const r = await fetch(rd.base + rd.capturePath, { method: "CAPTURE", headers: { "Content-Type": "text/xml" }, body: pidOptions, signal: AbortSignal.timeout(30_000) });
  const pid = await r.text();
  const err = /errCode="(\d+)"/i.exec(pid)?.[1];
  if (err !== "0") throw new Error(`Capture failed: ${/errInfo="([^"]*)"/i.exec(pid)?.[1] ?? `error ${err ?? "?"}`}`);
  return { pid, device: rd.info, quality: /qScore="(\d+)"/i.exec(pid)?.[1] ?? null };
}

export function AepsPage() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [banks, setBanks] = useState<{ iin: string; name: string }[]>([]);
  const [op, setOp] = useState<Op>("withdrawal");
  const [form, setForm] = useState({ customerMobile: "", aadhaarNumber: "", bankIin: "", amount: "" });
  const [pid, setPid] = useState<{ pid: string; device: string; quality: string | null } | null>(null);
  const [busy, setBusy] = useState<"capture" | "submit" | null>(null);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [geo, setGeo] = useState<{ latitude: number; longitude: number } | null>(null);

  useEffect(() => {
    api.get("/aeps/config").then((r) => setCfg(r.data));
    api.get("/aeps/banks").then((r) => setBanks(r.data.banks));
    navigator.geolocation?.getCurrentPosition((p) => setGeo({ latitude: p.coords.latitude, longitude: p.coords.longitude }), () => null, { timeout: 5000 });
  }, []);

  if (!cfg) return <PageLoader />;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: e.target.value });
    if (k === "aadhaarNumber") setPid(null); // a capture belongs to one customer
  };

  async function doCapture() {
    setBusy("capture");
    setError("");
    try {
      setPid(await capture(cfg!.pidOptions));
    } catch (e) {
      setError((e as Error).message.includes("Failed to fetch") ? "Could not reach the fingerprint device's RD service on this computer." : (e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pid) return setError("Capture the customer's fingerprint first");
    setBusy("submit");
    setError("");
    try {
      const bank = banks.find((b) => b.iin === form.bankIin);
      const r = await api.post(`/aeps/${op}`, {
        aadhaarNumber: form.aadhaarNumber,
        bankIin: form.bankIin,
        bankName: bank?.name,
        customerMobile: form.customerMobile,
        pidData: pid.pid,
        clientRef: `aeps-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        ...(op === "withdrawal" ? { amount: Number(form.amount) } : {}),
        ...(geo ?? {}),
      });
      const t = r.data.transaction;
      setReceipt({ op, status: t.status, amount: Number(t.amount), identifier: t.identifier, id: t.id, time: t.createdAt, ...r.data.receipt });
      setPid(null);
    } catch (err) {
      setError(errorText(err));
      setPid(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader title="AEPS" subtitle="Aadhaar banking with a fingerprint device: cash withdrawal, balance enquiry, mini statement." />
      {!cfg.available && <div className="mb-4 rounded-sm border border-ink-200 bg-white px-4 py-3 text-[13px] text-ink-600">AEPS is not available yet.</div>}
      {cfg.available && !cfg.outletActive && (
        <div className="mb-4 rounded-sm border border-[#f8ac59] bg-[#fff6ec] px-4 py-3 text-[13px] text-[#9a5b10]">Your AEPS outlet is not activated yet — contact the admin.</div>
      )}

      {cfg.available && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Panel title="Customer">
            <div className="mb-4 flex flex-wrap gap-2">
              {OPS.map(([v, label]) => (
                <Button key={v} size="sm" variant={op === v ? "primary" : "secondary"} onClick={() => { setOp(v); setReceipt(null); setPid(null); }}>
                  {label}
                </Button>
              ))}
            </div>
            <form onSubmit={submit} className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Customer mobile">
                  <input value={form.customerMobile} onChange={(e) => setForm({ ...form, customerMobile: e.target.value.replace(/\D/g, "").slice(0, 10) })} className={inputClasses} required pattern="[6-9][0-9]{9}" />
                </FormField>
                <FormField label="Aadhaar number" hint="Not stored — only the last 4 digits are kept">
                  <input value={form.aadhaarNumber} onChange={(e) => set("aadhaarNumber")({ target: { value: e.target.value.replace(/\D/g, "").slice(0, 12) } })} className={inputClasses} required pattern="\d{12}" autoComplete="off" />
                </FormField>
              </div>
              <FormField label="Customer's bank">
                <select value={form.bankIin} onChange={set("bankIin")} className={inputClasses} required>
                  <option value="">Choose the bank linked to Aadhaar…</option>
                  {banks.map((b) => (
                    <option key={b.iin} value={b.iin}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </FormField>
              {op === "withdrawal" && (
                <FormField label="Amount (₹)" hint={`₹${cfg.minWithdrawal} – ₹${cfg.maxWithdrawal}. Give the customer this cash; it is credited to your wallet on success.`}>
                  <input type="number" min={cfg.minWithdrawal} max={cfg.maxWithdrawal} value={form.amount} onChange={set("amount")} className={inputClasses} required />
                </FormField>
              )}
              <div className="flex flex-wrap items-center gap-3 rounded-sm border border-ink-200 p-3">
                <Button type="button" variant={pid ? "secondary" : "info"} loading={busy === "capture"} onClick={doCapture} disabled={form.aadhaarNumber.length !== 12}>
                  <Fingerprint size={15} /> {pid ? "Capture again" : "Capture fingerprint"}
                </Button>
                <span className="text-[12.5px] text-ink-600">
                  {pid ? (
                    <span className="text-brand-700">
                      ✓ Captured with {pid.device}
                      {pid.quality && ` · quality ${pid.quality}`}
                    </span>
                  ) : (
                    "Ask the customer to place a finger on the device."
                  )}
                </span>
              </div>
              {error && <div className="rounded-sm border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>}
              <Button type="submit" loading={busy === "submit"} disabled={!pid || !cfg.outletActive}>
                {OPS.find(([v]) => v === op)![1]}
              </Button>
            </form>
          </Panel>

          <Panel title="Receipt">
            {!receipt ? (
              <p className="text-[13px] text-ink-500">The result appears here — print it for the customer.</p>
            ) : (
              <div id="aeps-receipt" className="text-[13px]">
                <div className="mb-2 flex items-center justify-between">
                  <b>{OPS.find(([v]) => v === receipt.op)![1]}</b>
                  <Badge>{receipt.status}</Badge>
                </div>
                <dl className="grid grid-cols-[120px_1fr] gap-y-1">
                  <dt className="text-ink-500">Date</dt>
                  <dd>{formatStamp(receipt.time)}</dd>
                  <dt className="text-ink-500">Aadhaar</dt>
                  <dd>{receipt.identifier}</dd>
                  <dt className="text-ink-500">Bank</dt>
                  <dd>{receipt.bankName ?? "-"}</dd>
                  {receipt.op === "withdrawal" && (
                    <>
                      <dt className="text-ink-500">Amount</dt>
                      <dd>₹{receipt.amount.toFixed(2)}</dd>
                    </>
                  )}
                  <dt className="text-ink-500">Bank RRN</dt>
                  <dd>{receipt.rrn ?? "-"}</dd>
                  {receipt.balance && (
                    <>
                      <dt className="text-ink-500">A/c balance</dt>
                      <dd>₹{receipt.balance}</dd>
                    </>
                  )}
                  <dt className="text-ink-500">Txn id</dt>
                  <dd className="break-all">{receipt.id}</dd>
                </dl>
                {receipt.status === "PENDING" && <p className="mt-2 text-[#9a5b10]">The bank hasn't confirmed yet — don't repeat; it is checked automatically and you'll be notified.</p>}
                {receipt.status === "FAILED" && receipt.message && <p className="mt-2 text-[#ed5565]">{receipt.message}</p>}
                {Array.isArray(receipt.statement) && receipt.statement.length > 0 && (
                  <table className="mt-3 w-full text-[12px]">
                    <thead>
                      <tr className="border-b border-ink-200 text-left">
                        <th>Date</th>
                        <th>Details</th>
                        <th className="text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {receipt.statement.map((r, i) => (
                        <tr key={i} className="border-b border-ink-100">
                          <td>{r.date}</td>
                          <td>{r.narration ?? r.type}</td>
                          <td className="text-right">
                            {r.type === "DR" ? "−" : "+"}₹{r.amount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <Button size="sm" variant="secondary" className="mt-3" onClick={() => window.print()}>
                  <Printer size={13} /> Print
                </Button>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
