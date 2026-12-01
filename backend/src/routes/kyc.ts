import { Router, type Request } from "express";
import multer from "multer";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { logActivity } from "../utils/activityLog";
import { getDescendantUserIds } from "../utils/hierarchy";
import { notifyUser } from "../services/notify";
import { encryptText, lookupHash } from "../services/crypto";
import { deleteFile, getFile, newStorageKey, putFile } from "../services/storage";
import { KYC_DOCUMENTS, MAX_DOC_BYTES, detectFileType, type KycDocType } from "../services/kyc/kyc";
import { NAME_MATCH_THRESHOLD, PAN_RE, isValidAadhaar, maskAadhaar, nameMatchScore } from "../services/kyc/identity";
import {
  ekycConfig,
  ekycHttpConfigSchema,
  ekycMode,
  startAadhaarOtp,
  verifyAadhaarOtp,
  verifyPan,
} from "../services/kyc/ekyc";
import type { KycDocument, KycRequest, Prisma } from "../generated/prisma/client";

/**
 * KYC: users upload documents + submit details (optionally verified by eKYC); the admin
 * reviews and approves/rejects. Managers (MD/Distributor) see their downline's KYC status
 * read-only. Aadhaar numbers are stored encrypted and only ever shown masked.
 */
export const kycRouter = Router();

kycRouter.use(authenticate);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOC_BYTES, files: 1, fields: 5 } });

const OPEN_STATUSES = ["NOT_SUBMITTED", "REJECTED"] as const;
const EKYC_OTP_MINUTES = 10;
const EKYC_MAX_ATTEMPTS = 3;

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

function docView(d: KycDocument) {
  return { id: d.id, type: d.type, fileName: d.fileName, mimeType: d.mimeType, sizeBytes: d.sizeBytes, createdAt: d.createdAt };
}

/** What the user themselves sees about a request. */
function userView(r: KycRequest & { documents?: KycDocument[] }) {
  return {
    id: r.id,
    status: r.status,
    remarks: r.remarks,
    fullName: r.fullName,
    dateOfBirth: ymd(r.dateOfBirth),
    aadhaarMasked: maskAadhaar(r.aadhaarLast4),
    panNumber: r.panNumber,
    address: r.address,
    pincode: r.pincode,
    shopName: r.shopName,
    aadhaarVerified: r.aadhaarVerified,
    createdAt: r.createdAt,
    reviewedAt: r.reviewedAt,
    documents: (r.documents ?? []).map(docView),
  };
}

async function assertCanEdit(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { kycStatus: true } });
  if (!(OPEN_STATUSES as readonly string[]).includes(user.kycStatus)) {
    throw new HttpError(409, `KYC is already ${user.kycStatus.toLowerCase()}`);
  }
}

// ---- The user's own KYC ------------------------------------------------------------

kycRouter.get("/me", async (req, res) => {
  const userId = req.user!.userId;
  const [user, latest, drafts, mode, session] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { kycStatus: true } }),
    prisma.kycRequest.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, include: { documents: true } }),
    prisma.kycDocument.findMany({ where: { userId, kycRequestId: null }, orderBy: { createdAt: "asc" } }),
    ekycMode(),
    prisma.ekycSession.findFirst({ where: { userId, status: "VERIFIED", usedAt: null }, orderBy: { createdAt: "desc" } }),
  ]);
  res.json({
    kycStatus: user?.kycStatus,
    latest: latest ? userView(latest) : null,
    drafts: drafts.map(docView),
    documentTypes: KYC_DOCUMENTS.map((d) => ({ ...d, accept: d.imagesOnly ? ["image/jpeg", "image/png"] : ["image/jpeg", "image/png", "application/pdf"] })),
    maxFileBytes: MAX_DOC_BYTES,
    aadhaarOtpAvailable: mode !== "OFF",
    verifiedAadhaar: session ? { sessionId: session.id, aadhaarMasked: maskAadhaar(session.aadhaarLast4) } : null,
  });
});

