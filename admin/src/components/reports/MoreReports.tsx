import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../../api/client";
import { PageLoader } from "../ui/PageLoader";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { compactInputClasses } from "../ui/FormField";
import { Table, THead, Th, Td, Tr } from "../ui/Table";
import { errorText, formatStamp, inr } from "../txn/types";

const REASON_LABEL: Record<string, string> = {
  RECHARGE: "Recharges",
  BBPS: "Bill payments",
  DMT: "Money transfers",
  AEPS: "AEPS",
  FUND_TRANSFER: "Fund transfers",
  COMMISSION: "Commission",
  REFUND: "Refunds",
  ADJUSTMENT: "Adjustments",
  RENT: "API rent",
  CASHBACK: "Cashback",
  REFERRAL_REWARD: "Referral rewards",
  WALLET_TOPUP: "Wallet top-ups",
  SURCHARGE: "Surcharge / charges",
  GATEWAY_CHARGE: "Gateway charges",
  BALANCE_REQUEST: "Balance requests",
};

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function monthStart() {
  return `${today().slice(0, 8)}01`;
}

/** Date-range bar with a Search button; children add extra filters. */
function Filters({ from, to, onApply, children }: { from: string; to: string; onApply: (f: string, t: string) => void; children?: ReactNode }) {
  const [f, setF] = useState(from);
  const [t, setT] = useState(to);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onApply(f, t);
      }}
      className="mb-4 flex flex-wrap items-end gap-3 rounded-sm border border-ink-200 bg-white p-3"
    >
      <label className="flex flex-col gap-1">
        <span className="text-[12.5px] font-bold">From</span>
        <input type="date" value={f} onChange={(e) => setF(e.target.value)} className={compactInputClasses} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[12.5px] font-bold">To</span>
        <input type="date" value={t} onChange={(e) => setT(e.target.value)} className={compactInputClasses} />
      </label>
      {children}
      <Button type="submit">Search</Button>
    </form>
  );
}

function Chips({ items }: { items: [string, string, string][] }) {
  return (
    <div className="mb-3 flex flex-wrap gap-1.5 text-[12px] font-bold text-white">
      {items.map(([label, value, color]) => (
        <span key={label} className="rounded-[3px] px-2 py-[3px]" style={{ background: color }}>
          {label}: {value}
        </span>
      ))}
    </div>
  );
}

// ---- Account Summary --------------------------------------------------------------

interface Line {
  reason: string;
  count: number;
  amount: number;
}
interface AccountSummary {
  user: { name: string; phone: string; role: string };
  opening: number;
  credits: Line[];
  debits: Line[];
  totalCredit: number;
  totalDebit: number;
  closing: number;
  difference: number;
}

