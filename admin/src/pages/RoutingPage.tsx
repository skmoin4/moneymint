import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Modal } from "../components/ui/Modal";
import { Badge } from "../components/ui/Badge";
import { FormField, compactInputClasses, inputClasses } from "../components/ui/FormField";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { errorText, formatStamp } from "../components/txn/types";

interface Operator {
  id: string;
  name: string;
  code: string;
  type: string;
}
interface Circle {
  id: string;
  name: string;
  code: string;
}
interface Provider {
  id: string;
  name: string;
  code: string;
  isActive: boolean;
}

interface Rule {
  id: string;
  name: string;
  priority: number;
  isActive: boolean;
  operatorId: string | null;
  operatorType: string | null;
  circleId: string | null;
  minAmount: number | null;
  maxAmount: number | null;
  amountList: string | null;
  userId: string | null;
  source: string | null;
  timeFrom: string | null;
  timeTo: string | null;
  providerIds: string[];
  exclusive: boolean;
  matchCount: number;
  lastMatchedAt: string | null;
  operator: { name: string; code: string } | null;
  circle: { name: string; code: string } | null;
  user: { name: string; phone: string } | null;
  providers: Provider[];
}

interface Form {
  name: string;
  priority: string;
  isActive: boolean;
  operatorId: string;
  operatorType: string;
  circleId: string;
  minAmount: string;
  maxAmount: string;
  amountList: string;
  userPhone: string;
  source: string;
  timeFrom: string;
  timeTo: string;
  providerIds: string[];
  exclusive: boolean;
}

const emptyForm = (priority: number): Form => ({
  name: "",
  priority: String(priority),
  isActive: true,
  operatorId: "",
  operatorType: "",
  circleId: "",
  minAmount: "",
  maxAmount: "",
  amountList: "",
  userPhone: "",
  source: "",
  timeFrom: "",
  timeTo: "",
  providerIds: [],
  exclusive: false,
});

function conditions(r: Rule) {
  const out: string[] = [];
  out.push(r.operator ? `${r.operator.name}` : r.operatorType ? `All ${r.operatorType}` : "Any operator");
  if (r.circle) out.push(`Circle ${r.circle.name}`);
  if (r.minAmount !== null || r.maxAmount !== null) out.push(`₹${r.minAmount ?? 0} – ${r.maxAmount !== null ? `₹${r.maxAmount}` : "any"}`);
  if (r.amountList) out.push(`Amount ${r.amountList.split(",").map((a) => `₹${a}`).join(", ")}`);
  if (r.user) out.push(`User ${r.user.name} (${r.user.phone})`);
  if (r.source) out.push(`From ${r.source}`);
  if (r.timeFrom) out.push(`${r.timeFrom}–${r.timeTo} IST`);
  return out;
}

