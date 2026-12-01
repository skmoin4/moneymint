import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { api } from "../../api/client";
import { PageLoader } from "../ui/PageLoader";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { Badge } from "../ui/Badge";
import { Pagination } from "../ui/Pagination";
import { compactInputClasses, inputClasses } from "../ui/FormField";
import { Table, THead, Th, Td, Tr } from "../ui/Table";
import { errorText, formatStamp } from "../txn/types";
import { CheckMark, DocThumb, DocViewer, Notice } from "./shared";
import { DOC_LABEL, type KycDoc } from "./kycUtils";

interface Row {
  id: string;
  user: { id: string; name: string; phone: string; role: string };
  fullName: string;
  panNumber: string;
  aadhaarMasked: string;
  status: string;
  panVerified: boolean | null;
  aadhaarVerified: boolean;
  autoApproved: boolean;
  flagged: boolean;
  documents: number;
  createdAt: string;
  reviewedAt: string | null;
}

interface Detail {
  request: {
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
    user: { id: string; name: string; phone: string; role: string; email: string | null };
    panVerified: boolean | null;
    panName: string | null;
    panNameScore: number | null;
    aadhaarName: string | null;
    aadhaarNameScore: number | null;
    ekycData: Record<string, string | null> | null;
    autoApproved: boolean;
    verificationNote: string | null;
    reviewedBy: string | null;
  };
  duplicates: { userId: string; name: string; phone: string; role: string; status: string; matches: string[] }[];
  history: { id: string; status: string; remarks: string | null; createdAt: string }[];
  nameMatchThreshold: number;
  canReview: boolean;
  canViewDocuments: boolean;
}

const ROLE: Record<string, string> = { RETAILER: "Retailer", DISTRIBUTOR: "Distributor", MASTER_DISTRIBUTOR: "Master Distributor", ADMIN: "Admin" };

function Score({ value, threshold }: { value: number | null; threshold: number }) {
  if (value === null) return null;
  return <span className={`ml-1 text-[11.5px] font-bold ${value >= threshold ? "text-brand-600" : "text-[#ed5565]"}`}>({value}% match)</span>;
}

