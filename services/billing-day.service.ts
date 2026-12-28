/**
 * Billing → Today: everything that happened to the money and the memberships on
 * one calendar day, for one location or for several at once.
 *
 * Money is counted exactly as on every other admin screen (services/revenue.service.ts):
 * payments on the day they were taken, less refunds on the day they went back.
 *
 * Read-only: nothing here raises an invoice, charges a card or changes a membership.
 */
import { getPrisma } from "@/lib/db";
import { fromZonedTime } from "date-fns-tz";
import {
  categorizePayment, classifyCancellation, dayWindow, paymentParts, perMonthCents, safeTz, summarizeDay,
  type CancellationKind, type DayCategory, type DaySummary, type PaymentPart,
} from "@/lib/billing-day";
import { monthWindow } from "@/lib/billing-month";
import { CARD_HEALTH_LABEL, noChargeableCardReason } from "@/lib/card-health";
import { ymdInTz } from "@/lib/booking-time";
import { NO_TAKINGS_BY_TYPE, takingsByType, type TakingsByType } from "@/lib/takings-by-type";
import { membershipDisplayName } from "@/lib/membership-pricing";
import { SETTLED_REFUND_STATUSES, collectedChargeWhere, sandboxLocationIds } from "@/services/revenue.service";
import { PAID_STATUSES } from "@/services/billing.service";
import { listUpcomingRenewals } from "@/services/upcoming-renewals.service";

export type DayLocation = { id: string; slug: string; name: string; shortName: string; timezone: string; currency: string };

export type DayPayment = {
  id: string; locationId: string; at: Date; memberId: string | null; memberName: string; description: string; method: string;
  amountCents: number; taxCents: number; surchargeCents: number; category: DayCategory; invoiceId: string | null; invoiceNumber: number | null;
  /** What the payment paid for. One part, except a day pass bought with guests (day pass + additional guests). */
  parts: PaymentPart[];
};
export type DayRefund = {
  id: string; locationId: string; at: Date; memberId: string | null; memberName: string; description: string;
  amountCents: number; settled: boolean; status: string; invoiceId: string | null; invoiceNumber: number | null;
};
export type DayFailure = {
  id: string; locationId: string; at: Date; memberId: string | null; memberName: string; description: string; method: string;
  amountCents: number; reason: string; attempt: number | null;
  /** Where the invoice stands now. */
  outcome: "paid" | "written-off" | "unpaid";
  recovered: boolean; nextRetryAt: Date | null; invoiceId: string | null; invoiceNumber: number | null;
};
export type DayNewMembership = {
  id: string; locationId: string; at: Date; memberId: string; memberName: string; planName: string; status: string;
  monthlyCents: number; kind: "new" | "returning" | "family" | "comp";
  /** Paid that day on an invoice for this membership. */
  paidCents: number;
};
export type DayCancellation = {
  id: string; locationId: string; kind: CancellationKind; at: Date | null; memberId: string; memberName: string; planName: string;
  monthlyCents: number; reason: string | null; endsAt: Date | null; by: string | null;
};

export type BillingDay = {
  day: string;
  locations: DayLocation[];
  summary: DaySummary;
  payments: DayPayment[];
  refunds: DayRefund[];
  failures: DayFailure[];
  newMemberships: DayNewMembership[];
  cancellations: DayCancellation[];
  /** Renewals due by this day that have not been billed yet. Only worked out for today. */
  stillToBill: { count: number; cents: number } | null;
};

const memberSel = { select: { id: true, firstName: true, lastName: true } } as const;
const fullName = (m: { firstName: string; lastName: string } | null | undefined) => (m ? `${m.firstName} ${m.lastName}`.trim() : "—");
const shortName = (name: string) => name.replace(/^tee\s?24\s+/i, "") || name;
const UNPAID = ["SCHEDULED", "PAST_DUE", "FAILED"];
/** Invoices brought over from GymDesk keep this id prefix. */
const IMPORTED_INVOICE_PREFIX = "gdi_";

function methodLabel(c: { squarePaymentId: string | null; idempotencyKey: string | null; paymentMethod: { brand: string | null; last4: string | null } | null }): string {
  if (c.paymentMethod?.last4) return `${c.paymentMethod.brand ?? "Card"} •••• ${c.paymentMethod.last4}`;
  if (c.squarePaymentId) return "Card";
  if (c.idempotencyKey?.startsWith("manual_")) return "Cash / other";
  if (c.idempotencyKey?.startsWith("gymdesk-pay:")) return "Card (GymDesk)";
  return c.idempotencyKey?.startsWith("inv_") ? "Card" : "Manual";
}