export function AccountSummaryTab() {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [query, setQuery] = useState("");
  const [userId, setUserId] = useState("");
  const [matches, setMatches] = useState<{ id: string; name: string; phone: string }[]>([]);
  const [data, setData] = useState<AccountSummary | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setError("");
    api
      .get("/reports/account-summary", { params: { ...range, userId: userId || undefined } })
      .then((res) => setData(res.data))
      .catch((err) => setError(errorText(err)));
  }, [range, userId]);
  useEffect(load, [load]);

  async function findUser() {
    if (query.trim().length < 2) return;
    // Admin/managers: search the downline (transaction search covers every role's users).
    const res = await api.get("/admin/transactions", { params: { user: query.trim(), pageSize: 50 } });
    const seen = new Map<string, { id: string; name: string; phone: string }>();
    for (const t of res.data.transactions as { user: { id: string; name: string; phone: string } }[]) seen.set(t.user.id, t.user);
    const direct = await api.get("/users", { params: { search: query.trim() } });
    for (const u of direct.data.users as { id: string; name: string; phone: string }[]) seen.set(u.id, u);
    setMatches([...seen.values()]);
  }

  const lines = (title: string, rows: Line[], total: number, sign: string) => (
    <Table className="min-w-0">
      <THead>
        <Th>{title}</Th>
        <Th className="text-right">Entries</Th>
        <Th className="text-right">Amount</Th>
      </THead>
      <tbody>
        {rows.length === 0 ? (
          <Tr>
            <Td colSpan={3} className="text-center text-ink-400">
              None
            </Td>
          </Tr>
        ) : (
          rows.map((r) => (
            <Tr key={r.reason}>
              <Td>{REASON_LABEL[r.reason] ?? r.reason}</Td>
              <Td className="text-right">{r.count}</Td>
              <Td className="text-right">{inr(r.amount)}</Td>
            </Tr>
          ))
        )}
        <tr className="border-t-2 border-ink-200 bg-ink-50 font-bold">
          <Td colSpan={2}>Total {sign}</Td>
          <Td className="text-right">{inr(total)}</Td>
        </tr>
      </tbody>
    </Table>
  );

  return (
    <div>
      <Filters from={range.from} to={range.to} onApply={(from, to) => setRange({ from, to })}>
        <label className="flex flex-col gap-1">
          <span className="text-[12.5px] font-bold">User</span>
          <div className="flex gap-1">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name or mobile (blank = me)" className={`${compactInputClasses} w-52`} />
            <Button type="button" variant="secondary" onClick={findUser}>
              Find
            </Button>
          </div>
        </label>
      </Filters>
      {matches.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {matches.map((m) => (
            <button
              key={m.id}
              onClick={() => {
                setUserId(m.id);
                setMatches([]);
              }}
              className="rounded-[3px] border border-ink-300 bg-white px-2 py-1 text-[12px] hover:bg-ink-50"
            >
              {m.name} ({m.phone})
            </button>
          ))}
        </div>
      )}
      {error && <div className="mb-3 rounded-sm bg-row-failed px-3 py-2 text-[12.5px] text-[#a94442]">{error}</div>}
      {!data ? (
        <PageLoader />
      ) : (
        <>
          <div className="mb-3 text-[14px]">
            <b>{data.user.name}</b> ({data.user.phone}) · {data.user.role.replace("_", " ").toLowerCase()}
          </div>
          <Chips
            items={[
              ["Opening", inr(data.opening), "#6b737b"],
              ["Credits", inr(data.totalCredit), "#1c84c6"],
              ["Debits", inr(data.totalDebit), "#ed5565"],
              ["Closing", inr(data.closing), "#1ab394"],
              ...(Math.abs(data.difference) > 0.009 ? ([["Mismatch", inr(data.difference), "#d9232d"]] as [string, string, string][]) : []),
            ]}
          />
          <div className="grid gap-5 xl:grid-cols-2">
            {lines("Credits (money in)", data.credits, data.totalCredit, "in")}
            {lines("Debits (money out)", data.debits, data.totalDebit, "out")}
          </div>
        </>
      )}
    </div>
  );
}

// ---- Activation -------------------------------------------------------------------

interface ActivationRow {
  id: string;
  name: string;
  phone: string;
  role: string;
  parent: string | null;
  status: string;
  kycStatus: string;
  createdAt: string;
  balance: number;
  firstTransactionAt: string | null;
  lastTransactionAt: string | null;
  successCount: number;
  successAmount: number;
  activated: boolean;
}