function DetailModal({ id, onClose, onDone, ekycOn }: { id: string; onClose: () => void; onDone: () => void; ekycOn: boolean }) {
  const [d, setD] = useState<Detail | null>(null);
  const [open, setOpen] = useState<KycDoc | null>(null);
  const [remarks, setRemarks] = useState("");
  const [bad, setBad] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => {
    api.get(`/kyc/requests/${id}`).then((r) => setD(r.data));
  };
  useEffect(load, [id]);

  async function act(action: "approve" | "reject" | "verify-pan") {
    setBusy(action);
    setMsg(null);
    try {
      if (action === "verify-pan") {
        await api.post(`/kyc/requests/${id}/verify-pan`);
        load();
      } else {
        await api.post(`/kyc/requests/${id}/${action}`, action === "approve" ? { remarks: remarks || undefined } : { remarks, badDocuments: bad });
        onDone();
      }
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  }

  if (!d) {
    return (
      <Modal title="KYC request" onClose={onClose} wide>
        <PageLoader />
      </Modal>
    );
  }
  const r = d.request;
  const T = d.nameMatchThreshold;
  const info: [string, ReactNode][] = [
    ["Account", `${r.user.name} · ${r.user.phone} · ${ROLE[r.user.role] ?? r.user.role}`],
    ["Full name", r.fullName],
    ["Date of birth", r.dateOfBirth ?? "-"],
    ["Aadhaar", r.aadhaarMasked],
    ["PAN", r.panNumber],
    ["Address", `${r.address} — ${r.pincode}`],
    ["Shop name", r.shopName ?? "-"],
    ["Submitted", formatStamp(r.createdAt)],
  ];

  return (
    <Modal title={`KYC — ${r.user.name}`} onClose={onClose} wide>
      <Notice msg={msg} />
      <div className="mb-3 flex items-center gap-2">
        <Badge>{r.status}</Badge>
        {r.autoApproved && <Badge variant="info">AUTO (eKYC)</Badge>}
        {r.reviewedAt && (
          <span className="text-[12px] text-ink-500">
            {r.reviewedBy ? `by ${r.reviewedBy}` : ""} on {formatStamp(r.reviewedAt)}
            {r.remarks ? ` — “${r.remarks}”` : ""}
          </span>
        )}
      </div>

      {(d.duplicates.length > 0 || r.verificationNote) && (
        <div className="mb-3 rounded-sm border border-[#f8ac59] bg-[#fff6ec] px-3 py-2 text-[12.5px] text-[#9a5b10]">
          <div className="mb-1 flex items-center gap-1.5 font-bold">
            <AlertTriangle size={14} /> {d.canReview ? "Check before approving" : "Warnings"}
          </div>
          {r.verificationNote && <div>{r.verificationNote}</div>}
          {d.duplicates.map((x) => (
            <div key={x.userId}>
              Same {x.matches.join(" + ")} as {x.name} ({x.phone}, {ROLE[x.role] ?? x.role}) — KYC {x.status.toLowerCase()}
            </div>
          ))}
        </div>
      )}

      <dl className="grid gap-x-6 gap-y-1.5 text-[13px] md:grid-cols-2">
        {info.map(([k, v]) => (
          <div key={k} className="flex gap-2">
            <dt className="w-28 shrink-0 font-bold text-ink-600">{k}</dt>
            <dd className="text-ink-800">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 rounded-sm border border-ink-200 p-3 text-[12.5px]">
        <div className="mb-1.5 flex items-center justify-between font-bold text-ink-700">
          eKYC checks
          {d.canReview && ekycOn && (
            <Button size="sm" variant="secondary" loading={busy === "verify-pan"} onClick={() => act("verify-pan")}>
              Re-check PAN
            </Button>
          )}
        </div>
        <div>
          PAN: <CheckMark value={r.panVerified} /> {r.panVerified === null ? "not checked" : r.panVerified ? "valid" : "invalid"}
          {r.panName && (
            <>
              {" "}
              — name on PAN <b>{r.panName}</b>
              <Score value={r.panNameScore} threshold={T} />
            </>
          )}
        </div>
        <div>
          Aadhaar OTP: <CheckMark value={r.aadhaarVerified ? true : null} /> {r.aadhaarVerified ? "verified" : "not done"}
          {r.aadhaarName && (
            <>
              {" "}
              — name on Aadhaar <b>{r.aadhaarName}</b>
              <Score value={r.aadhaarNameScore} threshold={T} />
            </>
          )}
        </div>
        {r.ekycData && (
          <div className="text-ink-500">
            Aadhaar data: DOB {r.ekycData.dob ?? "-"}, gender {r.ekycData.gender ?? "-"}, address {r.ekycData.address ?? "-"}
          </div>
        )}
      </div>

      <div className="mt-4">
        <div className="mb-2 text-[13px] font-bold text-ink-700">Documents</div>
        {d.canViewDocuments ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-6">
            {r.documents.map((doc) => (
              <DocThumb key={doc.id} doc={doc} onOpen={() => setOpen(doc)} />
            ))}
          </div>
        ) : (
          <p className="text-[12.5px] text-ink-500">
            {r.documents.length} document(s): {r.documents.map((x) => DOC_LABEL[x.type] ?? x.type).join(", ")}. Only the admin can open KYC documents.
          </p>
        )}
      </div>

      {d.history.length > 0 && (
        <div className="mt-4 text-[12px] text-ink-500">
          Earlier attempts:{" "}
          {d.history.map((h) => `${formatStamp(h.createdAt).slice(0, 10)} ${h.status.toLowerCase()}${h.remarks ? ` (${h.remarks})` : ""}`).join("; ")}
        </div>
      )}

      {d.canReview && (
        <div className="mt-5 border-t border-ink-200 pt-4">
          <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inputClasses} rows={2} placeholder="Remarks (required to reject — the user sees this)" maxLength={500} />
          <div className="mt-2 text-[12.5px]">
            <span className="font-bold text-ink-700">If rejecting, ask to upload again: </span>
            {r.documents.map((doc) => (
              <label key={doc.id} className="mr-3 inline-flex items-center gap-1">
                <input type="checkbox" checked={bad.includes(doc.type)} onChange={(e) => setBad(e.target.checked ? [...bad, doc.type] : bad.filter((b) => b !== doc.type))} />
                {DOC_LABEL[doc.type] ?? doc.type}
              </label>
            ))}
            <div className="text-ink-400">Unticked documents are kept for the user's next attempt.</div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="danger" loading={busy === "reject"} disabled={remarks.trim().length < 3} onClick={() => act("reject")}>
              Reject
            </Button>
            <Button loading={busy === "approve"} onClick={() => act("approve")}>
              Approve
            </Button>
          </div>
        </div>
      )}
      {open && <DocViewer doc={open} onClose={() => setOpen(null)} />}
    </Modal>
  );
}

export function KycReview({ isAdmin, ekycOn }: { isAdmin: boolean; ekycOn: boolean }) {
  const [status, setStatus] = useState("PENDING");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ requests: Row[]; total: number; page: number; pageSize: number; counts: Record<string, number> } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      api.get("/kyc/requests", { params: { status: status || undefined, search: search.trim() || undefined, page } }).then((r) => setData(r.data));
    }, 250);
    return () => clearTimeout(t);
  }, [status, search, page, tick]);

  const tabs = [
    ["PENDING", "Pending"],
    ["APPROVED", "Approved"],
    ["REJECTED", "Rejected"],
    ["", "All"],
  ];

  return (
    <div>
      {!isAdmin && <p className="mb-3 text-[12.5px] text-ink-500">KYC status of your network. Approvals are done by the admin.</p>}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {tabs.map(([v, label]) => (
          <Button key={v} size="sm" variant={status === v ? "primary" : "secondary"} onClick={() => { setStatus(v); setPage(1); }}>
            {label}
            {v && data?.counts[v] !== undefined ? ` (${data.counts[v]})` : ""}
          </Button>
        ))}
        <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Name, mobile or PAN" className={`${compactInputClasses} ml-auto w-56`} />
      </div>
      {!data ? (
        <PageLoader />
      ) : (
        <>
          <Table>
            <THead>
              <Th>Submitted</Th>
              <Th>Account</Th>
              <Th>Name on KYC</Th>
              <Th>PAN</Th>
              <Th>Aadhaar</Th>
              <Th>eKYC (PAN / Aadhaar)</Th>
              <Th>Status</Th>
              <Th />
            </THead>
            <tbody>
              {data.requests.length === 0 && (
                <Tr>
                  <Td colSpan={8} className="py-6 text-center text-ink-400">
                    No KYC requests.
                  </Td>
                </Tr>
              )}
              {data.requests.map((r) => (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap">{formatStamp(r.createdAt)}</Td>
                  <Td className="whitespace-nowrap">
                    {r.user.name}
                    <div className="text-[11.5px] text-ink-400">
                      {r.user.phone} · {ROLE[r.user.role] ?? r.user.role}
                    </div>
                  </Td>
                  <Td>
                    {r.fullName}
                    {r.flagged && <AlertTriangle size={13} className="ml-1 inline text-[#f8ac59]" aria-label="Needs attention" />}
                  </Td>
                  <Td>{r.panNumber}</Td>
                  <Td className="whitespace-nowrap">{r.aadhaarMasked}</Td>
                  <Td>
                    <CheckMark value={r.panVerified} /> / <CheckMark value={r.aadhaarVerified ? true : null} />
                  </Td>
                  <Td>
                    <Badge>{r.status}</Badge>
                    {r.autoApproved && <div className="text-[11px] text-ink-400">auto</div>}
                  </Td>
                  <Td>
                    <Button size="sm" variant={r.status === "PENDING" && isAdmin ? "primary" : "secondary"} onClick={() => setOpenId(r.id)}>
                      {r.status === "PENDING" && isAdmin ? "Review" : "View"}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />
        </>
      )}
      {openId && (
        <DetailModal
          id={openId}
          ekycOn={ekycOn}
          onClose={() => setOpenId(null)}
          onDone={() => {
            setOpenId(null);
            setTick((t) => t + 1);
          }}
        />
      )}
    </div>
  );
}
