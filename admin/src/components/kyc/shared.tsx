import { Loader2 } from "lucide-react";
import { DOC_LABEL, fileSize, useDocUrl, type KycDoc } from "./kycUtils";
import { Modal } from "../ui/Modal";

export function DocThumb({ doc, onOpen }: { doc: KycDoc; onOpen: () => void }) {
  const { url, failed } = useDocUrl(doc.mimeType.startsWith("image/") ? doc.id : null);
  return (
    <button type="button" onClick={onOpen} className="group flex w-full flex-col overflow-hidden rounded-sm border border-ink-200 bg-white text-left hover:border-brand-500">
      <div className="flex h-28 items-center justify-center bg-ink-50">
        {doc.mimeType === "application/pdf" ? (
          <span className="rounded-sm bg-[#ed5565] px-2 py-1 text-[12px] font-bold text-white">PDF</span>
        ) : url ? (
          <img src={url} alt={DOC_LABEL[doc.type] ?? doc.type} className="h-full w-full object-cover" />
        ) : failed ? (
          <span className="text-[12px] text-ink-400">Not available</span>
        ) : (
          <Loader2 size={16} className="animate-spin text-ink-300" />
        )}
      </div>
      <div className="px-2 py-1.5 text-[12px]">
        <div className="font-bold text-ink-700">{DOC_LABEL[doc.type] ?? doc.type}</div>
        <div className="truncate text-ink-400">{fileSize(doc.sizeBytes)}</div>
      </div>
    </button>
  );
}

export function DocViewer({ doc, onClose }: { doc: KycDoc; onClose: () => void }) {
  const { url, failed } = useDocUrl(doc.id);
  return (
    <Modal title={DOC_LABEL[doc.type] ?? doc.type} onClose={onClose} wide>
      {failed ? (
        <p className="text-[13px] text-ink-500">Could not load this document.</p>
      ) : !url ? (
        <div className="flex justify-center py-10 text-ink-400">
          <Loader2 className="animate-spin" />
        </div>
      ) : doc.mimeType === "application/pdf" ? (
        <iframe src={url} title={doc.type} className="h-[65vh] w-full border border-ink-200" />
      ) : (
        <img src={url} alt={doc.type} className="mx-auto max-h-[65vh]" />
      )}
      <div className="mt-2 text-[12px] text-ink-400">
        {doc.fileName} · {fileSize(doc.sizeBytes)}
      </div>
    </Modal>
  );
}

export function Notice({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return (
    <div className={`mb-3 rounded-sm border px-3 py-2 text-[13px] ${msg.ok ? "border-brand-200 bg-brand-50 text-brand-700" : "border-red-200 bg-red-50 text-red-700"}`}>
      {msg.text}
    </div>
  );
}

/** ✓ / ✗ / — for an eKYC check that may not have run. */
export function CheckMark({ value }: { value: boolean | null | undefined }) {
  if (value === true) return <span className="font-bold text-brand-600">✓</span>;
  if (value === false) return <span className="font-bold text-[#ed5565]">✗</span>;
  return <span className="text-ink-300">—</span>;
}