function RuleModal({
  rule,
  nextPriority,
  operators,
  circles,
  providers,
  onClose,
  onSaved,
}: {
  rule: Rule | null;
  nextPriority: number;
  operators: Operator[];
  circles: Circle[];
  providers: Provider[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<Form>(() =>
    rule
      ? {
          name: rule.name,
          priority: String(rule.priority),
          isActive: rule.isActive,
          operatorId: rule.operatorId ?? "",
          operatorType: rule.operatorType ?? "",
          circleId: rule.circleId ?? "",
          minAmount: rule.minAmount === null ? "" : String(rule.minAmount),
          maxAmount: rule.maxAmount === null ? "" : String(rule.maxAmount),
          amountList: rule.amountList ?? "",
          userPhone: rule.user?.phone ?? "",
          source: rule.source ?? "",
          timeFrom: rule.timeFrom ?? "",
          timeTo: rule.timeTo ?? "",
          providerIds: rule.providerIds,
          exclusive: rule.exclusive,
        }
      : emptyForm(nextPriority)
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const types = [...new Set(operators.map((o) => o.type))].sort();
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const move = (i: number, d: -1 | 1) => {
    const ids = [...f.providerIds];
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    setF({ ...f, providerIds: ids });
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const body = {
      name: f.name,
      priority: Number(f.priority),
      isActive: f.isActive,
      operatorId: f.operatorId || null,
      operatorType: f.operatorId ? null : f.operatorType || null,
      circleId: f.circleId || null,
      minAmount: num(f.minAmount),
      maxAmount: num(f.maxAmount),
      amountList: f.amountList.trim() || null,
      userPhone: f.userPhone.trim() || null,
      source: f.source || null,
      timeFrom: f.timeFrom || null,
      timeTo: f.timeTo || null,
      providerIds: f.providerIds,
      exclusive: f.exclusive,
    };
    try {
      if (rule) await api.put(`/routing-rules/${rule.id}`, body);
      else await api.post("/routing-rules", body);
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const available = providers.filter((p) => !f.providerIds.includes(p.id));
  return (
    <Modal title={rule ? `Edit rule — ${rule.name}` : "New routing rule"} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-4">
          <FormField label="Rule name" className="md:col-span-3">
            <input value={f.name} onChange={set("name")} className={inputClasses} required minLength={2} maxLength={80} placeholder="e.g. Jio ₹100–₹500 via API 2" />
          </FormField>
          <FormField label="Priority" hint="Lower is checked first">
            <input type="number" min={1} max={9999} value={f.priority} onChange={set("priority")} className={inputClasses} required />
          </FormField>
        </div>

        <div className="rounded-sm border border-ink-200 p-3">
          <div className="mb-2 text-[13px] font-bold text-ink-700">When (leave empty = any)</div>
          <div className="grid gap-3 md:grid-cols-3">
            <FormField label="Operator">
              <select value={f.operatorId} onChange={set("operatorId")} className={inputClasses}>
                <option value="">Any operator</option>
                {operators.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.type})
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Operator type" hint={f.operatorId ? "Not used when an operator is chosen" : undefined}>
              <select value={f.operatorType} onChange={set("operatorType")} className={inputClasses} disabled={Boolean(f.operatorId)}>
                <option value="">Any type</option>
                {types.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </FormField>
            <FormField label="Circle" hint="From the number series (mobile only)">
              <select value={f.circleId} onChange={set("circleId")} className={inputClasses}>
                <option value="">Any circle</option>
                {circles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Amount from (₹)">
              <input type="number" min={0} step="0.01" value={f.minAmount} onChange={set("minAmount")} className={inputClasses} />
            </FormField>
            <FormField label="Amount to (₹)">
              <input type="number" min={0} step="0.01" value={f.maxAmount} onChange={set("maxAmount")} className={inputClasses} />
            </FormField>
            <FormField label="Exact amounts" hint="Comma separated, e.g. 149,199,299">
              <input value={f.amountList} onChange={set("amountList")} className={inputClasses} />
            </FormField>
            <FormField label="Only for user (mobile)" hint="A retailer or API user">
              <input value={f.userPhone} onChange={(e) => setF({ ...f, userPhone: e.target.value.replace(/\D/g, "").slice(0, 10) })} className={inputClasses} />
            </FormField>
            <FormField label="Request from">
              <select value={f.source} onChange={set("source")} className={inputClasses}>
                <option value="">Anywhere</option>
                <option value="APP">App</option>
                <option value="WEB">Web panel</option>
                <option value="API">API users</option>
              </select>
            </FormField>
            <div className="grid grid-cols-2 gap-2">
              <FormField label="From (IST)">
                <input type="time" value={f.timeFrom} onChange={set("timeFrom")} className={inputClasses} />
              </FormField>
              <FormField label="To (IST)">
                <input type="time" value={f.timeTo} onChange={set("timeTo")} className={inputClasses} />
              </FormField>
            </div>
          </div>
        </div>

        <div className="rounded-sm border border-ink-200 p-3">
          <div className="mb-2 text-[13px] font-bold text-ink-700">Send to these APIs, in this order</div>
          {f.providerIds.length === 0 && <p className="mb-2 text-[12.5px] text-ink-400">No API chosen yet.</p>}
          <ol className="mb-2 space-y-1">
            {f.providerIds.map((id, i) => {
              const p = providers.find((x) => x.id === id);
              return (
                <li key={id} className="flex items-center gap-2 rounded-sm border border-ink-200 bg-ink-50 px-2 py-1 text-[13px]">
                  <span className="w-5 font-bold text-ink-500">{i + 1}.</span>
                  <span className="flex-1">
                    {p?.name ?? "(deleted)"} <span className="text-ink-400">{p?.code}</span> {p && !p.isActive && <Badge variant="neutral">INACTIVE</Badge>}
                  </span>
                  <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="text-ink-500 disabled:opacity-30" aria-label="Move up">
                    <ArrowUp size={14} />
                  </button>
                  <button type="button" disabled={i === f.providerIds.length - 1} onClick={() => move(i, 1)} className="text-ink-500 disabled:opacity-30" aria-label="Move down">
                    <ArrowDown size={14} />
                  </button>
                  <button type="button" onClick={() => setF({ ...f, providerIds: f.providerIds.filter((x) => x !== id) })} className="text-ink-400 hover:text-[#ed5565]" aria-label="Remove">
                    <X size={14} />
                  </button>
                </li>
              );
            })}
          </ol>
          {f.providerIds.length < 5 && available.length > 0 && (
            <select value="" onChange={(e) => e.target.value && setF({ ...f, providerIds: [...f.providerIds, e.target.value] })} className={compactInputClasses}>
              <option value="">+ Add API…</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </option>
              ))}
            </select>
          )}
          <label className="mt-3 flex items-start gap-2 text-[13px]">
            <input type="checkbox" className="mt-1" checked={f.exclusive} onChange={(e) => setF({ ...f, exclusive: e.target.checked })} />
            <span>
              <b>Only these APIs</b> — if they can't take the request, fail it (refund) instead of continuing with the operator's normal API 1→5 list.
            </span>
          </label>
          <p className="mt-2 text-[12px] text-ink-500">
            An API is used only if it is set up for the operator (operator → APIs, with its operator code and margin). As always, the next API is tried only
            when the previous one surely did not receive the request.
          </p>
        </div>

        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Rule is active
        </label>
        {error && <div className="rounded-sm border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving} disabled={f.providerIds.length === 0}>
            Save rule
          </Button>
        </div>
      </form>
    </Modal>
  );
}

interface Preview {
  operator: { code: string; name: string; type: string };
  circle: { code: string; name: string } | null;
  rule: { id: string; name: string; priority: number; exclusive: boolean } | null;
  chain: { order: number; provider: { name: string; code: string }; operatorCode: string; willSkip: string | null }[];
  checked: { id: string; name: string; priority: number; result: string }[];
}

function TestRouting({ operators }: { operators: Operator[] }) {
  const [t, setT] = useState({ operatorCode: "", number: "", amount: "", userPhone: "", source: "APP", time: "" });
  const [res, setRes] = useState<Preview | null>(null);
  const [error, setError] = useState("");

  async function run(e: FormEvent) {
    e.preventDefault();
    setError("");
    setRes(null);
    try {
      const r = await api.post("/routing-rules/preview", { ...t, amount: Number(t.amount), operatorCode: t.operatorCode || operators[0]?.code });
      setRes(r.data);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Panel title="Test routing (nothing is sent)">
      <form onSubmit={run} className="flex flex-wrap items-end gap-2 text-[13px]">
        <select value={t.operatorCode} onChange={(e) => setT({ ...t, operatorCode: e.target.value })} className={compactInputClasses} aria-label="Operator">
          {operators.map((o) => (
            <option key={o.id} value={o.code}>
              {o.name}
            </option>
          ))}
        </select>
        <input value={t.number} onChange={(e) => setT({ ...t, number: e.target.value })} placeholder="Number" className={`${compactInputClasses} w-36`} required />
        <input type="number" min={1} value={t.amount} onChange={(e) => setT({ ...t, amount: e.target.value })} placeholder="Amount" className={`${compactInputClasses} w-28`} required />
        <input value={t.userPhone} onChange={(e) => setT({ ...t, userPhone: e.target.value.replace(/\D/g, "") })} placeholder="User mobile (optional)" className={`${compactInputClasses} w-44`} />
        <select value={t.source} onChange={(e) => setT({ ...t, source: e.target.value })} className={compactInputClasses} aria-label="Source">
          <option value="APP">App</option>
          <option value="WEB">Web</option>
          <option value="API">API user</option>
        </select>
        <input type="time" value={t.time} onChange={(e) => setT({ ...t, time: e.target.value })} className={compactInputClasses} aria-label="Time (IST)" title="Time (IST) — empty = now" />
        <Button type="submit" size="sm">
          Test
        </Button>
      </form>
      {error && <div className="mt-2 text-[13px] text-[#ed5565]">{error}</div>}
      {res && (
        <div className="mt-3 text-[13px]">
          <div>
            {res.operator.name}
            {res.circle ? ` · circle ${res.circle.name}` : " · circle not known"} →{" "}
            {res.rule ? (
              <b>
                rule “{res.rule.name}” (priority {res.rule.priority}
                {res.rule.exclusive ? ", only its APIs" : ""})
              </b>
            ) : (
              <b>no rule — operator's normal API list</b>
            )}
          </div>
          <ol className="mt-1 list-decimal pl-6">
            {res.chain.map((c) => (
              <li key={c.order} className={c.willSkip ? "text-ink-400" : ""}>
                {c.provider.name} ({c.provider.code}) — operator code {c.operatorCode}
                {c.willSkip && ` — will be skipped: ${c.willSkip}`}
              </li>
            ))}
          </ol>
          {res.checked.length > 0 && (
            <details className="mt-2 text-[12.5px] text-ink-500">
              <summary className="cursor-pointer">How each rule was checked</summary>
              <ul className="mt-1 pl-4">
                {res.checked.map((c) => (
                  <li key={c.id}>
                    #{c.priority} {c.name}: {c.result}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Panel>
  );
}

export function RoutingPage() {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [operators, setOperators] = useState<Operator[]>([]);
  const [circles, setCircles] = useState<Circle[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [editing, setEditing] = useState<Rule | "new" | null>(null);

  const load = () => {
    api.get("/routing-rules").then((r) => setRules(r.data.rules));
  };
  useEffect(() => {
    load();
    Promise.all([api.get("/operators"), api.get("/circles"), api.get("/providers")]).then(([o, c, p]) => {
      setOperators(o.data.operators);
      setCircles(c.data.circles);
      setProviders(p.data.providers);
    });
  }, []);

  async function toggle(r: Rule) {
    await api.patch(`/routing-rules/${r.id}`, { isActive: !r.isActive });
    load();
  }
  async function remove(r: Rule) {
    if (!window.confirm(`Delete rule “${r.name}”?`)) return;
    await api.delete(`/routing-rules/${r.id}`);
    load();
  }

  if (!rules) return <PageLoader />;
  const nextPriority = (rules.reduce((m, r) => Math.max(m, r.priority), 0) || 0) + 10;
  return (
    <div>
      <PageHeader
        title="API Routing"
        subtitle="Send recharges to a chosen API by operator, circle, amount, user, source or time. The first matching rule (lowest priority) is used; otherwise the operator's normal API 1→5 list."
        action={<Button onClick={() => setEditing("new")}>+ New rule</Button>}
      />
      <Table className="mb-5">
        <THead>
          <Th>Priority</Th>
          <Th>Rule</Th>
          <Th>When</Th>
          <Th>Send to</Th>
          <Th>Used</Th>
          <Th>Status</Th>
          <Th />
        </THead>
        <tbody>
          {rules.length === 0 && (
            <Tr>
              <Td colSpan={7} className="py-6 text-center text-ink-400">
                No routing rules — every operator uses its normal API list.
              </Td>
            </Tr>
          )}
          {rules.map((r) => (
            <Tr key={r.id} className={r.isActive ? undefined : "bg-ink-50 text-ink-400"}>
              <Td className="font-bold">{r.priority}</Td>
              <Td className="font-bold">{r.name}</Td>
              <Td>
                {conditions(r).map((c) => (
                  <div key={c}>{c}</div>
                ))}
              </Td>
              <Td>
                {r.providers.map((p, i) => (
                  <div key={p.id}>
                    {i + 1}. {p.name} {!p.isActive && <span className="text-[11px] text-[#ed5565]">(inactive)</span>}
                  </div>
                ))}
                <div className="text-[11.5px] text-ink-400">{r.exclusive ? "only these" : "then normal API list"}</div>
              </Td>
              <Td className="whitespace-nowrap">
                {r.matchCount}
                {r.lastMatchedAt && <div className="text-[11px] text-ink-400">last {formatStamp(r.lastMatchedAt)}</div>}
              </Td>
              <Td>
                <button onClick={() => toggle(r)} title="Click to switch">
                  <Badge>{r.isActive ? "ACTIVE" : "INACTIVE"}</Badge>
                </button>
              </Td>
              <Td className="whitespace-nowrap">
                <Button size="sm" variant="secondary" onClick={() => setEditing(r)}>
                  Edit
                </Button>{" "}
                <Button size="sm" variant="ghost" onClick={() => remove(r)}>
                  Delete
                </Button>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>

      <TestRouting operators={operators} />

      {editing && (
        <RuleModal
          rule={editing === "new" ? null : editing}
          nextPriority={nextPriority}
          operators={operators}
          circles={circles}
          providers={providers}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}