kycRouter.post("/documents", upload.single("file"), async (req, res) => {
  const userId = req.user!.userId;
  const type = String(req.body?.type ?? "") as KycDocType;
  const def = KYC_DOCUMENTS.find((d) => d.type === type);
  if (!def) throw new HttpError(400, `type must be one of ${KYC_DOCUMENTS.map((d) => d.type).join(", ")}`);
  if (!req.file) throw new HttpError(400, "Attach the file in the 'file' field (multipart/form-data)");
  await assertCanEdit(userId);
  const kind = detectFileType(req.file.buffer);
  if (!kind || (def.imagesOnly && kind.mime === "application/pdf")) {
    throw new HttpError(400, def.imagesOnly ? "Upload a JPG or PNG image" : "Upload a JPG, PNG or PDF file");
  }

  const storageKey = newStorageKey("kyc");
  await putFile(storageKey, req.file.buffer);
  const old = await prisma.kycDocument.findMany({ where: { userId, kycRequestId: null, type } });
  const doc = await prisma.$transaction(async (tx) => {
    await tx.kycDocument.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    return tx.kycDocument.create({
      data: {
        userId,
        type,
        fileName: (req.file!.originalname || `${type.toLowerCase()}.${kind.ext}`).replace(/[^\w.\- ]/g, "_").slice(0, 100),
        mimeType: kind.mime,
        sizeBytes: req.file!.size,
        storageKey,
        sha256: crypto.createHash("sha256").update(req.file!.buffer).digest("hex"),
      },
    });
  });
  await Promise.all(old.map((o) => deleteFile(o.storageKey).catch(() => null)));
  res.status(201).json({ document: docView(doc) });
});

kycRouter.delete("/documents/:id", async (req, res) => {
  const doc = await prisma.kycDocument.findUnique({ where: { id: String(req.params.id) } });
  if (!doc || doc.userId !== req.user!.userId) throw new HttpError(404, "Document not found");
  if (doc.kycRequestId) throw new HttpError(409, "A submitted document cannot be removed");
  await prisma.kycDocument.delete({ where: { id: doc.id } });
  await deleteFile(doc.storageKey).catch(() => null);
  res.json({ ok: true });
});

