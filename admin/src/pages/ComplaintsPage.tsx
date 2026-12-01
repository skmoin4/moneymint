import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Modal } from "../components/ui/Modal";
import { Badge } from "../components/ui/Badge";
import { FormField, compactInputClasses, inputClasses } from "../components/ui/FormField";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { errorText, formatStamp, inr } from "../components/txn/types";

type Status = "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";

interface TxnSummary {
  id: string;
  type: string;
  identifier: string;
  amount: string;
  status: string;
  providerRefId: string | null;
  createdAt: string;
  operator: { name: string };
}

interface Complaint {
  id: string;
  ticketNo: number;
  subject: string;
  description: string;
  status: Status;
  category: string;
  priority: string;
  assignedToId: string | null;
  assignedToName?: string | null;
  transactionRef: string | null;
  createdAt: string;
  updatedAt: string;
  user?: { id: string; name: string; phone: string; parent?: { name: string } | null };
  transaction?: TxnSummary | null;
  _count?: { messages: number };
}

interface Message {
  id: string;
  authorName: string;
  fromStaff: boolean;
  isInternal?: boolean;
  message: string;
  createdAt: string;
}

const STATUSES: Status[] = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"];
const PRIORITY_TINT: Record<string, string> = { HIGH: "text-[#ed5565] font-bold", NORMAL: "", LOW: "text-ink-400" };

function ageHours(iso: string) {
  return (Date.now() - new Date(iso).getTime()) / 3_600_000;
}

function Thread({ messages, description, author, createdAt }: { messages: Message[]; description: string; author: string; createdAt: string }) {
  const all: Message[] = [{ id: "first", authorName: author, fromStaff: false, message: description, createdAt }, ...messages];
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto rounded-sm border border-ink-200 bg-ink-50 p-3">
      {all.map((m) => (
        <div
          key={m.id}
          className={`max-w-[85%] rounded-md px-3 py-2 text-[12.5px] ${
            m.isInternal ? "self-end border border-dashed border-[#f8ac59] bg-row-pending" : m.fromStaff ? "self-end bg-row-success" : "self-start bg-white"
          }`}
        >
          <div className="mb-0.5 text-[11px] text-ink-500">
            {m.authorName}
            {m.isInternal ? " · internal note" : ""} · {formatStamp(m.createdAt)}
          </div>
          <div className="whitespace-pre-wrap">{m.message}</div>
        </div>
      ))}
    </div>
  );
}

// ---- Staff: one ticket ----------------------------------------------------------

