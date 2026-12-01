import { useEffect, useState } from "react";
import { api } from "../../api/client";

export interface KycDoc {
  id: string;
  type: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface DocType {
  type: string;
  label: string;
  required: boolean;
  imagesOnly: boolean;
  accept: string[];
}

export const DOC_LABEL: Record<string, string> = {
  PAN_CARD: "PAN card",
  AADHAAR_FRONT: "Aadhaar — front",
  AADHAAR_BACK: "Aadhaar — back",
  PHOTO: "Photo",
  SHOP_PHOTO: "Shop photo",
  BANK_PROOF: "Cancelled cheque / passbook",
};

export const fileSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Documents are only reachable with the login token, so they are fetched as blobs. */
export function useDocUrl(id: string | null) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!id) return;
    let made: string | null = null;
    let alive = true;
    api
      .get(`/kyc/documents/${id}/file`, { responseType: "blob" })
      .then((r) => {
        made = URL.createObjectURL(r.data as Blob);
        if (alive) setUrl(made);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id]);
  return { url, failed };
}

