import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { getDescendantUserIds } from "../utils/hierarchy";
import { logActivity } from "../utils/activityLog";
import { notifyUser as notify } from "../services/notify";
import type { Prisma } from "../generated/prisma/client";

// Support tickets. Users raise complaints (usually about a transaction) and talk to
// support in a thread; staff — the admin for everything, a distributor / master
// distributor for their downline — reply, add internal notes, assign, prioritise and
// resolve. Every public reply or status change notifies the user in-app.
export const complaintsRouter = Router();

complaintsRouter.use(authenticate);

const STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const;
const CATEGORIES = ["TRANSACTION", "WALLET", "ACCOUNT", "OTHER"] as const;
const PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;
const STAFF = ["ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR"];

const txnSummarySelect = {
  id: true,
  type: true,
  identifier: true,
  amount: true,
  status: true,
  providerRefId: true,
  createdAt: true,
  operator: { select: { name: true } },
} as const;

async function notifyUser(userId: string, message: string) {
  await notify(userId, message, { title: "Support ticket update", data: { type: "COMPLAINT" } });
}

async function authorName(userId: string) {
  return (await prisma.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? "Support";
}

// ---- The user's side --------------------------------------------------------------

const createSchema = z.object({
  subject: z.string().trim().min(3).max(150),
  description: z.string().trim().min(5).max(2000),
  transactionRef: z.string().optional(),
  category: z.enum(CATEGORIES).optional(),
});

complaintsRouter.post("/", async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const userId = req.user!.userId;
  const { subject, description, transactionRef } = parsed.data;
  let priority: (typeof PRIORITIES)[number] = "NORMAL";

  if (transactionRef) {
    const txn = await prisma.transaction.findUnique({ where: { id: transactionRef }, select: { userId: true, status: true } });
    if (!txn || txn.userId !== userId) {
      throw new HttpError(400, "That transaction doesn't belong to your account");
    }
    const open = await prisma.complaint.findFirst({
      where: { userId, transactionRef, status: { in: ["OPEN", "IN_PROGRESS"] } },
      select: { ticketNo: true },
    });
    if (open) {
      throw new HttpError(409, `You already have an open complaint for this transaction (ticket #${open.ticketNo})`);
    }
    // Money stuck in a pending transaction is the most urgent kind of complaint.
    if (txn.status === "PENDING") priority = "HIGH";
  }

  const complaint = await prisma.complaint.create({
    data: {
      userId,
      subject,
      description,
      transactionRef,
      category: parsed.data.category ?? (transactionRef ? "TRANSACTION" : "OTHER"),
      priority,
    },
  });
  res.status(201).json({ complaint });
});

complaintsRouter.get("/", async (req, res) => {
  const complaints = await prisma.complaint.findMany({
    where: { userId: req.user!.userId },
    orderBy: { createdAt: "desc" },
  });
  res.json({ complaints });
});

// ---- Staff side (registered before "/:id" so "team" isn't read as an id) -------------

/** null = every user (admin); otherwise the caller's whole downline. */
async function staffScope(req: Request): Promise<string[] | null> {
  if (req.user!.role === "ADMIN") return null;
  return getDescendantUserIds(req.user!.userId);
}

async function loadForStaff(req: Request, id: string) {
  const complaint = await prisma.complaint.findUnique({
    where: { id },
    include: { user: { select: { id: true, name: true, phone: true, role: true, parent: { select: { name: true } } } } },
  });
  if (!complaint) throw new HttpError(404, "Complaint not found");
  const scope = await staffScope(req);
  if (scope && !scope.includes(complaint.userId)) throw new HttpError(404, "Complaint not found");
  return complaint;
}