function StaffTicket({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ complaint: Complaint; messages: Message[]; transaction: TxnSummary | null } | null>(null);
  const [assignees, setAssignees] = useState<{ id: string; name: string }[]>([]);
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get(`/complaints/team/${id}`).then((res) => setData(res.data));
  }, [id]);

  useEffect(() => {
    load();
    api.get("/complaints/team/assignees").then((res) => setAssignees(res.data.users));
  }, [load]);

  async function update(body: Record<string, unknown>) {
    setError("");
    try {
      await api.patch(`/complaints/team/${id}`, body);
      load();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api.post(`/complaints/team/${id}/messages`, { message: reply.trim(), internal });
      setReply("");
      load();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return null;
  const c = data.complaint;
  const t = data.transaction;
  return (
    <Modal title={`Ticket #${c.ticketNo} — ${c.subject}`} onClose={onClose} wide>
      <div className="mb-3 grid gap-3 text-[12.5px] md:grid-cols-2">
        <div className="rounded-sm border border-ink-200 p-3">
          <div className="font-bold">
            {c.user?.name} ({c.user?.phone})
          </div>
          {c.user?.parent && <div className="text-ink-500">Under {c.user.parent.name}</div>}
          <div className="mt-1 text-ink-500">
            Raised {formatStamp(c.createdAt)} · {c.category.toLowerCase()}
          </div>
        </div>
        {t ? (
          <div className="rounded-sm border border-ink-200 p-3">
            <div className="flex items-center justify-between">
              <span className="font-bold">
                {t.operator.name} · {t.identifier}
              </span>
              <Badge>{t.status}</Badge>
            </div>
            <div className="text-ink-500">
              {inr(t.amount)} · {formatStamp(t.createdAt)}
            </div>
            <div className="text-ink-500">Op ref: {t.providerRefId ?? "—"}</div>
            <Link to={`/transactions?txnId=${t.id}`} className="text-[#337ab7] hover:underline" onClick={onClose}>
              Open in Transaction History →
            </Link>
          </div>
        ) : (
          <div className="rounded-sm border border-dashed border-ink-200 p-3 text-ink-400">No transaction linked</div>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="font-bold">Status</span>
        <select value={c.status} onChange={(e) => update({ status: e.target.value })} className={compactInputClasses}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace("_", " ")}
            </option>
          ))}
        </select>
        <span className="font-bold">Priority</span>
        <select value={c.priority} onChange={(e) => update({ priority: e.target.value })} className={compactInputClasses}>
          {["LOW", "NORMAL", "HIGH"].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <span className="font-bold">Assigned to</span>
        <select value={c.assignedToId ?? ""} onChange={(e) => update({ assignedToId: e.target.value || null })} className={compactInputClasses}>
          <option value="">Unassigned</option>
          {assignees.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <Thread messages={data.messages} description={c.description} author={c.user?.name ?? "User"} createdAt={c.createdAt} />

      {error && <div className="mt-3 rounded-sm bg-row-failed px-3 py-2 text-[12.5px] text-[#a94442]">{error}</div>}

      {c.status !== "CLOSED" ? (
        <form onSubmit={send} className="mt-3 flex flex-col gap-2">
          <textarea
            rows={3}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            placeholder={internal ? "Internal note — only staff can see this" : "Reply to the user"}
            className={inputClasses}
          />
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-[12.5px]">
              <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note
            </label>
            <Button type="submit" loading={busy} disabled={!reply.trim()}>
              {internal ? "Add note" : "Send reply"}
            </Button>
            {c.status !== "RESOLVED" && (
              <Button type="button" variant="secondary" onClick={() => update({ status: "RESOLVED" })}>
                Mark resolved
              </Button>
            )}
          </div>
        </form>
      ) : (
        <div className="mt-3 text-[12.5px] text-ink-500">This ticket is closed.</div>
      )}
    </Modal>
  );
}

// ---- Staff: queue ---------------------------------------------------------------

function StaffQueue() {
  const [filters, setFilters] = useState({ status: "OPEN", priority: "", assigned: "", search: "" });
  const [applied, setApplied] = useState(filters);
  const [rows, setRows] = useState<Complaint[] | null>(null);
  const [counts, setCounts] = useState<Record<Status, number> | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    api.get("/complaints/team", { params: applied }).then((res) => {
      setRows(res.data.complaints);
      setCounts(res.data.counts);
    });
  }, [applied]);

  useEffect(load, [load]);

  function pickStatus(status: string) {
    const next = { ...filters, status };
    setFilters(next);
    setApplied(next);
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-1">
        {[["", "All"], ...STATUSES.map((s) => [s, s.replace("_", " ")])].map(([value, label]) => (
          <button
            key={value}
            onClick={() => pickStatus(value)}
            className={`rounded-[3px] px-3 py-[5px] text-[12.5px] ${applied.status === value ? "bg-brand-500 text-white" : "border border-ink-300 bg-white hover:bg-ink-50"}`}
          >
            {label}
            {counts && value ? ` (${counts[value as Status]})` : ""}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(filters);
        }}
        className="mb-3 flex flex-wrap items-end gap-3 rounded-sm border border-ink-200 bg-white p-3"
      >
        <label className="flex flex-col gap-1">
          <span className="text-[12.5px] font-bold">Search</span>
          <input
            value={filters.search}
            onChange={(e) => setFilters({ ...filters, search: e.target.value })}
            placeholder="Ticket #, mobile, name, subject"
            className={`${compactInputClasses} w-60`}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[12.5px] font-bold">Priority</span>
          <select value={filters.priority} onChange={(e) => setFilters({ ...filters, priority: e.target.value })} className={compactInputClasses}>
            <option value="">All</option>
            <option>HIGH</option>
            <option>NORMAL</option>
            <option>LOW</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[12.5px] font-bold">Assigned</span>
          <select value={filters.assigned} onChange={(e) => setFilters({ ...filters, assigned: e.target.value })} className={compactInputClasses}>
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="unassigned">Unassigned</option>
          </select>
        </label>
        <Button type="submit">Search</Button>
      </form>

      {rows === null ? (
        <PageLoader />
      ) : (
        <Table>
          <THead>
            <Th>Ticket</Th>
            <Th>Raised</Th>
            <Th>User</Th>
            <Th>Subject</Th>
            <Th>Transaction</Th>
            <Th>Priority</Th>
            <Th>Assigned</Th>
            <Th>Status</Th>
          </THead>
          <tbody>
            {rows.length === 0 ? (
              <Tr>
                <Td colSpan={8} className="py-8 text-center text-ink-400">
                  No complaints here.
                </Td>
              </Tr>
            ) : (
              rows.map((c) => {
                const overdue = (c.status === "OPEN" || c.status === "IN_PROGRESS") && ageHours(c.createdAt) > 24;
                return (
                  <tr key={c.id} onClick={() => setOpenId(c.id)} className={`cursor-pointer border-b border-ink-200 hover:bg-[#f5f5f5] ${overdue ? "bg-row-failed" : ""}`}>
                    <Td className="font-mono font-bold text-[#337ab7]">#{c.ticketNo}</Td>
                    <Td className="whitespace-nowrap">
                      {formatStamp(c.createdAt)}
                      {overdue && <div className="text-[11px] font-bold text-[#a94442]">over 24 h</div>}
                    </Td>
                    <Td>
                      {c.user?.name} ({c.user?.phone})
                    </Td>
                    <Td className="max-w-64">
                      <div className="truncate">{c.subject}</div>
                      <div className="text-[11px] text-ink-400">{c._count?.messages ?? 0} message(s)</div>
                    </Td>
                    <Td className="whitespace-nowrap">
                      {c.transaction ? (
                        <>
                          {c.transaction.operator.name} {inr(c.transaction.amount)} <Badge>{c.transaction.status}</Badge>
                        </>
                      ) : (
                        "—"
                      )}
                    </Td>
                    <Td className={PRIORITY_TINT[c.priority]}>{c.priority}</Td>
                    <Td>{c.assignedToName ?? <span className="text-ink-400">—</span>}</Td>
                    <Td>
                      <Badge>{c.status}</Badge>
                    </Td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>
      )}

      {openId && <StaffTicket id={openId} onClose={() => setOpenId(null)} onChanged={load} />}
    </>
  );
}

// ---- A user's own tickets (retailers in the web panel) ----------------------------

function MyTickets() {
  const [rows, setRows] = useState<Complaint[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [thread, setThread] = useState<{ complaint: Complaint; messages: Message[] } | null>(null);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [transactionRef, setTransactionRef] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api.get("/complaints").then((res) => setRows(res.data.complaints));
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    if (openId) api.get(`/complaints/${openId}`).then((res) => setThread(res.data));
    else setThread(null);
  }, [openId]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await api.post("/complaints", { subject, description, transactionRef: transactionRef.trim() || undefined });
      setSubject("");
      setDescription("");
      setTransactionRef("");
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function sendReply(e: FormEvent) {
    e.preventDefault();
    if (!openId || !reply.trim()) return;
    try {
      await api.post(`/complaints/${openId}/messages`, { message: reply.trim() });
      setReply("");
      const res = await api.get(`/complaints/${openId}`);
      setThread(res.data);
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
      <Panel title="Raise a complaint">
        <form onSubmit={create} className="flex flex-col gap-3">
          <FormField label="Subject">
            <input value={subject} onChange={(e) => setSubject(e.target.value)} required minLength={3} className={inputClasses} />
          </FormField>
          <FormField label="What happened?">
            <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} required minLength={5} className={inputClasses} />
          </FormField>
          <FormField label="Transaction ID (optional)" hint="From Transaction History — speeds up the check">
            <input value={transactionRef} onChange={(e) => setTransactionRef(e.target.value)} className={`${inputClasses} font-mono`} />
          </FormField>
          {error && <div className="rounded-sm bg-row-failed px-3 py-2 text-[12.5px] text-[#a94442]">{error}</div>}
          <Button type="submit">Submit</Button>
        </form>
      </Panel>
      <div className="min-w-0">
        {rows === null ? (
          <PageLoader />
        ) : (
          <Table>
            <THead>
              <Th>Ticket</Th>
              <Th>Raised</Th>
              <Th>Subject</Th>
              <Th>Status</Th>
            </THead>
            <tbody>
              {rows.length === 0 ? (
                <Tr>
                  <Td colSpan={4} className="py-8 text-center text-ink-400">
                    No complaints yet.
                  </Td>
                </Tr>
              ) : (
                rows.map((c) => (
                  <tr key={c.id} onClick={() => setOpenId(c.id)} className="cursor-pointer border-b border-ink-200 hover:bg-[#f5f5f5]">
                    <Td className="font-mono font-bold text-[#337ab7]">#{c.ticketNo}</Td>
                    <Td className="whitespace-nowrap">{formatStamp(c.createdAt)}</Td>
                    <Td>{c.subject}</Td>
                    <Td>
                      <Badge>{c.status}</Badge>
                    </Td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        )}
      </div>
      {thread && (
        <Modal title={`Ticket #${thread.complaint.ticketNo} — ${thread.complaint.subject}`} onClose={() => setOpenId(null)} wide>
          <div className="mb-2">
            <Badge>{thread.complaint.status}</Badge>
          </div>
          <Thread messages={thread.messages} description={thread.complaint.description} author="You" createdAt={thread.complaint.createdAt} />
          {thread.complaint.status !== "CLOSED" && (
            <form onSubmit={sendReply} className="mt-3 flex gap-2">
              <input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply" className={`${inputClasses} flex-1`} />
              <Button type="submit" disabled={!reply.trim()}>
                Send
              </Button>
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}

export function ComplaintsPage() {
  const { user } = useAuth();
  const isStaff = user?.role !== "RETAILER";
  const [view, setView] = useState<"queue" | "mine">(isStaff ? "queue" : "mine");
  return (
    <div>
      <PageHeader title="Complaints" />
      {isStaff && (
        <div className="mb-3 flex gap-1">
          <button onClick={() => setView("queue")} className={`rounded-[3px] px-3 py-[5px] text-[12.5px] ${view === "queue" ? "bg-side-800 text-white" : "border border-ink-300 bg-white"}`}>
            Support queue
          </button>
          <button onClick={() => setView("mine")} className={`rounded-[3px] px-3 py-[5px] text-[12.5px] ${view === "mine" ? "bg-side-800 text-white" : "border border-ink-300 bg-white"}`}>
            My complaints
          </button>
        </div>
      )}
      {view === "queue" ? <StaffQueue /> : <MyTickets />}
    </div>
  );
}