/** The day for the given locations. Each location's day runs midnight to midnight on its own clock. */
export async function getBillingDay(input: { locationIds: string[]; day: string; isToday: boolean; now?: Date }): Promise<BillingDay> {
  const prisma = getPrisma();
  const now = input.now ?? new Date();
  const found = input.locationIds.length
    ? await prisma.location.findMany({
        where: { id: { in: input.locationIds } },
        orderBy: { createdAt: "asc" },
        select: { id: true, slug: true, name: true, timezone: true, currency: true, taxRateBps: true },
      })
    : [];
  const locations: DayLocation[] = found.map((l) => ({ id: l.id, slug: l.slug, name: l.name, shortName: shortName(l.name), timezone: l.timezone, currency: l.currency }));

  // Locations on the same clock share a window, so they are read together.
  const byZone = new Map<string, string[]>();
  for (const l of locations) byZone.set(l.timezone, [...(byZone.get(l.timezone) ?? []), l.id]);
  const sandbox = locations.length ? await sandboxLocationIds() : [];
  const [parts, renewalLists] = await Promise.all([
    Promise.all([...byZone.entries()].map(([tz, ids]) => loadZone(ids, dayWindow(input.day, tz), sandbox, tz))),
    input.isToday ? Promise.all(found.map((l) => listUpcomingRenewals({ locationId: l.id, timeZone: l.timezone, taxRateBps: l.taxRateBps, now }))) : Promise.resolve(null),
  ]);

  const payments = parts.flatMap((p) => p.payments).sort((a, b) => b.at.getTime() - a.at.getTime());
  const refunds = parts.flatMap((p) => p.refunds).sort((a, b) => b.at.getTime() - a.at.getTime());
  const failures = parts.flatMap((p) => p.failures).sort((a, b) => b.at.getTime() - a.at.getTime());
  const writeOffs = parts.flatMap((p) => p.writeOffs);
  const newMemberships = parts.flatMap((p) => p.newMemberships).sort((a, b) => b.at.getTime() - a.at.getTime());
  const order: Record<CancellationKind, number> = { ended: 0, scheduled: 1, requested: 2 };
  const cancellations = parts.flatMap((p) => p.cancellations).sort((a, b) => order[a.kind] - order[b.kind] || (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));

  let stillToBill: BillingDay["stillToBill"] = null;
  if (renewalLists) {
    const due = renewalLists.flatMap((r) => r.rows).filter((r) => r.billedHere && r.date <= input.day);
    stillToBill = { count: due.length, cents: due.reduce((s, r) => s + r.amountCents, 0) };
  }

  return {
    day: input.day,
    locations,
    summary: summarizeDay({ payments, refunds, failures, writeOffs, newMemberships, cancellations }),
    payments,
    refunds,
    failures,
    newMemberships,
    cancellations,
    stillToBill,
  };
}

const invoiceSel = {
  select: {
    id: true, number: true, description: true, adminNotes: true, status: true, totalCents: true, refundedCents: true, taxCents: true, surchargeCents: true, nextRetryAt: true,
    subscription: { select: { id: true, startDate: true, guestCount: true, plan: { select: { name: true, productType: true } } } },
    lineItems: { select: { description: true, totalCents: true } },
  },
} as const;
const chargeInclude = { member: memberSel, paymentMethod: { select: { brand: true, last4: true } }, invoice: invoiceSel } as const;

/** What is needed to tell what a payment was for. */
type ChargeToSort = {
  id: string;
  amountCents: number;
  createdAt: Date;
  invoice: {
    id: string; description: string | null; adminNotes: string | null;
    subscription: { startDate: Date; plan: { name: string; productType: string } } | null;
    lineItems: Array<{ description: string; totalCents: number }>;
  } | null;
};
type SortContext = { guestInvoices: Set<string | null>; saleCharges: Set<string | null>; timeZone: string };

/** Ids are looked up a few thousand at a time, so a long period never sends one oversized query. */
const ID_BATCH = 5000;
async function inBatches<T>(ids: string[], read: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_BATCH) out.push(...(await read(ids.slice(i, i + ID_BATCH))));
  return out;
}

