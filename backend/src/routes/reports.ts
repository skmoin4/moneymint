import { Router, type Request } from "express";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { getDescendantUserIds } from "../utils/hierarchy";

// Management reports. Scope: the admin sees everyone; a master distributor / distributor
// sees their own downline (and themself where it makes sense).
export const reportsRouter = Router();

reportsRouter.use(authenticate, authorize("ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR"));

function range(q: Record<string, unknown>) {
  const from = typeof q.from === "string" && !isNaN(Date.parse(q.from)) ? new Date(q.from) : null;
  let to: Date | null = null;
  if (typeof q.to === "string" && !isNaN(Date.parse(q.to))) {
    to = new Date(q.to);
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.to)) to.setHours(23, 59, 59, 999);
  }
  return { from, to, createdAt: from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined };
}

/** Users the caller may report on (including themself). null = everyone. */
async function scope(req: Request): Promise<string[] | null> {
  if (req.user!.role === "ADMIN") return null;
  return [req.user!.userId, ...(await getDescendantUserIds(req.user!.userId))];
}

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

// ---- Account Summary --------------------------------------------------------------
// One wallet over a period: opening balance, every credit/debit grouped by reason, closing
// balance, and a check that opening + credits − debits = closing.
reportsRouter.get("/account-summary", async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const allowed = await scope(req);
  const userId = typeof q.userId === "string" && q.userId ? q.userId : req.user!.userId;
  if (allowed && !allowed.includes(userId)) throw new HttpError(403, "That user is outside your downline");
  const { from, to, createdAt } = range(q);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, phone: true, role: true, wallet: { select: { id: true, balance: true } } },
  });
  if (!user?.wallet) throw new HttpError(404, "User or wallet not found");
  const walletId = user.wallet.id;

  const [before, grouped, lastInRange] = await Promise.all([
    from
      ? prisma.ledgerEntry.findFirst({ where: { walletId, createdAt: { lt: from } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { balanceAfter: true } })
      : null,
    prisma.ledgerEntry.groupBy({
      by: ["type", "referenceType"],
      where: { walletId, ...(createdAt ? { createdAt } : {}) },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    prisma.ledgerEntry.findFirst({
      where: { walletId, ...(to ? { createdAt: { lte: to } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { balanceAfter: true },
    }),
  ]);

  const opening = from ? n(before?.balanceAfter) : 0;
  const credits = grouped.filter((g) => g.type === "CREDIT").map((g) => ({ reason: g.referenceType, count: g._count._all, amount: n(g._sum.amount) }));
  const debits = grouped.filter((g) => g.type === "DEBIT").map((g) => ({ reason: g.referenceType, count: g._count._all, amount: n(g._sum.amount) }));
  const totalCredit = r2(credits.reduce((s, c) => s + c.amount, 0));
  const totalDebit = r2(debits.reduce((s, c) => s + c.amount, 0));
  const closing = to ? n(lastInRange?.balanceAfter ?? opening) : n(user.wallet.balance);

  res.json({
    user: { id: user.id, name: user.name, phone: user.phone, role: user.role },
    opening,
    credits: credits.sort((a, b) => b.amount - a.amount),
    debits: debits.sort((a, b) => b.amount - a.amount),
    totalCredit,
    totalDebit,
    closing,
    // Should be 0; anything else means the ledger and the wallet disagree for this user.
    difference: r2(opening + totalCredit - totalDebit - closing),
  });
});

// ---- Activation Report ------------------------------------------------------------
// Users created in the period and whether they have started transacting.
reportsRouter.get("/activation", async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const allowed = await scope(req);
  const { createdAt } = range(q);
  const role = typeof q.role === "string" && ["MASTER_DISTRIBUTOR", "DISTRIBUTOR", "RETAILER"].includes(q.role) ? q.role : undefined;

  const users = await prisma.user.findMany({
    where: {
      role: role ? (role as "RETAILER") : { not: "ADMIN" },
      ...(allowed ? { id: { in: allowed.filter((id) => id !== req.user!.userId) } } : {}),
      ...(createdAt ? { createdAt } : {}),
    },
    select: {
      id: true,
      name: true,
      phone: true,
      role: true,
      status: true,
      kycStatus: true,
      createdAt: true,
      parent: { select: { name: true } },
      wallet: { select: { balance: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 2000,
  });
  const ids = users.map((u) => u.id);
  const [firstLast, success] = await Promise.all([
    prisma.transaction.groupBy({ by: ["userId"], where: { userId: { in: ids } }, _min: { createdAt: true }, _max: { createdAt: true }, _count: { _all: true } }),
    prisma.transaction.groupBy({ by: ["userId"], where: { userId: { in: ids }, status: "SUCCESS" }, _sum: { amount: true }, _count: { _all: true } }),
  ]);
  const fl = new Map(firstLast.map((t) => [t.userId, t]));
  const ok = new Map(success.map((t) => [t.userId, t]));

  const rows = users.map((u) => {
    const t = fl.get(u.id);
    const s = ok.get(u.id);
    return {
      id: u.id,
      name: u.name,
      phone: u.phone,
      role: u.role,
      parent: u.parent?.name ?? null,
      status: u.status,
      kycStatus: u.kycStatus,
      createdAt: u.createdAt,
      balance: n(u.wallet?.balance),
      firstTransactionAt: t?._min.createdAt ?? null,
      lastTransactionAt: t?._max.createdAt ?? null,
      transactions: t?._count._all ?? 0,
      successCount: s?._count._all ?? 0,
      successAmount: n(s?._sum.amount),
      activated: (s?._count._all ?? 0) > 0,
    };
  });
  res.json({
    rows,
    summary: {
      created: rows.length,
      activated: rows.filter((r) => r.activated).length,
      kycApproved: rows.filter((r) => r.kycStatus === "APPROVED").length,
      neverTransacted: rows.filter((r) => r.transactions === 0).length,
    },
  });
});

// ---- Distributor Primary Report ---------------------------------------------------
// Per master distributor / distributor: balance received from above (primary), balance
// passed down (secondary), and what their downline sold (tertiary).
reportsRouter.get("/distributor-primary", async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const allowed = await scope(req);
  const { createdAt } = range(q);

  const managers = await prisma.user.findMany({
    where: { role: { in: ["MASTER_DISTRIBUTOR", "DISTRIBUTOR"] }, ...(allowed ? { id: { in: allowed } } : {}) },
    select: { id: true, name: true, phone: true, role: true, parent: { select: { name: true } }, wallet: { select: { id: true, balance: true } } },
    orderBy: [{ role: "asc" }, { name: "asc" }],
  });

  const rows = [];
  for (const m of managers) {
    const walletId = m.wallet?.id;
    const downline = await getDescendantUserIds(m.id);
    const retailers = downline.length
      ? await prisma.user.findMany({ where: { id: { in: downline }, role: "RETAILER" }, select: { id: true } })
      : [];
    const dateFilter = createdAt ? { createdAt } : {};
    const [inbound, outbound, sales, activeRetailers, earned] = await Promise.all([
      walletId
        ? prisma.ledgerEntry.aggregate({
            where: { walletId, type: "CREDIT", referenceType: { in: ["FUND_TRANSFER", "BALANCE_REQUEST", "WALLET_TOPUP"] }, ...dateFilter },
            _sum: { amount: true },
          })
        : null,
      walletId
        ? prisma.ledgerEntry.aggregate({
            where: { walletId, type: "DEBIT", referenceType: { in: ["FUND_TRANSFER", "BALANCE_REQUEST"] }, ...dateFilter },
            _sum: { amount: true },
          })
        : null,
      downline.length
        ? prisma.transaction.aggregate({ where: { userId: { in: downline }, status: "SUCCESS", ...dateFilter }, _sum: { amount: true }, _count: { _all: true } })
        : null,
      retailers.length
        ? prisma.transaction.groupBy({ by: ["userId"], where: { userId: { in: retailers.map((r) => r.id) }, status: "SUCCESS", ...dateFilter } })
        : [],
      prisma.commissionPayout.aggregate({ where: { userId: m.id, reversed: false, ...dateFilter }, _sum: { net: true } }),
    ]);
    rows.push({
      id: m.id,
      name: m.name,
      phone: m.phone,
      role: m.role,
      parent: m.parent?.name ?? null,
      primary: n(inbound?._sum.amount),
      secondary: n(outbound?._sum.amount),
      downlineSales: n(sales?._sum.amount),
      downlineTransactions: sales?._count._all ?? 0,
      retailers: retailers.length,
      activeRetailers: activeRetailers.length,
      commissionEarned: n(earned._sum.net),
      balance: n(m.wallet?.balance),
    });
  }
  res.json({ rows });
});

// ---- User Cashback Report ---------------------------------------------------------
reportsRouter.get("/cashback", async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const allowed = await scope(req);
  const { createdAt } = range(q);
  const grouped = await prisma.ledgerEntry.groupBy({
    by: ["walletId", "referenceType"],
    where: {
      type: "CREDIT",
      referenceType: { in: ["CASHBACK", "REFERRAL_REWARD"] },
      ...(createdAt ? { createdAt } : {}),
      ...(allowed ? { wallet: { userId: { in: allowed } } } : {}),
    },
    _sum: { amount: true },
    _count: { _all: true },
  });
  const wallets = await prisma.wallet.findMany({
    where: { id: { in: [...new Set(grouped.map((g) => g.walletId))] } },
    select: { id: true, user: { select: { id: true, name: true, phone: true, role: true } } },
  });
  const userOf = new Map(wallets.map((w) => [w.id, w.user]));
  const byUser = new Map<string, { user: unknown; cashback: number; cashbackCount: number; referral: number; referralCount: number }>();
  for (const g of grouped) {
    const u = userOf.get(g.walletId);
    if (!u) continue;
    const row = byUser.get(u.id) ?? { user: u, cashback: 0, cashbackCount: 0, referral: 0, referralCount: 0 };
    if (g.referenceType === "CASHBACK") {
      row.cashback += n(g._sum.amount);
      row.cashbackCount += g._count._all;
    } else {
      row.referral += n(g._sum.amount);
      row.referralCount += g._count._all;
    }
    byUser.set(u.id, row);
  }
  const rows = [...byUser.values()].sort((a, b) => b.cashback + b.referral - (a.cashback + a.referral));
  res.json({
    rows,
    totals: { cashback: r2(rows.reduce((s, r) => s + r.cashback, 0)), referral: r2(rows.reduce((s, r) => s + r.referral, 0)) },
  });
});
