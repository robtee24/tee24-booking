/**
 * Upcoming membership renewals — payments that are due between today and the
 * end of the month but have no invoice yet.
 *
 * An invoice only exists once a renewal has been billed, so the "Scheduled"
 * invoice list on its own misses almost everything still to come this month.
 * This reads the renewal date straight off each active membership instead.
 *
 * Read-only: nothing here creates an invoice or charges a card.
 */
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { isMigrationFrozen } from "@/lib/migration-freeze";
import { memberIdsMatchingPhone, parseInvoiceSearch } from "@/services/billing.service";
import { previewNextInvoiceCents } from "@/services/recurring-billing.service";

export type UpcomingRenewal = {
  subscriptionId: string;
  memberId: string;
  memberName: string;
  planName: string;
  /** Renewal day as YYYY-MM-DD (a calendar day, not a moment in time). */
  date: string;
  amountCents: number;
  /** True when the console will raise the invoice and charge the card itself. */
  billedHere: boolean;
};

export type RenewalWindow = {
  /** Start of today (the location's calendar day), as UTC midnight. */
  from: Date;
  /** Start of the first day of next month, as UTC midnight (exclusive). */
  to: Date;
  /** Last day of this month, YYYY-MM-DD. */
  lastDay: string;
};

export type RenewalFilter = {
  q?: string | null;
  number?: string | null;
  txn?: string | null;
  last4?: string | null;
  memberId?: string | null;
  memberStatus?: string | null;
  scheduledFrom?: Date | null;
  scheduledTo?: Date | null;
  paidFrom?: Date | null;
  paidTo?: Date | null;
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Today through the end of the month, by the location's own calendar.
 *
 * Renewal dates are stored as calendar days (UTC midnight, or UTC noon for
 * imported memberships), so the window is expressed in UTC days too: a renewal
 * on the 10th is "today" all day on the 10th local time, never the 9th or 11th.
 */
export function restOfMonthWindow(now: Date, timeZone: string): RenewalWindow {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  }
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const y = get("year");
  const m = get("month") - 1;
  const d = get("day");
  const to = new Date(Date.UTC(y, m + 1, 1));
  return { from: new Date(Date.UTC(y, m, d)), to, lastDay: ymd(new Date(to.getTime() - 86_400_000)) };
}

/**
 * Which memberships count as an upcoming payment.
 *
 * Mirrors the billing engine: only ACTIVE memberships renew (frozen, comp and
 * cancelling ones do not), free ones are skipped, and family add-ons ride on
 * the account holder's invoice. While GymDesk still collects the dues
 * (`migrationFrozen`) every active membership counts, because imported
 * memberships are deliberately marked not to auto-renew here so the console
 * never double-charges them.
 */
export function buildRenewalWhere(
  input: { locationId: string; window: RenewalWindow; migrationFrozen: boolean; filter?: RenewalFilter },
  phoneMemberIds: string[] = [],
): Prisma.MembershipSubscriptionWhereInput | null {
  const f = input.filter ?? {};
  // These only make sense for a payment that has already been invoiced.
  if (f.number?.trim() || f.txn?.trim() || f.last4?.trim() || f.paidFrom || f.paidTo) return null;

  const from = f.scheduledFrom && f.scheduledFrom > input.window.from ? f.scheduledFrom : input.window.from;
  const to = f.scheduledTo && f.scheduledTo < input.window.to ? f.scheduledTo : input.window.to;
  if (from >= to) return null;

  const member: Prisma.MemberWhereInput[] = [{ status: f.memberStatus ? f.memberStatus : { notIn: ["CANCELLED", "MERGED"] } }];
  const search = parseInvoiceSearch(f.q);
  for (const word of search.words) {
    member.push({
      OR: [
        { firstName: { contains: word, mode: "insensitive" } },
        { lastName: { contains: word, mode: "insensitive" } },
        { fullName: { contains: word, mode: "insensitive" } },
        { email: { contains: word, mode: "insensitive" } },
      ],
    });
  }
  if (search.phoneDigits) member.push({ id: { in: phoneMemberIds } });
  // A bare number that is too short to be a phone number is an invoice number.
  else if (search.number != null || search.last4) return null;

  return {
    locationId: input.locationId,
    status: "ACTIVE",
    priceCents: { gt: 0 },
    nextInvoiceDate: { gte: from, lt: to },
    NOT: { familyOfSubscriptionId: { not: null }, billedToMemberId: { not: null } },
    ...(input.migrationFrozen ? {} : { autoRenew: true }),
    ...(f.memberId ? { memberId: f.memberId } : {}),
    member: { AND: member },
  };
}