/** Which of these payments were a guest fee for a reservation, and which were a shop sale. */
async function sortContext(charges: Array<{ id: string; invoiceId: string | null }>, timeZone: string): Promise<SortContext> {
  const prisma = getPrisma();
  const invoiceIds = [...new Set(charges.map((c) => c.invoiceId).filter((x): x is string => Boolean(x)))];
  const [guestBookings, sales] = await Promise.all([
    inBatches(invoiceIds, (ids) => prisma.booking.findMany({ where: { guestInvoiceId: { in: ids } }, select: { guestInvoiceId: true } })),
    inBatches(charges.map((c) => c.id), (ids) => prisma.sale.findMany({ where: { chargeId: { in: ids } }, select: { chargeId: true } })),
  ]);
  return { guestInvoices: new Set(guestBookings.map((b) => b.guestInvoiceId)), saleCharges: new Set(sales.map((s) => s.chargeId)), timeZone };
}

/**
 * Sorts one payment by what it was for: a membership payment made the day the membership
 * started is a new membership, any other is a renewal. One rule for every screen that breaks
 * payments down (Today, Month and the overview), so they cannot disagree.
 */
function whatItWasFor(c: ChargeToSort, ctx: SortContext): { description: string; productType: string | undefined; category: DayCategory; parts: PaymentPart[] } {
  const inv = c.invoice;
  const description = inv?.description ?? inv?.subscription?.plan.name ?? "Payment";
  const productType = inv?.subscription?.plan.productType;
  const isGuestBooking = inv ? ctx.guestInvoices.has(inv.id) : false;
  const started = inv?.subscription?.startDate;
  const startedThatDay = started != null && ymdInTz(started, ctx.timeZone) === ymdInTz(c.createdAt, ctx.timeZone);
  const category = categorizePayment({ description, productType, isGuestBooking, isSale: ctx.saleCharges.has(c.id), startedThatDay });
  return { description, productType, category, parts: paymentParts({ amountCents: c.amountCents, category, productType, description, adminNotes: inv?.adminNotes, isGuestBooking, lines: inv?.lineItems }) };
}

/** A refund counts once it has gone back, and never when it was a test payment at a sandbox location. */
const refundSettled = (r: { status: string; charge: { locationId: string | null; squarePaymentId: string | null } }, sandbox: string[]) =>
  !(sandbox.includes(r.charge.locationId as string) && r.charge.squarePaymentId != null) && (SETTLED_REFUND_STATUSES as readonly string[]).includes(r.status);

/**
 * Payments taken and refunds sent back between two instants, for locations that share a clock,
 * each payment sorted by what it was for (`whatItWasFor`). Used for one day and for a whole month.
 */
export async function loadMoney(locationIds: string[], window: { start: Date; end: Date }, sandbox: string[], timeZone: string) {
  const prisma = getPrisma();
  const between = { gte: window.start, lt: window.end };
  const inLocations = { in: locationIds };
  const [charges, refundRows] = await Promise.all([
    prisma.charge.findMany({ where: { locationId: inLocations, createdAt: between, ...collectedChargeWhere(sandbox) }, include: chargeInclude }),
    prisma.refund.findMany({
      where: { createdAt: between, charge: { locationId: inLocations } },
      include: { charge: { select: { locationId: true, squarePaymentId: true, member: memberSel } }, invoice: { select: { id: true, number: true, description: true } } },
    }),
  ]);

  const ctx = await sortContext(charges, timeZone);

  const payments: DayPayment[] = charges.map((c) => {
    const inv = c.invoice;
    const full = inv ? c.amountCents >= inv.totalCents : false;
    const { description, category, parts } = whatItWasFor(c, ctx);
    return {
      id: c.id,
      locationId: c.locationId as string,
      at: c.createdAt,
      memberId: c.member?.id ?? null,
      memberName: fullName(c.member),
      description,
      method: methodLabel(c),
      amountCents: c.amountCents,
      taxCents: inv && full ? inv.taxCents : 0,
      surchargeCents: inv && full ? inv.surchargeCents : 0,
      category,
      parts,
      invoiceId: inv?.id ?? null,
      invoiceNumber: inv?.number ?? null,
    };
  });

  const refunds: DayRefund[] = refundRows.map((r) => {
    const loc = r.charge.locationId as string;
    return {
      id: r.id,
      locationId: loc,
      at: r.createdAt,
      memberId: r.charge.member?.id ?? null,
      memberName: fullName(r.charge.member),
      description: [r.reason, r.invoice?.description].filter(Boolean).join(" · ") || "Refund",
      amountCents: r.amountCents,
      settled: refundSettled(r, sandbox),
      status: r.status,
      invoiceId: r.invoice?.id ?? null,
      invoiceNumber: r.invoice?.number ?? null,
    };
  });

  /** Paid in the window on invoices for each membership. */
  const paidBySubscription = new Map<string, number>();
  for (const c of charges) {
    const subId = c.invoice?.subscription?.id;
    if (subId) paidBySubscription.set(subId, (paidBySubscription.get(subId) ?? 0) + c.amountCents);
  }

  return { payments, refunds, paidBySubscription };
}

