import { useEffect, useState } from "react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { Pagination } from "../components/ui/Pagination";
import { compactInputClasses } from "../components/ui/FormField";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { errorText, formatStamp } from "../components/txn/types";

interface Row {
  id: string;
  amount: number;
  fee: number;
  mode: string;
  status: string;
  needsApproval: boolean;
  utr: string | null;
  failureReason: string | null;
  remarks: string | null;
  createdAt: string;
  user: { name: string; phone: string; role: string; kycStatus: string } | null;
  account: { accountNumber: string; ifsc: string; holderName: string; verified: boolean | null; verifiedName: string | null; nameMatchesKyc: boolean | null } | null;
}
interface Data {
  payouts: Row[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, { count: number; amount: number }>;
  canAct: boolean;
}

const BADGE: Record<string, "success" | "danger" | "warning" | "info"> = { SUCCESS: "success", FAILED: "danger", REJECTED: "danger", REQUESTED: "warning", PROCESSING: "info" };
const TABS: [string, string][] = [
  ["REQUESTED", "Waiting approval"],
  ["PROCESSING", "Processing"],
  ["SUCCESS", "Success"],
  ["FAILED", "Failed"],
  ["REJECTED", "Rejected"],
  ["", "All"],
];

// Withdrawals to bank: the admin approves/rejects and settles stuck ones; managers see their network's.
export function PayoutsPage() {
  const [status, setStatus] = useState("REQUESTED");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [tick, setTick] = useState(0);
  const load = () => setTick((t) => t + 1);
  useEffect(() => {
    const t = setTimeout(() => {
      api.get("/admin/payouts", { params: { status: status || undefined, search: search.trim() || undefined, page } }).then((r) => setData(r.data));
    }, 250);
    return () => clearTimeout(t);
  }, [status, search, page, tick]);

  async function act(p: Row, action: "approve" | "reject" | "check-status" | "mark-success" | "mark-failed") {
    let body: Record<string, string> = {};
    if (action === "reject") {
      const reason = window.prompt(`Reject ₹${p.amount} for ${p.user?.name}? Reason (the user sees it):`);
      if (!reason) return;
      body = { reason };
    }
    if (action === "approve" && !window.confirm(`Send ₹${p.amount} to ${p.account?.holderName} (${p.account?.accountNumber})?`)) return;
    if (action === "mark-success") {
      const utr = window.prompt("Bank UTR of the successful transfer:");
      if (!utr) return;
      body = { outcome: "SUCCESS", utr };
    }
    if (action === "mark-failed") {
      const reason = window.prompt("Why did it fail? (the amount goes back to the user's wallet)");
      if (!reason) return;
      body = { outcome: "FAILED", reason };
    }
    setBusy(p.id);
    setMsg(null);
    try {
      const path = action.startsWith("mark") ? "mark" : action;
      const r = await api.post(`/admin/payouts/${p.id}/${path}`, body);
      setMsg({ ok: true, text: `Payout is now ${r.data.payout.status}${r.data.payout.failureReason ? ` — ${r.data.payout.failureReason}` : ""}` });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader title="Payouts" subtitle="Withdrawals from wallets to users' own bank accounts." />
      {msg && <div className={`mb-3 rounded-sm border px-3 py-2 text-[13px] ${msg.ok ? "border-brand-200 bg-brand-50 text-brand-700" : "border-red-200 bg-red-50 text-red-700"}`}>{msg.text}</div>}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {TABS.map(([v, label]) => (
          <Button key={v} size="sm" variant={status === v ? "primary" : "secondary"} onClick={() => { setStatus(v); setPage(1); }}>
            {label}
            {v && data?.counts[v] ? ` (${data.counts[v].count} · ₹${data.counts[v].amount.toLocaleString("en-IN")})` : ""}
          </Button>
        ))}
        <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Name or mobile" className={`${compactInputClasses} ml-auto w-48`} />
      </div>
      {!data ? (
        <PageLoader />
      ) : (
        <>
          <Table>
            <THead>
              <Th>Requested</Th>
              <Th>User</Th>
              <Th>To account</Th>
              <Th>Amount</Th>
              <Th>Status</Th>
              <Th>Details</Th>
              {data.canAct && <Th />}
            </THead>
            <tbody>
              {data.payouts.length === 0 && (
                <Tr>
                  <Td colSpan={7} className="py-6 text-center text-ink-400">
                    No payouts.
                  </Td>
                </Tr>
              )}
              {data.payouts.map((p) => (
                <Tr key={p.id}>
                  <Td className="whitespace-nowrap">{formatStamp(p.createdAt)}</Td>
                  <Td className="whitespace-nowrap">
                    {p.user?.name}
                    <div className="text-[11.5px] text-ink-400">
                      {p.user?.phone} · KYC {p.user?.kycStatus.toLowerCase()}
                    </div>
                  </Td>
                  <Td>
                    {p.account?.holderName} · {p.account?.accountNumber}
                    <div className="text-[11.5px] text-ink-400">
                      {p.account?.ifsc} · {p.account?.verified ? `bank name: ${p.account.verifiedName}` : "not verified"}
                    </div>
                    {p.account?.nameMatchesKyc === false && <div className="text-[11.5px] font-bold text-[#f39c3c]">Name differs from KYC</div>}
                  </Td>
                  <Td className="whitespace-nowrap">
                    ₹{p.amount.toFixed(2)}
                    <div className="text-[11.5px] text-ink-400">
                      fee ₹{p.fee.toFixed(2)} · {p.mode}
                    </div>
                  </Td>
                  <Td>
                    <Badge variant={BADGE[p.status]}>{p.status}</Badge>
                  </Td>
                  <Td className="text-[12px]">{p.utr ? `UTR ${p.utr}` : p.failureReason ?? p.remarks ?? "-"}</Td>
                  {data.canAct && (
                    <Td className="whitespace-nowrap">
                      {p.status === "REQUESTED" && (
                        <>
                          <Button size="sm" loading={busy === p.id} onClick={() => act(p, "approve")}>
                            Approve
                          </Button>{" "}
                          <Button size="sm" variant="danger" onClick={() => act(p, "reject")}>
                            Reject
                          </Button>
                        </>
                      )}
                      {p.status === "PROCESSING" && (
                        <>
                          <Button size="sm" variant="secondary" loading={busy === p.id} onClick={() => act(p, "check-status")}>
                            Check status
                          </Button>{" "}
                          <Button size="sm" variant="ghost" onClick={() => act(p, "mark-success")}>
                            Mark success
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => act(p, "mark-failed")}>
                            Mark failed
                          </Button>
                        </>
                      )}
                    </Td>
                  )}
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
