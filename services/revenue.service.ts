// services/revenue.service.ts
// One definition of "revenue" for every admin screen. It is the one GymDesk uses
// for its year totals (Franchise → Revenue Report) and its Billing → Accounting
// page, so the two systems can be laid side by side:
//
//   revenue = payments taken, on the day they were taken
//           − refunds sent back, on the day they went back
//
// GymDesk's Franchise *dashboard* card differs slightly: it takes a refund off
// the month of the original payment and also counts refunds to account balance.
// The admin does not follow that card; over a year the two are a few hundred
// dollars apart.
//
// Left out on purpose:
//   • charges for $0 (an invoice settled from account balance or a 100% discount),
//   • refunds that are still pending or failed,
//   • refunds to the member's account balance (ACCOUNT_CREDIT): nothing left the business,
//   • card payments taken while a location's Square connection is the sandbox: test money.
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { safeTz } from "@/lib/billing-day";
import { monthWindow } from "@/lib/billing-month";
import { ymdInTz } from "@/lib/booking-time";

/** A charge that brought money in. A later refund is its own row and does not undo the charge. */
export const COLLECTED_CHARGE_STATUSES = ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED"] as const;
/** A refund that sent money back (Square: COMPLETED · imported history: SUCCEEDED · cash/other: MANUAL). */
export const SETTLED_REFUND_STATUSES = ["COMPLETED", "SUCCEEDED", "MANUAL"] as const;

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

/**
 * Put dated amounts into month buckets (`iso` = "YYYY-MM"). With a time zone the month is the
 * club's calendar month, as on Billing → Month; without one it is server time, like `lastNMonths`. Pure.
 */
export function bucketByMonth(months: RevenueMonth[], charges: { amountCents: number; createdAt: Date }[], refunds: { amountCents: number; createdAt: Date }[], timeZone?: string) {
  const key = (d: Date) => (timeZone ? ymdInTz(d, safeTz(timeZone)).slice(0, 7) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  const gross = new Map(months.map((m) => [m.iso, 0]));
  const back = new Map(months.map((m) => [m.iso, 0]));
  for (const c of charges) { const k = key(c.createdAt); if (gross.has(k)) gross.set(k, gross.get(k)! + c.amountCents); }
  for (const r of refunds) { const k = key(r.createdAt); if (back.has(k)) back.set(k, back.get(k)! + r.amountCents); }
  return months.map((m) => ({ iso: m.iso, month: m.label, grossCents: gross.get(m.iso)!, refundedCents: back.get(m.iso)!, netCents: gross.get(m.iso)! - back.get(m.iso)! }));
}

/** Revenue per month for one location, for the months given (see `lastNMonths`), each month on the club's own calendar. */
export async function getRevenueByMonth(opts: { locationId: string; months: RevenueMonth[] }) {
  if (opts.months.length === 0) return [];
  const prisma = getPrisma();
  const [sandbox, location] = await Promise.all([sandboxLocationIds(), prisma.location.findUnique({ where: { id: opts.locationId }, select: { timezone: true } })]);
  const timeZone = safeTz(location?.timezone);
  const between = { gte: monthWindow(opts.months[0].iso, timeZone).start, lt: monthWindow(opts.months[opts.months.length - 1].iso, timeZone).end };
  const [charges, refunds] = await Promise.all([
    prisma.charge.findMany({ where: { locationId: opts.locationId, createdAt: between, ...collectedChargeWhere(sandbox) }, select: { amountCents: true, createdAt: true } }),
    prisma.refund.findMany({ where: { createdAt: between, ...settledRefundWhere([opts.locationId], sandbox) }, select: { amountCents: true, createdAt: true } }),
  ]);
  return bucketByMonth(opts.months, charges, refunds, timeZone);
}

/**
 * One location's revenue for a calendar month at the club (this month when none is given):
 * the figure on Billing → Month ("All payments, less refunds"), the location dashboard and the
 * organization overview, so the locations always add up to the overview.
 */
export async function getClubMonthRevenue(opts: { locationId: string; month?: string | null; now?: Date }): Promise<RevenueTotals & { month: string }> {
  const location = await getPrisma().location.findUnique({ where: { id: opts.locationId }, select: { timezone: true } });
  const timeZone = safeTz(location?.timezone);
  const month = opts.month ?? ymdInTz(opts.now ?? new Date(), timeZone).slice(0, 7);
  const { start, end } = monthWindow(month, timeZone);
  const { total } = await getRevenue({ locationIds: [opts.locationId], start, end });
  return { ...total, month };
}