export type Taking = { locationId: string; at: Date; amountCents: number; category: DayCategory; parts: PaymentPart[] };
export type TakingRefund = { locationId: string; at: Date; amountCents: number; settled: boolean };

/**
 * The same payments and refunds as `loadMoney`, sorted the same way, without the names, cards
 * and invoice numbers a list of payments needs. For totals over a long period (the year so far
 * on the overview), where only what each payment was for and how much it came to matter.
 */
export async function loadTakings(locationIds: string[], window: { start: Date; end: Date }, sandbox: string[], timeZone: string): Promise<{ payments: Taking[]; refunds: TakingRefund[] }> {
  if (locationIds.length === 0) return { payments: [], refunds: [] };
  const prisma = getPrisma();
  const between = { gte: window.start, lt: window.end };
  const inLocations = { in: locationIds };
  const [charges, refundRows] = await Promise.all([
    prisma.charge.findMany({
      where: { locationId: inLocations, createdAt: between, ...collectedChargeWhere(sandbox) },
      select: {
        id: true, locationId: true, createdAt: true, amountCents: true, invoiceId: true,
        invoice: {
          select: {
            id: true, description: true, adminNotes: true,
            subscription: { select: { startDate: true, plan: { select: { name: true, productType: true } } } },
            lineItems: { select: { description: true, totalCents: true } },
          },
        },
      },
    }),
    prisma.refund.findMany({
      where: { createdAt: between, charge: { locationId: inLocations } },
      select: { createdAt: true, amountCents: true, status: true, charge: { select: { locationId: true, squarePaymentId: true } } },
    }),
  ]);
  const ctx = await sortContext(charges, timeZone);
  return {
    payments: charges.map((c) => {
      const { category, parts } = whatItWasFor(c, ctx);
      return { locationId: c.locationId as string, at: c.createdAt, amountCents: c.amountCents, category, parts };
    }),
    refunds: refundRows.map((r) => ({ locationId: r.charge.locationId as string, at: r.createdAt, amountCents: r.amountCents, settled: refundSettled(r, sandbox) })),
  };
}

/**
 * The overview's "What came in": payments by what they were for, this month so far beside the
 * year so far, across the given locations. Each location's month and year are its own calendar's,
 * so the month column is the locations' Billing → Month pages added up.
 */
export async function getTakingsByType(locations: Array<{ id: string; timezone: string }>, now: Date = new Date()): Promise<TakingsByType> {
  if (locations.length === 0) return NO_TAKINGS_BY_TYPE;
  const sandbox = await sandboxLocationIds();
  const zones = new Map<string, string[]>();
  for (const l of locations) {
    const tz = safeTz(l.timezone);
    zones.set(tz, [...(zones.get(tz) ?? []), l.id]);
  }
  const perZone = await Promise.all(
    [...zones].map(async ([tz, ids]) => {
      const month = ymdInTz(now, tz).slice(0, 7);
      const thisMonth = monthWindow(month, tz);
      const taken = await loadTakings(ids, { start: fromZonedTime(`${month.slice(0, 4)}-01-01T00:00:00`, tz), end: thisMonth.end }, sandbox, tz);
      const inMonth = (at: Date) => at >= thisMonth.start;
      return {
        payments: taken.payments.map((p) => ({ amountCents: p.amountCents, category: p.category, parts: p.parts, inMonth: inMonth(p.at) })),
        refunds: taken.refunds.map((r) => ({ amountCents: r.amountCents, settled: r.settled, inMonth: inMonth(r.at) })),
      };
    }),
  );
  return takingsByType({ payments: perZone.flatMap((z) => z.payments), refunds: perZone.flatMap((z) => z.refunds) });
}

