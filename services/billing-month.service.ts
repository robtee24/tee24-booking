/**
 * Billing → Month: for one location, what was expected against what was collected,
 * day by day and for the month, and what the month's payments were for.
 *
 * Expected is membership dues: renewals, each on the day it was due (already
 * invoiced, paid or not, plus, for the current month, renewals that have no
 * invoice yet), and new members' first payments on the day they joined, once
 * paid. Collected is the money taken on those invoices, less refunds.
 * "Taken" is every payment that day less refunds, counted exactly as on the Today
 * page and every other admin screen (services/revenue.service.ts).
 *
 * Read-only: nothing here raises an invoice, charges a card or changes a membership.
 */
import { getPrisma } from "@/lib/db";
import { categorizePayment, summarizeDay, type DayCategoryLine, type DayTotals } from "@/lib/billing-day";
import { monthWindow, resolveMonth, summarizeMonth, type MonthSummary, type RenewalInvoice, type ResolvedMonth } from "@/lib/billing-month";
import { ymdInTz } from "@/lib/booking-time";
import { loadMoney, type DayLocation } from "@/services/billing-day.service";
import { SETTLED_REFUND_STATUSES, collectedChargeWhere, sandboxLocationIds } from "@/services/revenue.service";
import { listUpcomingRenewals } from "@/services/upcoming-renewals.service";

export type BillingMonth = {
  when: ResolvedMonth;
  location: DayLocation;
  summary: MonthSummary;
  /** Everything paid in the month, by what it was for (the same categories as the Today page). */
  categories: DayCategoryLine[];
  money: DayTotals;
  /** Payments split across two categories (a day pass bought with guests). */
  splitPayments: number;
  /** Renewals in the month that were billed in GymDesk and brought over. */
  fromGymDesk: number;
};

const shortName = (name: string) => name.replace(/^tee\s?24\s+/i, "") || name;
const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/** One location's month. `month` is YYYY-MM; anything else, or a month still to come, shows the current month. */
export async function getBillingMonth(input: { locationId: string; month?: string | null; now?: Date }): Promise<BillingMonth | null> {
  const prisma = getPrisma();
  const now = input.now ?? new Date();
  const found = await prisma.location.findUnique({
    where: { id: input.locationId },
    select: { id: true, slug: true, name: true, timezone: true, currency: true, taxRateBps: true },
  });
  if (!found) return null;
  const location: DayLocation = { id: found.id, slug: found.slug, name: found.name, shortName: shortName(found.name), timezone: found.timezone, currency: found.currency };
  const when = resolveMonth(input.month, now, found.timezone);
  const sandbox = await sandboxLocationIds();

  // Due dates are stored as calendar days (UTC midnight, or UTC noon for invoices brought over
  // from GymDesk), so the month's invoices are picked by their UTC day, not by the club's clock.
  const dueFrom = new Date(`${when.days[0]}T00:00:00Z`);
  const dueTo = new Date(dueFrom);
  dueTo.setUTCMonth(dueTo.getUTCMonth() + 1);

  const [money, invoices, upcoming] = await Promise.all([
    loadMoney([found.id], monthWindow(when.month, found.timezone), sandbox, found.timezone),
    prisma.invoice.findMany({
      where: { locationId: found.id, dueDate: { gte: dueFrom, lt: dueTo }, totalCents: { gt: 0 } },
      select: {
        id: true, status: true, dueDate: true, description: true, adminNotes: true, totalCents: true, refundedCents: true,
        subscription: { select: { startDate: true, plan: { select: { name: true, productType: true } } } },
        charges: {
          where: collectedChargeWhere(sandbox),
          select: { amountCents: true, refunds: { where: { status: { in: [...SETTLED_REFUND_STATUSES] } }, select: { amountCents: true } } },
        },
      },
    }),
    when.isCurrent ? listUpcomingRenewals({ locationId: found.id, timeZone: found.timezone, taxRateBps: found.taxRateBps, now }) : Promise.resolve(null),
  ]);

  const renewals: RenewalInvoice[] = [];
  let fromGymDesk = 0;
  for (const inv of invoices) {
    const dueDay = utcDay(inv.dueDate);
    const started = inv.subscription?.startDate;
    const kind = categorizePayment({
      description: inv.description ?? inv.subscription?.plan.name,
      productType: inv.subscription?.plan.productType,
      // A membership's first invoice is a new member's first payment, not a renewal.
      startedThatDay: started != null && (utcDay(started) === dueDay || ymdInTz(started, found.timezone) === dueDay),
    });
    if (kind !== "Renewals" && kind !== "New memberships") continue;
    if (inv.id.startsWith("gdi_") || inv.adminNotes?.startsWith("GymDesk invoice")) fromGymDesk += 1;
    const refundRows = inv.charges.reduce((s, c) => s + c.refunds.reduce((x, r) => x + r.amountCents, 0), 0);
    renewals.push({
      dueDay,
      first: kind === "New memberships",
      status: inv.status,
      totalCents: inv.totalCents,
      paidCents: inv.charges.reduce((s, c) => s + c.amountCents, 0),
      refundedCents: Math.max(inv.refundedCents, refundRows),
    });
  }

  const summary = summarizeMonth({
    days: when.days,
    today: when.today,
    invoices: renewals,
    toBill: (upcoming?.rows ?? []).map((r) => ({ day: r.date, cents: r.amountCents })),
    money: [
      ...money.payments.map((p) => ({ day: ymdInTz(p.at, found.timezone), cents: p.amountCents })),
      ...money.refunds.filter((r) => r.settled).map((r) => ({ day: ymdInTz(r.at, found.timezone), cents: -r.amountCents })),
    ],
  });
  const totals = summarizeDay({ payments: money.payments, refunds: money.refunds, failures: [], writeOffs: [], newMemberships: [], cancellations: [] });

  return { when, location, summary, categories: totals.categories, money: totals.total, splitPayments: money.payments.filter((p) => p.parts.length > 1).length, fromGymDesk };
}