export async function listUpcomingRenewals(input: {
  locationId: string;
  timeZone: string;
  taxRateBps: number;
  now?: Date;
  filter?: RenewalFilter;
}): Promise<{ window: RenewalWindow; rows: UpcomingRenewal[]; totalCents: number; migrationFrozen: boolean }> {
  const window = restOfMonthWindow(input.now ?? new Date(), input.timeZone);
  const migrationFrozen = isMigrationFrozen();
  const { phoneDigits } = parseInvoiceSearch(input.filter?.q);
  const where = buildRenewalWhere({ locationId: input.locationId, window, migrationFrozen, filter: input.filter }, phoneDigits ? await memberIdsMatchingPhone(phoneDigits) : []);
  if (!where) return { window, rows: [], totalCents: 0, migrationFrozen };

  const subs = await getPrisma().membershipSubscription.findMany({
    where,
    orderBy: [{ nextInvoiceDate: "asc" }, { id: "asc" }],
    take: 5000,
    select: {
      id: true,
      memberId: true,
      planId: true,
      priceCents: true,
      autoRenew: true,
      nextInvoiceDate: true,
      member: { select: { firstName: true, lastName: true } },
      plan: { select: { name: true } },
    },
  });

  const rows = await Promise.all(
    subs.map(async (s): Promise<UpcomingRenewal> => {
      // A membership the console bills gets tax, discounts and family add-ons
      // applied when its invoice is raised. One GymDesk bills is charged its
      // plain price there.
      const amountCents = s.autoRenew
        ? await previewNextInvoiceCents({ id: s.id, memberId: s.memberId, planId: s.planId, priceCents: s.priceCents, locationTaxRateBps: input.taxRateBps }).catch(() => s.priceCents)
        : s.priceCents;
      return {
        subscriptionId: s.id,
        memberId: s.memberId,
        memberName: `${s.member.firstName} ${s.member.lastName}`.trim(),
        planName: s.plan.name,
        date: ymd(s.nextInvoiceDate as Date),
        amountCents,
        billedHere: s.autoRenew,
      };
    }),
  );
  return { window, rows, totalCents: rows.reduce((sum, r) => sum + r.amountCents, 0), migrationFrozen };
}

/** How many renewals are still to come this month (same rules as the list, without pricing each one). */
export async function countUpcomingRenewals(input: { locationId: string; timeZone: string; now?: Date; filter?: RenewalFilter }): Promise<number> {
  const window = restOfMonthWindow(input.now ?? new Date(), input.timeZone);
  const { phoneDigits } = parseInvoiceSearch(input.filter?.q);
  const where = buildRenewalWhere({ locationId: input.locationId, window, migrationFrozen: isMigrationFrozen(), filter: input.filter }, phoneDigits ? await memberIdsMatchingPhone(phoneDigits) : []);
  return where ? getPrisma().membershipSubscription.count({ where }) : 0;
}

/** Renewals bucketed by day, in date order, with each day's total. */
export function groupRenewalsByDay(rows: UpcomingRenewal[]): Array<{ date: string; rows: UpcomingRenewal[]; totalCents: number }> {
  const days = new Map<string, { date: string; rows: UpcomingRenewal[]; totalCents: number }>();
  for (const r of rows) {
    const day = days.get(r.date) ?? { date: r.date, rows: [], totalCents: 0 };
    day.rows.push(r);
    day.totalCents += r.amountCents;
    days.set(r.date, day);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** "Wed, Dec 10" for a YYYY-MM-DD calendar day, with no time-zone drift. */
export function formatRenewalDay(date: string, opts: { weekday?: boolean } = {}): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", ...(opts.weekday === false ? {} : { weekday: "short" }) });
}