export function ActivationTab() {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [role, setRole] = useState("RETAILER");
  const [data, setData] = useState<{ rows: ActivationRow[]; summary: Record<string, number> } | null>(null);

  useEffect(() => {
    setData(null);
    api.get("/reports/activation", { params: { ...range, role } }).then((res) => setData(res.data));
  }, [range, role]);

  return (
    <div>
      <Filters from={range.from} to={range.to} onApply={(from, to) => setRange({ from, to })}>
        <label className="flex flex-col gap-1">
          <span className="text-[12.5px] font-bold">Role</span>
          <select value={role} onChange={(e) => setRole(e.target.value)} className={compactInputClasses}>
            <option value="RETAILER">Retailers</option>
            <option value="DISTRIBUTOR">Distributors</option>
            <option value="MASTER_DISTRIBUTOR">Master distributors</option>
            <option value="">All</option>
          </select>
        </label>
      </Filters>
      <p className="mb-3 text-[12.5px] text-ink-500">Accounts created in the period, and whether they have done a successful transaction yet.</p>
      {!data ? (
        <PageLoader />
      ) : (
        <>
          <Chips
            items={[
              ["Created", String(data.summary.created), "#6b737b"],
              ["Activated", String(data.summary.activated), "#1ab394"],
              ["Never transacted", String(data.summary.neverTransacted), "#ed5565"],
              ["KYC approved", String(data.summary.kycApproved), "#1c84c6"],
            ]}
          />
          <Table>
            <THead>
              <Th>User</Th>
              <Th>Under</Th>
              <Th>Created</Th>
              <Th>KYC</Th>
              <Th>First txn</Th>
              <Th>Last txn</Th>
              <Th className="text-right">Success</Th>
              <Th className="text-right">Balance</Th>
              <Th>Activated</Th>
            </THead>
            <tbody>
              {data.rows.length === 0 ? (
                <Tr>
                  <Td colSpan={9} className="py-6 text-center text-ink-400">
                    No accounts created in this period.
                  </Td>
                </Tr>
              ) : (
                data.rows.map((r) => (
                  <Tr key={r.id}>
                    <Td>
                      {r.name} ({r.phone}) {r.status !== "ACTIVE" && <Badge>{r.status}</Badge>}
                    </Td>
                    <Td>{r.parent ?? "—"}</Td>
                    <Td className="whitespace-nowrap">{formatStamp(r.createdAt)}</Td>
                    <Td>
                      <Badge>{r.kycStatus}</Badge>
                    </Td>
                    <Td className="whitespace-nowrap">{r.firstTransactionAt ? formatStamp(r.firstTransactionAt) : "—"}</Td>
                    <Td className="whitespace-nowrap">{r.lastTransactionAt ? formatStamp(r.lastTransactionAt) : "—"}</Td>
                    <Td className="whitespace-nowrap text-right">
                      [{r.successCount}] {inr(r.successAmount)}
                    </Td>
                    <Td className="text-right">{inr(r.balance)}</Td>
                    <Td>{r.activated ? <Badge variant="success">YES</Badge> : <Badge variant="danger">NO</Badge>}</Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>
        </>
      )}
    </div>
  );
}

// ---- Distributor primary ----------------------------------------------------------

interface PrimaryRow {
  id: string;
  name: string;
  phone: string;
  role: string;
  parent: string | null;
  primary: number;
  secondary: number;
  downlineSales: number;
  downlineTransactions: number;
  retailers: number;
  activeRetailers: number;
  commissionEarned: number;
  balance: number;
}

export function DistributorPrimaryTab() {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [rows, setRows] = useState<PrimaryRow[] | null>(null);
  useEffect(() => {
    setRows(null);
    api.get("/reports/distributor-primary", { params: range }).then((res) => setRows(res.data.rows));
  }, [range]);
  return (
    <div>
      <Filters from={range.from} to={range.to} onApply={(from, to) => setRange({ from, to })} />
      <p className="mb-3 text-[12.5px] text-ink-500">
        Primary = balance received from above (transfers, approved requests, top-ups). Secondary = balance passed down. Sales = successful transactions of the whole downline.
      </p>
      {!rows ? (
        <PageLoader />
      ) : (
        <Table>
          <THead>
            <Th>Distributor</Th>
            <Th>Under</Th>
            <Th className="text-right">Primary (in)</Th>
            <Th className="text-right">Secondary (out)</Th>
            <Th className="text-right">Downline sales</Th>
            <Th className="text-right">Active retailers</Th>
            <Th className="text-right">Commission earned</Th>
            <Th className="text-right">Balance</Th>
          </THead>
          <tbody>
            {rows.length === 0 ? (
              <Tr>
                <Td colSpan={8} className="py-6 text-center text-ink-400">
                  No distributors.
                </Td>
              </Tr>
            ) : (
              rows.map((r) => (
                <Tr key={r.id}>
                  <Td>
                    {r.name} ({r.phone})<div className="text-[11px] text-ink-500">{r.role.replace("_", " ").toLowerCase()}</div>
                  </Td>
                  <Td>{r.parent ?? "—"}</Td>
                  <Td className="text-right">{inr(r.primary)}</Td>
                  <Td className="text-right">{inr(r.secondary)}</Td>
                  <Td className="whitespace-nowrap text-right">
                    [{r.downlineTransactions}] {inr(r.downlineSales)}
                  </Td>
                  <Td className="text-right">
                    {r.activeRetailers} / {r.retailers}
                  </Td>
                  <Td className="text-right">{inr(r.commissionEarned)}</Td>
                  <Td className="text-right">{inr(r.balance)}</Td>
                </Tr>
              ))
            )}
          </tbody>
        </Table>
      )}
    </div>
  );
}

// ---- Cashback -----------------------------------------------------------------------

interface CashbackRow {
  user: { id: string; name: string; phone: string; role: string };
  cashback: number;
  cashbackCount: number;
  referral: number;
  referralCount: number;
}

export function CashbackTab() {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [data, setData] = useState<{ rows: CashbackRow[]; totals: { cashback: number; referral: number } } | null>(null);
  useEffect(() => {
    setData(null);
    api.get("/reports/cashback", { params: range }).then((res) => setData(res.data));
  }, [range]);
  return (
    <div>
      <Filters from={range.from} to={range.to} onApply={(from, to) => setRange({ from, to })} />
      {!data ? (
        <PageLoader />
      ) : (
        <>
          <Chips
            items={[
              ["Cashback paid", inr(data.totals.cashback), "#1ab394"],
              ["Referral rewards paid", inr(data.totals.referral), "#1c84c6"],
            ]}
          />
          <Table>
            <THead>
              <Th>User</Th>
              <Th>Role</Th>
              <Th className="text-right">Cashback</Th>
              <Th className="text-right">Referral rewards</Th>
              <Th className="text-right">Total</Th>
            </THead>
            <tbody>
              {data.rows.length === 0 ? (
                <Tr>
                  <Td colSpan={5} className="py-6 text-center text-ink-400">
                    No cashback or referral rewards in this period.
                  </Td>
                </Tr>
              ) : (
                data.rows.map((r) => (
                  <Tr key={r.user.id}>
                    <Td>
                      {r.user.name} ({r.user.phone})
                    </Td>
                    <Td>{r.user.role.replace("_", " ").toLowerCase()}</Td>
                    <Td className="text-right">
                      [{r.cashbackCount}] {inr(r.cashback)}
                    </Td>
                    <Td className="text-right">
                      [{r.referralCount}] {inr(r.referral)}
                    </Td>
                    <Td className="text-right font-semibold">{inr(r.cashback + r.referral)}</Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>
        </>
      )}
    </div>
  );
}

// ---- Profit (admin) ---------------------------------------------------------------

interface Profit {
  successfulCount: number;
  totalVolume: number;
  vendorMargin: number;
  surcharge: number;
  totalCommissionPaid: number;
  cashback: number;
  referral: number;
  totalRentPaid: number;
  netMargin: number;
}

export function ProfitTab() {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [data, setData] = useState<Profit | null>(null);
  useEffect(() => {
    setData(null);
    api.get("/recharge/profit-report", { params: range }).then((res) => setData(res.data));
  }, [range]);
  const rows: [string, string, string?][] = data
    ? [
        ["Successful transactions", `[ ${data.successfulCount} ] ${inr(data.totalVolume)}`],
        ["Vendor margin earned", inr(data.vendorMargin), "+"],
        ["Surcharge collected", inr(data.surcharge), "+"],
        ["Commission paid out (whole chain, gross)", inr(data.totalCommissionPaid), "−"],
        ["Cashback paid", inr(data.cashback), "−"],
        ["Referral rewards paid", inr(data.referral), "−"],
        ["API rent", inr(data.totalRentPaid), "−"],
      ]
    : [];
  return (
    <div>
      <Filters from={range.from} to={range.to} onApply={(from, to) => setRange({ from, to })} />
      <p className="mb-3 text-[12.5px] text-ink-500">
        Platform earnings = vendor margin + surcharge − everything paid out. Transaction volume is shown for context — it is not income.
      </p>
      {!data ? (
        <PageLoader />
      ) : (
        <Table className="max-w-2xl">
          <tbody>
            {rows.map(([label, value, sign]) => (
              <Tr key={label}>
                <Td className="font-semibold">{label}</Td>
                <Td className={`text-right ${sign === "−" ? "text-[#ed5565]" : sign === "+" ? "text-brand-700" : ""}`}>
                  {sign ?? ""} {value}
                </Td>
              </Tr>
            ))}
            <tr className={`font-bold ${data.netMargin >= 0 ? "bg-row-success" : "bg-row-failed"}`}>
              <Td>Net platform margin</Td>
              <Td className="text-right">{inr(data.netMargin)}</Td>
            </tr>
          </tbody>
        </Table>
      )}
    </div>
  );
}
