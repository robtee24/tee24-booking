// services/revenue.service.ts
// Revenue for every admin screen. GymDesk reports it two ways and the admin
// mirrors both, screen for screen, so the two systems can be laid side by side.
//
//   Dashboards (Organization overview, Franchise overview, location dashboard)
//   = GymDesk's Franchise dashboard and "Collected":
//       payments taken in the period − every refund of those payments,
//       whenever the refund happened and wherever it went (card, cash or account balance).
//       → getDashboardRevenue / getDashboardRevenueByMonth
//
//   Accounting (ledger, revenue by month)
//   = GymDesk's Billing → Accounting and Franchise → Revenue Report:
//       payments taken in the period − refunds sent back in the period,
//       each on its own day; refunds to account balance are not money out.
//       → getRevenue / getRevenueByMonth
//
// Left out of both on purpose:
//   • charges for $0 (an invoice settled from account balance or a 100% discount),
//   • refunds that are still pending or failed,
//   • card payments taken while a location's Square connection is the sandbox: test money.
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";

/** A charge that brought money in. A later refund is its own row and does not undo the charge. */
export const COLLECTED_CHARGE_STATUSES = ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED"] as const;
/** A refund that sent money back (Square: COMPLETED · imported history: SUCCEEDED · cash/other: MANUAL). */
export const SETTLED_REFUND_STATUSES = ["COMPLETED", "SUCCEEDED", "MANUAL"] as const;

/** A refund that reverses a payment on the dashboards: money sent back, or put on the member's account balance. */
export const REVERSING_REFUND_STATUSES = [...SETTLED_REFUND_STATUSES, "ACCOUNT_CREDIT"] as const;

export type RevenueTotals = { grossCents: number; refundedCents: number; netCents: number; payments: number; refunds: number };
export const NO_REVENUE: RevenueTotals = { grossCents: 0, refundedCents: 0, netCents: 0, payments: 0, refunds: 0 };

/** Locations whose Square connection is the sandbox. Card payments taken there are tests. */
export async function sandboxLocationIds(): Promise<string[]> {
  const rows = await getPrisma().location.findMany({ where: { squareEnv: "sandbox" }, select: { id: true } });
  return rows.map((r) => r.id);
}

const notSandboxCard = (sandboxIds: string[]): Prisma.ChargeWhereInput =>
  sandboxIds.length ? { NOT: { AND: [{ locationId: { in: sandboxIds } }, { squarePaymentId: { not: null } }] } } : {};

/** Charges that count as money in. Combine with a location and date filter. */
export function collectedChargeWhere(sandboxIds: string[] = []): Prisma.ChargeWhereInput {
  return { status: { in: [...COLLECTED_CHARGE_STATUSES] }, amountCents: { gt: 0 }, ...notSandboxCard(sandboxIds) };
}

/** Refunds that count as money out, for the given locations. Combine with a date filter. */
export function settledRefundWhere(locationIds: string[], sandboxIds: string[] = []): Prisma.RefundWhereInput {
  return { status: { in: [...SETTLED_REFUND_STATUSES] }, charge: { locationId: { in: locationIds }, ...notSandboxCard(sandboxIds) } };
}

type ChargeRow = { locationId: string | null; amountCents: number };
type RefundRow = { amountCents: number; charge: { locationId: string | null } };

/** Roll charges and refunds up per location. Pure, so it can be tested without a database. */
export function sumRevenue(charges: ChargeRow[], refunds: RefundRow[]): { total: RevenueTotals; byLocation: Map<string, RevenueTotals> } {
  const byLocation = new Map<string, RevenueTotals>();
  const total: RevenueTotals = { ...NO_REVENUE };
  const slot = (id: string | null) => {
    const key = id ?? "";
    let t = byLocation.get(key);
    if (!t) byLocation.set(key, (t = { ...NO_REVENUE }));
    return t;
  };
  for (const c of charges) for (const t of [total, slot(c.locationId)]) { t.grossCents += c.amountCents; t.netCents += c.amountCents; t.payments += 1; }
  for (const r of refunds) for (const t of [total, slot(r.charge.locationId)]) { t.refundedCents += r.amountCents; t.netCents -= r.amountCents; t.refunds += 1; }
  return { total, byLocation };
}