complaintsRouter.get("/team", authorize(...STAFF), async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const scope = await staffScope(req);
  const and: Prisma.ComplaintWhereInput[] = [];
  if (scope) and.push({ userId: { in: scope } });
  if (q.status && (STATUSES as readonly string[]).includes(q.status)) and.push({ status: q.status as (typeof STATUSES)[number] });
  if (q.priority && (PRIORITIES as readonly string[]).includes(q.priority)) and.push({ priority: q.priority });
  if (q.category && (CATEGORIES as readonly string[]).includes(q.category)) and.push({ category: q.category });
  if (q.assigned === "me") and.push({ assignedToId: req.user!.userId });
  else if (q.assigned === "unassigned") and.push({ assignedToId: null });
  if (q.search?.trim()) {
    const s = q.search.trim().replace(/^#/, "");
    and.push({
      OR: [
        ...(/^\d+$/.test(s) && s.length <= 9 ? [{ ticketNo: Number(s) }] : []),
        { subject: { contains: s, mode: "insensitive" as const } },
        { user: { phone: { contains: s } } },
        { user: { name: { contains: s, mode: "insensitive" as const } } },
        { transactionRef: { startsWith: s } },
      ],
    });
  }
  if (q.from && !isNaN(Date.parse(q.from))) and.push({ createdAt: { gte: new Date(q.from) } });
  if (q.to && !isNaN(Date.parse(q.to))) {
    const end = new Date(q.to);
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.to)) end.setHours(23, 59, 59, 999);
    and.push({ createdAt: { lte: end } });
  }
  const where = and.length ? { AND: and } : {};

  const [complaints, counts] = await Promise.all([
    prisma.complaint.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      take: 300,
      include: {
        user: { select: { id: true, name: true, phone: true } },
        _count: { select: { messages: true } },
      },
    }),
    prisma.complaint.groupBy({ by: ["status"], where: scope ? { userId: { in: scope } } : {}, _count: { _all: true } }),
  ]);

  const assigneeIds = [...new Set(complaints.map((c) => c.assignedToId).filter((v): v is string => Boolean(v)))];
  const assignees = await prisma.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, name: true } });
  const nameOf = new Map(assignees.map((a) => [a.id, a.name]));
  const txnIds = complaints.map((c) => c.transactionRef).filter((v): v is string => Boolean(v));
  const txns = await prisma.transaction.findMany({ where: { id: { in: txnIds } }, select: txnSummarySelect });
  const txnOf = new Map(txns.map((t) => [t.id, t]));

  res.json({
    complaints: complaints.map((c) => ({
      ...c,
      assignedToName: c.assignedToId ? nameOf.get(c.assignedToId) ?? null : null,
      transaction: c.transactionRef ? txnOf.get(c.transactionRef) ?? null : null,
    })),
    counts: Object.fromEntries(STATUSES.map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])),
  });
});

// Who a ticket can be assigned to: admins, plus the caller themself.
complaintsRouter.get("/team/assignees", authorize(...STAFF), async (req, res) => {
  const users = await prisma.user.findMany({
    where: { OR: [{ role: "ADMIN", status: "ACTIVE" }, { id: req.user!.userId }] },
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" },
  });
  res.json({ users });
});

complaintsRouter.get("/team/:id", authorize(...STAFF), async (req, res) => {
  const complaint = await loadForStaff(req, String(req.params.id));
  const [messages, transaction, assignee] = await Promise.all([
    prisma.complaintMessage.findMany({ where: { complaintId: complaint.id }, orderBy: { createdAt: "asc" } }),
    complaint.transactionRef ? prisma.transaction.findUnique({ where: { id: complaint.transactionRef }, select: txnSummarySelect }) : null,
    complaint.assignedToId ? prisma.user.findUnique({ where: { id: complaint.assignedToId }, select: { id: true, name: true } }) : null,
  ]);
  res.json({ complaint: { ...complaint, assignedToName: assignee?.name ?? null }, messages, transaction });
});

const staffMessageSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  internal: z.boolean().optional(),
});

complaintsRouter.post("/team/:id/messages", authorize(...STAFF), async (req, res) => {
  const parsed = staffMessageSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  const complaint = await loadForStaff(req, String(req.params.id));
  if (complaint.status === "CLOSED") throw new HttpError(409, "This ticket is closed");
  const internal = Boolean(parsed.data.internal);

  const message = await prisma.$transaction(async (tx) => {
    const m = await tx.complaintMessage.create({
      data: {
        complaintId: complaint.id,
        authorId: req.user!.userId,
        authorName: await authorName(req.user!.userId),
        fromStaff: true,
        isInternal: internal,
        message: parsed.data.message,
      },
    });
    if (!internal) {
      await tx.complaint.update({
        where: { id: complaint.id },
        // The first public reply moves a new ticket to IN_PROGRESS.
        data: { adminRemarks: parsed.data.message, ...(complaint.status === "OPEN" ? { status: "IN_PROGRESS" } : {}) },
      });
    }
    return m;
  });
  if (!internal) await notifyUser(complaint.userId, `Reply on ticket #${complaint.ticketNo}: ${parsed.data.message.slice(0, 140)}`);
  res.status(201).json({ message });
});