// The file itself: its owner, or an admin (every admin view is written to the activity log).
kycRouter.get("/documents/:id/file", async (req, res) => {
  const doc = await prisma.kycDocument.findUnique({ where: { id: String(req.params.id) } });
  const me = req.user!;
  if (!doc || (doc.userId !== me.userId && me.role !== "ADMIN")) throw new HttpError(404, "Document not found");
  const data = await getFile(doc.storageKey);
  if (doc.userId !== me.userId) {
    await logActivity(req, "KYC_DOCUMENT_VIEWED", { userId: me.userId, details: `${doc.type} of user ${doc.userId}` });
  }
  res.setHeader("Content-Type", doc.mimeType);
  res.setHeader("Content-Disposition", `inline; filename="${doc.type.toLowerCase()}.${doc.mimeType.split("/")[1]}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.send(data);
});

// ---- Aadhaar OTP eKYC ----------------------------------------------------------------

const aadhaarSchema = z.object({ aadhaarNumber: z.string().regex(/^\d{12}$/, "Aadhaar number must be 12 digits") });

kycRouter.post("/ekyc/aadhaar/otp", async (req, res) => {
  const parsed = aadhaarSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const userId = req.user!.userId;
  const aadhaar = parsed.data.aadhaarNumber;
  if (!isValidAadhaar(aadhaar)) throw new HttpError(400, "This is not a valid Aadhaar number — please check it");
  if ((await ekycMode()) === "OFF") throw new HttpError(400, "Aadhaar OTP verification is not available");
  await assertCanEdit(userId);
  const recent = await prisma.ekycSession.count({ where: { userId, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } } });
  if (recent >= 3) throw new HttpError(429, "Too many OTP requests. Try again in 10 minutes.");

  const r = await startAadhaarOtp(aadhaar);
  if (!r.ok) throw new HttpError(400, r.error ?? "Could not send the Aadhaar OTP");
  const session = await prisma.ekycSession.create({
    data: {
      userId,
      vendorRefId: r.refId!,
      aadhaarLast4: aadhaar.slice(-4),
      aadhaarHash: lookupHash(aadhaar),
      expiresAt: new Date(Date.now() + EKYC_OTP_MINUTES * 60 * 1000),
    },
  });
  res.json({ sessionId: session.id, expiresInSeconds: EKYC_OTP_MINUTES * 60, message: "OTP sent to the mobile number linked with Aadhaar" });
});

const otpSchema = z.object({ sessionId: z.string().uuid(), otp: z.string().regex(/^\d{4,8}$/, "Enter the OTP") });

kycRouter.post("/ekyc/aadhaar/verify", async (req, res) => {
  const parsed = otpSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const userId = req.user!.userId;
  const session = await prisma.ekycSession.findUnique({ where: { id: parsed.data.sessionId } });
  if (!session || session.userId !== userId) throw new HttpError(404, "Verification not found — request a new OTP");
  if (session.status !== "OTP_SENT" || session.expiresAt < new Date()) throw new HttpError(410, "This OTP has expired — request a new one");
  // Claim an attempt atomically, so parallel guesses can't exceed the limit.
  const claimed = await prisma.ekycSession.updateMany({
    where: { id: session.id, status: "OTP_SENT", attempts: { lt: EKYC_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count === 0) throw new HttpError(429, "Too many wrong OTPs — request a new one");

  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
  const r = await verifyAadhaarOtp(session.vendorRefId, parsed.data.otp, user.name);
  if (r.verified) {
    await prisma.ekycSession.update({ where: { id: session.id }, data: { status: "VERIFIED", result: r.data as unknown as Prisma.InputJsonValue } });
    return res.json({ verified: true, name: r.data?.name ?? null, aadhaarMasked: maskAadhaar(session.aadhaarLast4) });
  }
  if (!r.checked) throw new HttpError(502, r.error ?? "The verification service did not answer. Try again.");
  const left = EKYC_MAX_ATTEMPTS - session.attempts - 1;
  if (left <= 0) await prisma.ekycSession.update({ where: { id: session.id }, data: { status: "FAILED", error: r.error } });
  throw new HttpError(400, left > 0 ? `${r.error ?? "Wrong OTP"}. ${left} attempt(s) left.` : "Wrong OTP — request a new one");
});

// ---- Submit ----------------------------------------------------------------------------

const submitSchema = z.object({
  fullName: z.string().trim().min(3, "Enter your full name as on PAN").max(100),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date of birth must be YYYY-MM-DD"),
  aadhaarNumber: z.string().regex(/^\d{12}$/, "Aadhaar number must be 12 digits"),
  panNumber: z.string().trim().transform((v) => v.toUpperCase()).pipe(z.string().regex(PAN_RE, "PAN must be in the format ABCDE1234F")),
  address: z.string().trim().min(10, "Enter your full address").max(300),
  pincode: z.string().regex(/^[1-9]\d{5}$/, "Pincode must be 6 digits"),
  shopName: z.string().trim().max(100).optional().nullable(),
  ekycSessionId: z.string().uuid().optional().nullable(),
});

/** Other accounts with a pending/approved KYC using the same Aadhaar or PAN. */
async function findDuplicates(userId: string, aadhaarHash: string | null, pan: string) {
  const rows = await prisma.kycRequest.findMany({
    where: {
      userId: { not: userId },
      status: { in: ["PENDING", "APPROVED"] },
      OR: [...(aadhaarHash ? [{ aadhaarHash }] : []), { panNumber: pan }],
    },
    include: { user: { select: { id: true, name: true, phone: true, role: true } } },
  });
  return rows.map((r) => ({
    userId: r.user.id,
    name: r.user.name,
    phone: r.user.phone,
    role: r.user.role,
    status: r.status,
    matches: [...(aadhaarHash && r.aadhaarHash === aadhaarHash ? ["AADHAAR"] : []), ...(r.panNumber === pan ? ["PAN"] : [])],
  }));
}

kycRouter.post("/", async (req, res) => {
  const parsed = submitSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => i.message).join("; "));
  const d = parsed.data;
  const userId = req.user!.userId;

  if (!isValidAadhaar(d.aadhaarNumber)) throw new HttpError(400, "This is not a valid Aadhaar number — please check it");
  const dob = new Date(`${d.dateOfBirth}T00:00:00Z`);
  const age = (Date.now() - dob.getTime()) / (365.25 * 24 * 3600 * 1000);
  if (Number.isNaN(age) || age < 18 || age > 100) throw new HttpError(400, "You must be at least 18 years old");
  await assertCanEdit(userId);

  const drafts = await prisma.kycDocument.findMany({ where: { userId, kycRequestId: null } });
  const missing = KYC_DOCUMENTS.filter((t) => t.required && !drafts.some((x) => x.type === t.type));
  if (missing.length) throw new HttpError(400, `Upload these documents first: ${missing.map((m) => m.label).join(", ")}`);

  const aadhaarHash = lookupHash(d.aadhaarNumber);
  let session = null;
  if (d.ekycSessionId) {
    session = await prisma.ekycSession.findUnique({ where: { id: d.ekycSessionId } });
    if (!session || session.userId !== userId || session.status !== "VERIFIED" || session.usedAt) {
      throw new HttpError(400, "Aadhaar verification not found — verify with OTP again");
    }
    if (session.aadhaarHash !== aadhaarHash) throw new HttpError(400, "The Aadhaar number differs from the one verified by OTP");
  }
  const aadhaarData = (session?.result ?? null) as { name?: string | null } | null;
  const aadhaarName = aadhaarData?.name ?? null;

  // PAN check (when an eKYC vendor is set). Done before the DB transaction: it is a network call.
  const config = await ekycConfig();
  const pan = config && config.mode !== "OFF" ? await verifyPan(d.panNumber, d.fullName, d.dateOfBirth) : null;
  const panScore = pan?.nameOnPan ? nameMatchScore(d.fullName, pan.nameOnPan) : null;
  const aadhaarScore = aadhaarName ? nameMatchScore(d.fullName, aadhaarName) : null;
  const duplicates = await findDuplicates(userId, aadhaarHash, d.panNumber);

  const auto =
    Boolean(config?.autoApprove) &&
    pan?.checked === true &&
    pan.valid &&
    (panScore ?? 0) >= NAME_MATCH_THRESHOLD &&
    Boolean(session) &&
    (aadhaarScore ?? 0) >= NAME_MATCH_THRESHOLD &&
    duplicates.length === 0;

  const notes = [
    pan && !pan.checked ? `PAN check failed: ${pan.error}` : null,
    pan?.checked && !pan.valid ? `PAN invalid: ${pan.error ?? "not found"}` : null,
    duplicates.length ? `Same Aadhaar/PAN on ${duplicates.length} other account(s)` : null,
  ].filter(Boolean);

  const request = await prisma.$transaction(async (tx) => {
    // Claim the user's KYC slot atomically: two parallel submissions can't both pass.
    const claimed = await tx.user.updateMany({
      where: { id: userId, kycStatus: { in: [...OPEN_STATUSES] } },
      data: { kycStatus: auto ? "APPROVED" : "PENDING" },
    });
    if (claimed.count === 0) throw new HttpError(409, "KYC is already submitted");
    if (session) {
      const used = await tx.ekycSession.updateMany({ where: { id: session.id, usedAt: null }, data: { usedAt: new Date() } });
      if (used.count === 0) throw new HttpError(400, "Aadhaar verification already used — verify with OTP again");
    }
    const created = await tx.kycRequest.create({
      data: {
        userId,
        aadhaarLast4: d.aadhaarNumber.slice(-4),
        aadhaarEncrypted: encryptText(d.aadhaarNumber),
        aadhaarHash,
        panNumber: d.panNumber,
        fullName: d.fullName,
        dateOfBirth: dob,
        address: d.address,
        pincode: d.pincode,
        shopName: d.shopName?.trim() || null,
        status: auto ? "APPROVED" : "PENDING",
        autoApproved: auto,
        reviewedAt: auto ? new Date() : null,
        remarks: auto ? "Verified automatically (eKYC)" : null,
        panVerified: pan?.checked ? pan.valid : null,
        panName: pan?.nameOnPan ?? null,
        panNameScore: panScore,
        aadhaarVerified: Boolean(session),
        aadhaarName,
        aadhaarNameScore: aadhaarScore,
        ekycData: (session?.result ?? undefined) as Prisma.InputJsonValue | undefined,
        verificationNote: notes.length ? notes.join(". ") : null,
      },
    });
    await tx.kycDocument.updateMany({ where: { id: { in: drafts.map((x) => x.id) } }, data: { kycRequestId: created.id } });
    return tx.kycRequest.findUniqueOrThrow({ where: { id: created.id }, include: { documents: true } });
  });

  if (auto) await notifyUser(userId, "Your KYC is approved. All services are now available.", { title: "KYC approved", data: { type: "KYC", status: "APPROVED" } });
  res.status(201).json({ request: userView(request) });
});

// ---- Review (admin) / view (managers, own downline, read-only) -------------------------

const STAFF = ["ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR"];

async function scopeUserIds(req: Request): Promise<string[] | null> {
  if (req.user!.role === "ADMIN") return null; // everyone
  return getDescendantUserIds(req.user!.userId);
}

kycRouter.get("/requests", authorize(...STAFF), async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = 50;
  const scope = await scopeUserIds(req);
  const search = q.search?.trim();
  const where: Prisma.KycRequestWhereInput = {
    ...(scope ? { userId: { in: scope } } : {}),
    ...(q.status && ["PENDING", "APPROVED", "REJECTED"].includes(q.status) ? { status: q.status as "PENDING" } : {}),
    ...(search
      ? {
          OR: [
            { fullName: { contains: search, mode: "insensitive" } },
            { panNumber: { contains: search.toUpperCase() } },
            { user: { phone: { contains: search } } },
            { user: { name: { contains: search, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const [rows, total, counts] = await Promise.all([
    prisma.kycRequest.findMany({
      where,
      include: { user: { select: { id: true, name: true, phone: true, role: true } }, _count: { select: { documents: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.kycRequest.count({ where }),
    prisma.kycRequest.groupBy({ by: ["status"], where: scope ? { userId: { in: scope } } : {}, _count: true }),
  ]);
  res.json({
    requests: rows.map((r) => ({
      id: r.id,
      user: r.user,
      fullName: r.fullName,
      panNumber: r.panNumber,
      aadhaarMasked: maskAadhaar(r.aadhaarLast4),
      status: r.status,
      panVerified: r.panVerified,
      aadhaarVerified: r.aadhaarVerified,
      autoApproved: r.autoApproved,
      flagged: Boolean(r.verificationNote),
      documents: r._count.documents,
      createdAt: r.createdAt,
      reviewedAt: r.reviewedAt,
    })),
    total,
    page,
    pageSize,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
  });
});

async function loadInScope(req: Request) {
  const r = await prisma.kycRequest.findUnique({
    where: { id: String(req.params.id) },
    include: { user: { select: { id: true, name: true, phone: true, role: true, email: true } }, documents: true },
  });
  const scope = await scopeUserIds(req);
  if (!r || (scope && !scope.includes(r.userId))) throw new HttpError(404, "KYC request not found");
  return r;
}

kycRouter.get("/requests/:id", authorize(...STAFF), async (req, res) => {
  const r = await loadInScope(req);
  const isAdmin = req.user!.role === "ADMIN";
  const [duplicates, reviewer, history] = await Promise.all([
    findDuplicates(r.userId, r.aadhaarHash, r.panNumber),
    r.reviewedById ? prisma.user.findUnique({ where: { id: r.reviewedById }, select: { name: true } }) : null,
    prisma.kycRequest.findMany({ where: { userId: r.userId, id: { not: r.id } }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, remarks: true, createdAt: true } }),
  ]);
  res.json({
    request: {
      ...userView(r),
      user: r.user,
      panVerified: r.panVerified,
      panName: r.panName,
      panNameScore: r.panNameScore,
      aadhaarName: r.aadhaarName,
      aadhaarNameScore: r.aadhaarNameScore,
      ekycData: r.ekycData,
      autoApproved: r.autoApproved,
      verificationNote: r.verificationNote,
      reviewedBy: reviewer?.name ?? null,
      // Managers see that documents exist but cannot open them (admin only).
      documents: r.documents.map(docView),
    },
    duplicates,
    history,
    nameMatchThreshold: NAME_MATCH_THRESHOLD,
    canReview: isAdmin && r.status === "PENDING",
    canViewDocuments: isAdmin,
  });
});

const approveSchema = z.object({ remarks: z.string().trim().max(500).optional() });

kycRouter.post("/requests/:id/approve", authorize("ADMIN"), async (req, res) => {
  const parsed = approveSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const r = await loadInScope(req);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.kycRequest.updateMany({
      where: { id: r.id, status: "PENDING" },
      data: { status: "APPROVED", remarks: parsed.data.remarks || null, reviewedById: req.user!.userId, reviewedAt: new Date() },
    });
    if (claimed.count === 0) throw new HttpError(409, "This request is no longer pending");
    await tx.user.update({ where: { id: r.userId }, data: { kycStatus: "APPROVED" } });
  });
  await logActivity(req, "KYC_APPROVED", { userId: req.user!.userId, details: `${r.user.phone} (${r.id})` });
  await notifyUser(r.userId, "Your KYC is approved. All services are now available.", { title: "KYC approved", data: { type: "KYC", status: "APPROVED" } });
  res.json({ ok: true });
});

const rejectSchema = z.object({
  remarks: z.string().trim().min(3, "Write the reason for rejection (the user sees it)").max(500),
  // Documents that must be uploaded again; the rest are carried over to the user's next attempt.
  badDocuments: z.array(z.string()).optional().default([]),
});

kycRouter.post("/requests/:id/reject", authorize("ADMIN"), async (req, res) => {
  const parsed = rejectSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const r = await loadInScope(req);
  const keep = r.documents.filter((doc) => !parsed.data.badDocuments.includes(doc.type));
  // Copies of the good documents become drafts for the resubmission (new storage keys, so the
  // rejected request keeps its own files as history).
  const copies = await Promise.all(
    keep.map(async (doc) => {
      const key = newStorageKey("kyc");
      await putFile(key, await getFile(doc.storageKey));
      return { userId: doc.userId, type: doc.type, fileName: doc.fileName, mimeType: doc.mimeType, sizeBytes: doc.sizeBytes, storageKey: key, sha256: doc.sha256 };
    })
  );
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.kycRequest.updateMany({
        where: { id: r.id, status: "PENDING" },
        data: { status: "REJECTED", remarks: parsed.data.remarks, reviewedById: req.user!.userId, reviewedAt: new Date() },
      });
      if (claimed.count === 0) throw new HttpError(409, "This request is no longer pending");
      await tx.user.update({ where: { id: r.userId }, data: { kycStatus: "REJECTED" } });
      if (copies.length) await tx.kycDocument.createMany({ data: copies });
    });
  } catch (e) {
    await Promise.all(copies.map((c) => deleteFile(c.storageKey).catch(() => null)));
    throw e;
  }
  await logActivity(req, "KYC_REJECTED", { userId: req.user!.userId, details: `${r.user.phone} (${r.id}): ${parsed.data.remarks}` });
  const redo = parsed.data.badDocuments.length
    ? ` Upload again: ${KYC_DOCUMENTS.filter((t) => parsed.data.badDocuments.includes(t.type)).map((t) => t.label).join(", ")}.`
    : "";
  await notifyUser(r.userId, `Your KYC was rejected: ${parsed.data.remarks}.${redo} Please correct and submit again.`, {
    title: "KYC rejected",
    data: { type: "KYC", status: "REJECTED" },
  });
  res.json({ ok: true, carriedOver: copies.length });
});

// Re-run the PAN check on a pending request (e.g. after the eKYC vendor was set up).
kycRouter.post("/requests/:id/verify-pan", authorize("ADMIN"), async (req, res) => {
  const r = await loadInScope(req);
  if ((await ekycMode()) === "OFF") throw new HttpError(400, "Set up an eKYC vendor first (eKYC Settings)");
  const pan = await verifyPan(r.panNumber, r.fullName, ymd(r.dateOfBirth) ?? undefined);
  if (!pan.checked) throw new HttpError(502, `PAN check failed: ${pan.error}`);
  const score = pan.nameOnPan ? nameMatchScore(r.fullName, pan.nameOnPan) : null;
  await prisma.kycRequest.update({ where: { id: r.id }, data: { panVerified: pan.valid, panName: pan.nameOnPan, panNameScore: score } });
  res.json({ panVerified: pan.valid, panName: pan.nameOnPan, panNameScore: score, error: pan.error ?? null });
});

// ---- Settings (admin) -------------------------------------------------------------------

const hint = (v: string) => (v ? `${v.slice(0, 3)}${"*".repeat(Math.min(10, Math.max(3, v.length - 3)))}` : "");

kycRouter.get("/settings", authorize("ADMIN"), async (_req, res) => {
  const [c, required] = await Promise.all([ekycConfig(), prisma.systemSetting.findUnique({ where: { key: "kycRequiredForServices" } })]);
  res.json({
    requiredForServices: required?.value === "true",
    ekyc: {
      mode: c?.mode ?? "OFF",
      name: c?.name ?? "eKYC vendor",
      apiKeyHint: hint(c?.apiKey ?? ""),
      hasApiKey: Boolean(c?.apiKey),
      hasApiSecret: Boolean(c?.apiSecret),
      autoApprove: c?.autoApprove ?? false,
      httpConfig: ekycHttpConfigSchema.parse(c?.httpConfig ?? {}),
    },
  });
});

const settingsSchema = z.object({
  requiredForServices: z.boolean(),
  ekyc: z.object({
    mode: z.enum(["OFF", "MOCK", "HTTP"]),
    name: z.string().trim().min(2).max(60),
    apiKey: z.string().max(500).optional(),
    apiSecret: z.string().max(500).optional(),
    autoApprove: z.boolean(),
    httpConfig: ekycHttpConfigSchema,
  }),
});

kycRouter.put("/settings", authorize("ADMIN"), async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  const { requiredForServices, ekyc } = parsed.data;
  if (ekyc.mode === "HTTP" && !ekyc.httpConfig.pan.url.trim()) throw new HttpError(400, "Enter at least the PAN verification URL");
  if (ekyc.mode === "MOCK" && process.env.NODE_ENV === "production") throw new HttpError(400, "Test mode is not allowed on a live server");
  const existing = await ekycConfig();
  const data = {
    mode: ekyc.mode,
    name: ekyc.name,
    autoApprove: ekyc.autoApprove,
    httpConfig: ekyc.httpConfig,
    ...(ekyc.apiKey ? { apiKey: ekyc.apiKey } : {}),
    ...(ekyc.apiSecret ? { apiSecret: ekyc.apiSecret } : {}),
  };
  await prisma.$transaction([
    existing ? prisma.ekycConfig.update({ where: { id: existing.id }, data }) : prisma.ekycConfig.create({ data }),
    prisma.systemSetting.upsert({
      where: { key: "kycRequiredForServices" },
      update: { value: String(requiredForServices) },
      create: { key: "kycRequiredForServices", value: String(requiredForServices) },
    }),
  ]);
  await logActivity(req, "KYC_SETTINGS_UPDATED", { userId: req.user!.userId, details: `eKYC ${ekyc.mode}, required=${requiredForServices}, auto=${ekyc.autoApprove}` });
  res.json({ ok: true });
});

const testPanSchema = z.object({ panNumber: z.string().trim().toUpperCase().regex(PAN_RE, "PAN must be in the format ABCDE1234F"), name: z.string().trim().min(2).max(100) });

kycRouter.post("/settings/test-pan", authorize("ADMIN"), async (req, res) => {
  const parsed = testPanSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const pan = await verifyPan(parsed.data.panNumber, parsed.data.name);
  res.json({ ...pan, nameScore: pan.nameOnPan ? nameMatchScore(parsed.data.name, pan.nameOnPan) : null });
});