/** Revenue for a set of locations between two instants (`start` inclusive, `end` exclusive). */
export async function getRevenue(opts: { locationIds: string[]; start: Date; end: Date }): Promise<{ total: RevenueTotals; byLocation: Map<string, RevenueTotals> }> {
  if (opts.locationIds.length === 0) return { total: { ...NO_REVENUE }, byLocation: new Map() };
  const prisma = getPrisma();
  const sandbox = await sandboxLocationIds();
  const between = { gte: opts.start, lt: opts.end };
  const [charges, refunds] = await Promise.all([
    prisma.charge.findMany({ where: { locationId: { in: opts.locationIds }, createdAt: between, ...collectedChargeWhere(sandbox) }, select: { locationId: true, amountCents: true } }),
    prisma.refund.findMany({ where: { createdAt: between, ...settledRefundWhere(opts.locationIds, sandbox) }, select: { amountCents: true, charge: { select: { locationId: true } } } }),
  ]);
  return sumRevenue(charges, refunds);
}

export type RevenueMonth = { iso: string; label: string; start: Date; end: Date };

/** Put dated amounts into month buckets (`iso` = "YYYY-MM" of the month's start, in server time like `lastNMonths`). Pure. */
export function bucketByMonth(months: RevenueMonth[], charges: { amountCents: number; createdAt: Date }[], refunds: { amountCents: number; createdAt: Date }[]) {
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const gross = new Map(months.map((m) => [m.iso, 0]));
  const back = new Map(months.map((m) => [m.iso, 0]));
  for (const c of charges) { const k = key(c.createdAt); if (gross.has(k)) gross.set(k, gross.get(k)! + c.amountCents); }
  for (const r of refunds) { const k = key(r.createdAt); if (back.has(k)) back.set(k, back.get(k)! + r.amountCents); }
  return months.map((m) => ({ iso: m.iso, month: m.label, grossCents: gross.get(m.iso)!, refundedCents: back.get(m.iso)!, netCents: gross.get(m.iso)! - back.get(m.iso)! }));
}

/** Revenue per month for one location, for the months given (see `lastNMonths`). */
export async function getRevenueByMonth(opts: { locationId: string; months: RevenueMonth[] }) {
  if (opts.months.length === 0) return [];
  const prisma = getPrisma();
  const sandbox = await sandboxLocationIds();
  const between = { gte: opts.months[0].start, lt: opts.months[opts.months.length - 1].end };
  const [charges, refunds] = await Promise.all([
    prisma.charge.findMany({ where: { locationId: opts.locationId, createdAt: between, ...collectedChargeWhere(sandbox) }, select: { amountCents: true, createdAt: true } }),
    prisma.refund.findMany({ where: { createdAt: between, ...settledRefundWhere([opts.locationId], sandbox) }, select: { amountCents: true, createdAt: true } }),
  ]);
  return bucketByMonth(opts.months, charges, refunds);
}

/* ── Dashboards: a refund comes off the payment it reverses ─────────────── */

type PaymentRow = { locationId: string | null; amountCents: number; createdAt: Date; refunds: { amountCents: number }[] };

/** Give each refund the date and location of its payment, so the roll-ups above can be reused. Pure. */
export function refundsOnPaymentDate(payments: PaymentRow[]) {
  return payments.flatMap((p) => p.refunds.map((r) => ({ amountCents: r.amountCents, createdAt: p.createdAt, charge: { locationId: p.locationId } })));
}

async function paymentsWithRefunds(locationIds: string[], start: Date, end: Date): Promise<PaymentRow[]> {
  const sandbox = await sandboxLocationIds();
  return getPrisma().charge.findMany({
    where: { locationId: { in: locationIds }, createdAt: { gte: start, lt: end }, ...collectedChargeWhere(sandbox) },
    select: { locationId: true, amountCents: true, createdAt: true, refunds: { where: { status: { in: [...REVERSING_REFUND_STATUSES] } }, select: { amountCents: true } } },
  });
}

/** Dashboard revenue for a set of locations between two instants (`start` inclusive, `end` exclusive). */
export async function getDashboardRevenue(opts: { locationIds: string[]; start: Date; end: Date }): Promise<{ total: RevenueTotals; byLocation: Map<string, RevenueTotals> }> {
  if (opts.locationIds.length === 0) return { total: { ...NO_REVENUE }, byLocation: new Map() };
  const payments = await paymentsWithRefunds(opts.locationIds, opts.start, opts.end);
  return sumRevenue(payments, refundsOnPaymentDate(payments));
}

/** Dashboard revenue per month for one location, for the months given (see `lastNMonths`). */
export async function getDashboardRevenueByMonth(opts: { locationId: string; months: RevenueMonth[] }) {
  if (opts.months.length === 0) return [];
  const payments = await paymentsWithRefunds([opts.locationId], opts.months[0].start, opts.months[opts.months.length - 1].end);
  return bucketByMonth(opts.months, payments, refundsOnPaymentDate(payments));
}