async function loadZone(locationIds: string[], window: { start: Date; end: Date }, sandbox: string[], timeZone: string) {
  const prisma = getPrisma();
  const between = { gte: window.start, lt: window.end };
  const inLocations = { in: locationIds };
  const subInclude = { member: memberSel, plan: { select: { name: true, productType: true } } } as const;

  const [money, failedCharges, unbilled, writeOffLog, started, cancelLog] = await Promise.all([
    loadMoney(locationIds, window, sandbox, timeZone),
    prisma.charge.findMany({ where: { locationId: inLocations, createdAt: between, status: "FAILED", amountCents: { gt: 0 } }, include: chargeInclude }),
    // Renewals raised that day that could not even be tried: there is no card on file to charge.
    // Unpaid invoices carried over from GymDesk were already overdue there, so they are not that day's news.
    prisma.invoice.findMany({
      where: {
        locationId: inLocations, createdAt: between, dueDate: { lt: window.end }, totalCents: { gt: 0 }, status: { in: UNPAID },
        charges: { none: {} }, subscription: { status: { not: "PENDING" } }, NOT: { id: { startsWith: IMPORTED_INVOICE_PREFIX } },
      },
      include: { member: memberSel },
    }),
    prisma.auditLog.findMany({ where: { action: "billing.write-off", entityType: "Invoice", createdAt: between }, select: { entityId: true } }),
    prisma.membershipSubscription.findMany({
      where: { locationId: inLocations, startDate: between, status: { not: "PENDING" }, plan: { productType: "RECURRING" } },
      include: subInclude,
    }),
    prisma.auditLog.findMany({
      where: { action: "membership.cancel-schedule", entityType: "MembershipSubscription", createdAt: between },
      select: { entityId: true, metadata: true, createdAt: true },
    }),
  ]);

  // ── Follow-up reads, all at once ──
  const { payments, refunds, paidBySubscription } = money;
  const writeOffIds = [...new Set(writeOffLog.map((w) => w.entityId))];
  const startedMemberIds = [...new Set(started.map((s) => s.memberId))];
  // A member asking from the clubhouse is logged under the same action as a team member
  // scheduling the end; only the second sets an end date.
  const scheduledIds = new Set(cancelLog.filter((a) => !(a.metadata as { request?: unknown } | null)?.request).map((a) => a.entityId));
  const [writtenOff, earlier, cancelSubs] = await Promise.all([
    writeOffIds.length
      ? prisma.invoice.findMany({ where: { id: { in: writeOffIds }, locationId: inLocations }, select: { locationId: true, totalCents: true, refundedCents: true } })
      : Promise.resolve([]),
    startedMemberIds.length
      ? prisma.membershipSubscription.findMany({
          where: { memberId: { in: startedMemberIds }, startDate: { lt: window.start }, status: { not: "PENDING" }, plan: { productType: "RECURRING" } },
          select: { memberId: true },
        })
      : Promise.resolve([]),
    prisma.membershipSubscription.findMany({
      where: {
        locationId: inLocations,
        plan: { productType: "RECURRING" },
        OR: [{ cancelledAt: between }, { cancelRequestedAt: between }, ...(scheduledIds.size ? [{ id: { in: [...scheduledIds] } }] : [])],
      },
      include: subInclude,
    }),
  ]);

  // A renewal that could not be tried says why: the card expired, or was never stored with
  // Square, or there is none. ("No card on file" for someone with a card listed sends staff looking.)
  const untriedMemberIds = [...new Set(unbilled.map((i) => i.member.id))];
  const untriedCards = untriedMemberIds.length
    ? await prisma.paymentMethod.findMany({
        where: { memberId: { in: untriedMemberIds } },
        select: { memberId: true, status: true, squareCardId: true, expMonth: true, expYear: true, brand: true, last4: true, isDefault: true },
      })
    : [];
  const whyUntried = (memberId: string, recorded: string | null) =>
    recorded && recorded !== CARD_HEALTH_LABEL.NONE ? recorded : noChargeableCardReason(untriedCards.filter((c) => c.memberId === memberId));

  // ── Payments that did not go through ──
  const outcomeOf = (status: string | undefined): DayFailure["outcome"] =>
    status && (PAID_STATUSES as readonly string[]).includes(status) ? "paid" : status === "CANCELLED" ? "written-off" : "unpaid";
  const failures: DayFailure[] = [
    ...failedCharges.map((c): DayFailure => {
      const outcome = outcomeOf(c.invoice?.status);
      return {
        id: c.id,
        locationId: c.locationId as string,
        at: c.createdAt,
        memberId: c.member?.id ?? null,
        memberName: fullName(c.member),
        description: c.invoice?.description ?? c.invoice?.subscription?.plan.name ?? "Payment",
        method: methodLabel(c),
        amountCents: c.amountCents,
        reason: c.failureReason ?? "Declined",
        attempt: c.attempt,
        outcome,
        recovered: outcome === "paid",
        nextRetryAt: outcome === "unpaid" ? c.invoice?.nextRetryAt ?? null : null,
        invoiceId: c.invoice?.id ?? null,
        invoiceNumber: c.invoice?.number ?? null,
      };
    }),
    ...unbilled.map((i): DayFailure => ({
      id: `inv_${i.id}`,
      locationId: i.locationId,
      at: i.createdAt,
      memberId: i.member.id,
      memberName: fullName(i.member),
      description: i.description ?? "Renewal",
      method: "—",
      amountCents: i.totalCents - i.refundedCents,
      reason: whyUntried(i.member.id, i.lastFailureReason),
      attempt: null,
      outcome: "unpaid",
      recovered: false,
      nextRetryAt: i.nextRetryAt,
      invoiceId: i.id,
      invoiceNumber: i.number,
    })),
  ];

  const writeOffs = writtenOff.map((i) => ({ locationId: i.locationId, amountCents: i.totalCents - i.refundedCents }));

  // ── New memberships ──
  const hadMembershipBefore = new Set(earlier.map((e) => e.memberId));
  const newMemberships: DayNewMembership[] = started.map((s) => ({
    id: s.id,
    locationId: s.locationId,
    at: s.startDate,
    memberId: s.memberId,
    memberName: fullName(s.member),
    planName: membershipDisplayName(s.plan.name, s.guestCount, s.plan.productType),
    status: s.status,
    monthlyCents: perMonthCents(s.priceCents, s.billingCadence),
    kind: s.status === "COMP" ? "comp" : s.familyOfSubscriptionId ? "family" : hadMembershipBefore.has(s.memberId) ? "returning" : "new",
    paidCents: paidBySubscription.get(s.id) ?? 0,
  }));

  // ── Cancellations ──
  const adminIds = [...new Set(cancelSubs.map((s) => s.cancelledById).filter((x): x is string => Boolean(x)))];
  const admins = adminIds.length ? await prisma.admin.findMany({ where: { id: { in: adminIds } }, select: { id: true, name: true } }) : [];
  const adminName = new Map(admins.map((a) => [a.id, a.name]));
  const scheduledAt = new Map(cancelLog.map((a) => [a.entityId, a.createdAt]));

  const cancellations: DayCancellation[] = [];
  for (const s of cancelSubs) {
    const kind = classifyCancellation({ status: s.status, cancelledAt: s.cancelledAt, cancelRequestedAt: s.cancelRequestedAt, scheduledThatDay: scheduledIds.has(s.id) }, window);
    if (!kind) continue;
    cancellations.push({
      id: s.id,
      locationId: s.locationId,
      kind,
      at: kind === "ended" ? s.cancelledAt : kind === "requested" ? s.cancelRequestedAt : scheduledAt.get(s.id) ?? s.cancelRequestedAt,
      memberId: s.memberId,
      memberName: fullName(s.member),
      planName: membershipDisplayName(s.plan.name, s.guestCount, s.plan.productType),
      monthlyCents: perMonthCents(s.priceCents, s.billingCadence),
      reason: (kind === "requested" ? s.cancelRequestReason ?? s.cancelOfferReason : s.cancellationReason ?? s.cancelRequestReason) || null,
      endsAt: kind === "scheduled" ? s.cancelScheduledFor ?? s.endDate : null,
      by: (s.cancelledById && adminName.get(s.cancelledById)) || null,
    });
  }

  return { payments, refunds, failures, writeOffs, newMemberships, cancellations };
}