const staffUpdateSchema = z
  .object({
    status: z.enum(STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    category: z.enum(CATEGORIES).optional(),
    assignedToId: z.string().uuid().nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update");

async function applyStaffUpdate(req: Request, id: string, data: z.infer<typeof staffUpdateSchema>) {
  const complaint = await loadForStaff(req, id);
  if (data.assignedToId) {
    const assignee = await prisma.user.findUnique({ where: { id: data.assignedToId }, select: { role: true } });
    if (!assignee || (assignee.role !== "ADMIN" && data.assignedToId !== req.user!.userId)) {
      throw new HttpError(400, "Tickets can be assigned to an admin or to yourself");
    }
  }
  const statusChanged = data.status && data.status !== complaint.status;
  const updated = await prisma.complaint.update({
    where: { id: complaint.id },
    data: {
      ...data,
      ...(statusChanged && data.status === "RESOLVED" ? { resolvedAt: new Date() } : {}),
      ...(statusChanged && (data.status === "OPEN" || data.status === "IN_PROGRESS") ? { resolvedAt: null } : {}),
    },
  });
  if (statusChanged) {
    const words: Record<string, string> = {
      IN_PROGRESS: "is being worked on",
      RESOLVED: "has been resolved. Reply if the problem continues.",
      CLOSED: "has been closed",
      OPEN: "has been reopened",
    };
    await notifyUser(complaint.userId, `Your ticket #${complaint.ticketNo} ${words[data.status!]}`);
  }
  await logActivity(req, "COMPLAINT_UPDATED", {
    userId: req.user!.userId,
    details: `#${complaint.ticketNo}: ${Object.entries(data).map(([k, v]) => `${k}=${v}`).join(", ")}`,
  });
  return updated;
}

complaintsRouter.patch("/team/:id", authorize(...STAFF), async (req, res) => {
  const parsed = staffUpdateSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  res.json({ complaint: await applyStaffUpdate(req, String(req.params.id), parsed.data) });
});

// Older clients: PATCH /complaints/:id {status, adminRemarks} = status change + public reply.
const legacyUpdateSchema = z.object({ status: z.enum(STATUSES), adminRemarks: z.string().optional() });

complaintsRouter.patch("/:id", authorize(...STAFF), async (req, res) => {
  const parsed = legacyUpdateSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  const id = String(req.params.id);
  if (parsed.data.adminRemarks?.trim()) {
    const complaint = await loadForStaff(req, id);
    await prisma.complaintMessage.create({
      data: {
        complaintId: id,
        authorId: req.user!.userId,
        authorName: await authorName(req.user!.userId),
        fromStaff: true,
        message: parsed.data.adminRemarks.trim(),
      },
    });
    await prisma.complaint.update({ where: { id }, data: { adminRemarks: parsed.data.adminRemarks.trim() } });
    await notifyUser(complaint.userId, `Reply on ticket #${complaint.ticketNo}: ${parsed.data.adminRemarks.trim().slice(0, 140)}`);
  }
  res.json({ complaint: await applyStaffUpdate(req, id, { status: parsed.data.status }) });
});

// ---- The user's ticket thread -----------------------------------------------------

complaintsRouter.get("/:id", async (req, res) => {
  const complaint = await prisma.complaint.findUnique({ where: { id: String(req.params.id) } });
  if (!complaint || complaint.userId !== req.user!.userId) throw new HttpError(404, "Complaint not found");
  const [messages, transaction] = await Promise.all([
    prisma.complaintMessage.findMany({
      where: { complaintId: complaint.id, isInternal: false },
      orderBy: { createdAt: "asc" },
      select: { id: true, authorName: true, fromStaff: true, message: true, createdAt: true },
    }),
    complaint.transactionRef ? prisma.transaction.findUnique({ where: { id: complaint.transactionRef }, select: txnSummarySelect }) : null,
  ]);
  res.json({ complaint, messages, transaction });
});

const userMessageSchema = z.object({ message: z.string().trim().min(1).max(2000) });

complaintsRouter.post("/:id/messages", async (req, res) => {
  const parsed = userMessageSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  const complaint = await prisma.complaint.findUnique({ where: { id: String(req.params.id) } });
  if (!complaint || complaint.userId !== req.user!.userId) throw new HttpError(404, "Complaint not found");
  if (complaint.status === "CLOSED") throw new HttpError(409, "This ticket is closed — please raise a new complaint");

  const message = await prisma.$transaction(async (tx) => {
    const m = await tx.complaintMessage.create({
      data: {
        complaintId: complaint.id,
        authorId: req.user!.userId,
        authorName: await authorName(req.user!.userId),
        fromStaff: false,
        message: parsed.data.message,
      },
      select: { id: true, authorName: true, fromStaff: true, message: true, createdAt: true },
    });
    // A reply on a resolved ticket means it isn't resolved: reopen it.
    if (complaint.status === "RESOLVED") {
      await tx.complaint.update({ where: { id: complaint.id }, data: { status: "IN_PROGRESS", resolvedAt: null } });
    }
    return m;
  });
  res.status(201).json({ message });
});
