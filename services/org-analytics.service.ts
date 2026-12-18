/**
 * Organization overview: the numbers behind every chart on /admin, across the
 * locations the signed-in admin can see. Reads only.
 *
 * Money follows services/revenue.service.ts (payments taken, less refunds sent
 * back, each on the day it happened), so a month here adds up to the same
 * total as the billing screens.
 *
 * Money is put in the calendar month at the club, as on each location's Billing →
 * Month page. Membership and visit history is by calendar month in UTC.
 */
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { ACTIVE_MEMBER_WHERE } from "@/lib/comp-members";
import type { GuestSource } from "@/lib/billing-day";
import { monthIndex, ymFromIndex, ymOf, type MonthValue } from "@/lib/forecast";
import { TENURE_BUCKETS, firstMonthIndex, memberMonths, memberStints, membershipLength, retentionCurve, type MemberMonth } from "@/lib/member-analytics";
import { COLLECTED_CHARGE_STATUSES, SETTLED_REFUND_STATUSES, sandboxLocationIds } from "@/services/revenue.service";

const DAY_MS = 86_400_000;

export type OrgLocation = {
  id: string; name: string; shortName: string; slug: string; timezone: string; disabled: boolean; city: string | null; state: string | null;
  /** The month the doors opened, "YYYY-MM". Null when it has not been recorded. */
  openedYm: string | null;
};

const inList = (ids: string[]) => Prisma.join(ids);

/** The locations behind the ids, oldest first (the first one is HQ). */
export async function getOrgLocations(locationIds: string[]): Promise<OrgLocation[]> {
  if (locationIds.length === 0) return [];
  return findLocations({ id: { in: locationIds } });
}

/**
 * Every location of the business, whoever is looking. Only for working out the time-of-year pattern a
 * new location follows (twelve relative factors); none of their figures may be shown from this.
 */
export async function getAllOrgLocations(): Promise<OrgLocation[]> {
  return findLocations({});
}

async function findLocations(where: Prisma.LocationWhereInput): Promise<OrgLocation[]> {
  const rows = await getPrisma().location.findMany({
    where,
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, slug: true, timezone: true, disabled: true, city: true, state: true, openedOn: true },
  });
  return rows.map(({ openedOn, ...l }) => ({ ...l, shortName: l.name.replace(/^tee\s?24\s+/i, "") || l.name, openedYm: openedOn ? openedOn.toISOString().slice(0, 7) : null }));
}

/* ───────────────────────────── Revenue ─────────────────────────────────── */

export type RevenueMonthRow = { ym: string; locationId: string; grossCents: number; refundedCents: number; payments: number };

/**
 * Payments taken and refunds sent back, per month and location, for all recorded history.
 * A month is the calendar month at the club, as on each location's Billing → Month page, so a
 * payment late on the last evening of a month is not counted in the next one here and this one there.
 */
export async function getRevenueByMonth(locationIds: string[]): Promise<RevenueMonthRow[]> {
  if (locationIds.length === 0) return [];
  const prisma = getPrisma();
  const sandbox = await sandboxLocationIds();
  const notSandbox = sandbox.length ? Prisma.sql`and not (c."locationId" in (${inList(sandbox)}) and c."squarePaymentId" is not null)` : Prisma.empty;
  const [charges, refunds] = await Promise.all([
    prisma.$queryRaw<Array<{ ym: string; loc: string; cents: number; n: number }>>`
      select to_char(c."createdAt" at time zone 'UTC' at time zone l.timezone, 'YYYY-MM') as ym, c."locationId" as loc,
             sum(c."amountCents")::float8 as cents, count(*)::int as n
      from "Charge" c join "Location" l on l.id = c."locationId"
      where c."locationId" in (${inList(locationIds)}) and c.status::text in (${inList([...COLLECTED_CHARGE_STATUSES])}) and c."amountCents" > 0 ${notSandbox}
      group by 1, 2`,
    prisma.$queryRaw<Array<{ ym: string; loc: string; cents: number }>>`
      select to_char(r."createdAt" at time zone 'UTC' at time zone l.timezone, 'YYYY-MM') as ym, c."locationId" as loc, sum(r."amountCents")::float8 as cents
      from "Refund" r join "Charge" c on c.id = r."chargeId" join "Location" l on l.id = c."locationId"
      where c."locationId" in (${inList(locationIds)}) and r.status::text in (${inList([...SETTLED_REFUND_STATUSES])}) ${notSandbox}
      group by 1, 2`,
  ]);
  const rows = new Map<string, RevenueMonthRow>();
  const slot = (ym: string, loc: string) => {
    const key = `${ym}|${loc}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { ym, locationId: loc, grossCents: 0, refundedCents: 0, payments: 0 }));
    return r;
  };
  for (const c of charges) {
    const r = slot(c.ym, c.loc);
    r.grossCents += Number(c.cents);
    r.payments += c.n;
  }
  for (const f of refunds) slot(f.ym, f.loc).refundedCents += Number(f.cents);
  return [...rows.values()].sort((a, b) => a.ym.localeCompare(b.ym));
}

export const REVENUE_CATEGORIES = ["Membership dues", "Day passes", "Additional guests", "Lessons", "League", "Shop", "Other"] as const;
export type RevenueCategory = (typeof REVENUE_CATEGORIES)[number];

export type RevenueCategoryRow = {
  ym: string;
  locationId: string;
  category: RevenueCategory;
  /** "Additional guests" only: where the guest was added. */
  guestSource: GuestSource | null;
  /** Payments taken that month. */
  cents: number;
  /** Refunds sent back that month on payments of this kind. */
  refundedCents: number;
};

/**
 * Payments taken per month, location and what they were for, with the refunds sent back on them.
 * Membership payments made in the admin are recognised by their plan; payments brought over from GymDesk
 * only carry the name of what was sold, so those are sorted by that name.
 *
 * "Additional guests" is money paid for guests on one visit, split by where the guest was added (the
 * same rules as `guestSource` and `paymentParts` in lib/billing-day). A day pass bought with guests is
 * split in two: the guests' share of the invoice lines goes to "Additional guests", the rest stays in
 * "Day passes". A guest who is part of a monthly membership ("Tin Cup + Guest") stays in "Membership dues".
 */
export async function getRevenueByCategory(locationIds: string[]): Promise<RevenueCategoryRow[]> {
  if (locationIds.length === 0) return [];
  const sandbox = await sandboxLocationIds();
  const notSandbox = sandbox.length ? Prisma.sql`and not (c."locationId" in (${inList(sandbox)}) and c."squarePaymentId" is not null)` : Prisma.empty;
  const rows = await getPrisma().$queryRaw<Array<{ ym: string; loc: string; category: RevenueCategory; source: GuestSource | null; cents: number; refunded: number }>>`
    with paid as (
      select c.id, c."locationId" as loc, c."createdAt" as at, l.timezone as tz, c."amountCents" as cents,
        case
          when p."productType" = 'DAY_PASS' or d.t ~* '(day pass|range pass|gilmore(?! plus)|first time visit)' then 'Day passes'
          when (d.t ~* 'guest' and d.t !~* '(membership|tin cup|mcavoy|noonan|gilmore plus|party)' and coalesce(i.description, '') !~* '(^upgrade to |rest of current period)') or g.booked then 'Additional guests'
          when d.t ~* 'lesson' then 'Lessons'
          when d.t ~* 'league' then 'League'
          when exists (select 1 from "Sale" sl where sl."chargeId" = c.id) then 'Shop'
          when p."productType" = 'RECURRING' or d.t ~* '(membership|tin cup|mcavoy|noonan|gilmore plus|dues|waiting list|deposit|cancellation)' then 'Membership dues'
          else 'Other'
        end as category,
        case
          when i."adminNotes" ~* '^added at the bay kiosk' then 'Added at the kiosk'
          when coalesce(i.description, '') ~* 'unauthori[sz]ed' then 'Unauthorized guest charges'
          when g.booked or i."adminNotes" ~* '^member app reservation' or coalesce(i.description, '') ~* '^playing guest fee' then 'Added to a member''s reservation'
          else 'Other guest fees'
        end as source,
        -- pass_guests: on a day pass bought with guests, the share of the payment that paid for the guests
        case when p."productType" = 'DAY_PASS' and ln.total > 0 then least(c."amountCents", round(c."amountCents"::numeric * ln.guests / ln.total)::int) else 0 end as pass_guests
      from "Charge" c
      join "Location" l on l.id = c."locationId"
      left join "Invoice" i on i.id = c."invoiceId"
      left join "MembershipSubscription" s on s.id = i."subscriptionId"
      left join "MembershipPlan" p on p.id = s."planId"
      left join lateral (
        select coalesce(i.description, '') || ' ' || coalesce(string_agg(li.description, ' '), '') as t,
               coalesce(sum(greatest(li."totalCents", 0)), 0) as total,
               coalesce(sum(greatest(li."totalCents", 0)) filter (where li.description ~* '^guest add-on'), 0) as guests
        from "InvoiceLineItem" li where li."invoiceId" = i.id
      ) ln on true
      left join lateral (select ln.t as t) d on true -- d.t: the invoice description and its lines, as one text
      left join lateral (select exists (select 1 from "Booking" b where b."guestInvoiceId" = i.id) as booked) g on true
      where c."locationId" in (${inList(locationIds)}) and c.status::text in (${inList([...COLLECTED_CHARGE_STATUSES])}) and c."amountCents" > 0 ${notSandbox}
    ),
    parts as (
      select id, loc, at, tz, cents as whole, category,
             case when category = 'Additional guests' then source end as source,
             case when category = 'Day passes' then cents - pass_guests else cents end as part
      from paid
      union all
      select id, loc, at, tz, cents, 'Additional guests', 'Day pass guests', pass_guests
      from paid where category = 'Day passes' and pass_guests > 0
    ),
    taken as (
      -- the month at the club, as in getRevenueByMonth
      select to_char(at at time zone 'UTC' at time zone tz, 'YYYY-MM') as ym, loc, category, source, sum(part)::float8 as cents, 0::float8 as refunded
      from parts where part > 0 group by 1, 2, 3, 4
    ),
    back as (
      select to_char(r."createdAt" at time zone 'UTC' at time zone x.tz, 'YYYY-MM') as ym, x.loc, x.category, x.source, 0::float8 as cents,
             sum(r."amountCents"::numeric * x.part / x.whole)::float8 as refunded
      from "Refund" r join parts x on x.id = r."chargeId"
      where r.status::text in (${inList([...SETTLED_REFUND_STATUSES])}) and x.part > 0
      group by 1, 2, 3, 4
    )
    select ym, loc, category, source, sum(cents)::float8 as cents, sum(refunded)::float8 as refunded
    from (select * from taken union all select * from back) u
    group by 1, 2, 3, 4`;
  return rows.map((r) => ({ ym: r.ym, locationId: r.loc, category: r.category, guestSource: r.source, cents: Number(r.cents), refundedCents: Math.round(Number(r.refunded)) }));
}

export type DuesYear = {
  year: string;
  /** Membership dues taken in the year, less refunds on them. */
  cents: number;
  /** Finished months in the year since the location's first dues payment. The current month is not counted. */
  months: number;
  /** The dues for those finished months. The same as `cents` for a year that is over. */
  finishedCents: number;
  /** `finishedCents` divided by `months`. Null when no month has finished yet. */
  averageCents: number | null;
  /** The year is still running. */
  toDate: boolean;
};

/**
 * Membership dues collected per year for one location (or all of them when `locationId` is null),
 * with the average month. Only finished months count toward the average, so a year in progress is
 * not pulled down by the days still to come. Pure.
 */
export function duesByYear(rows: RevenueCategoryRow[], locationId: string | null, now = new Date()): DuesYear[] {
  const currentYm = ymOf(now);
  const byMonth = new Map<string, number>();
  for (const r of rows) {
    if (r.category !== "Membership dues" || (locationId && r.locationId !== locationId)) continue;
    byMonth.set(r.ym, (byMonth.get(r.ym) ?? 0) + r.cents - r.refundedCents);
  }
  const months = [...byMonth.keys()].sort();
  if (months.length === 0) return [];
  const first = monthIndex(months[0]);
  const last = monthIndex(currentYm);
  const years = new Map<string, { cents: number; finishedCents: number; months: number }>();
  for (let i = first; i <= last; i++) {
    const ym = ymFromIndex(i);
    const y = years.get(ym.slice(0, 4)) ?? { cents: 0, finishedCents: 0, months: 0 };
    const cents = byMonth.get(ym) ?? 0;
    y.cents += cents;
    if (ym < currentYm) {
      y.finishedCents += cents;
      y.months += 1;
    }
    years.set(ym.slice(0, 4), y);
  }
  return [...years.entries()].map(([year, y]) => ({
    year,
    cents: y.cents,
    months: y.months,
    finishedCents: y.finishedCents,
    averageCents: y.months > 0 ? Math.round(y.finishedCents / y.months) : null,
    toDate: year === currentYm.slice(0, 4),
  }));
}

/** Money still owed on past-due invoices, per location. */
export async function getOutstanding(locationIds: string[]): Promise<Map<string, { cents: number; invoices: number; members: number }>> {
  if (locationIds.length === 0) return new Map();
  const rows = await getPrisma().$queryRaw<Array<{ loc: string; cents: number; invoices: number; members: number }>>`
    select i."locationId" as loc, sum(i."totalCents" - i."refundedCents")::float8 as cents, count(*)::int as invoices, count(distinct i."memberId")::int as members
    from "Invoice" i
    where i."locationId" in (${inList(locationIds)}) and i.status::text in ('PAST_DUE', 'FAILED') and i."totalCents" - i."refundedCents" > 0
    group by 1`;
  return new Map(rows.map((r) => [r.loc, { cents: Number(r.cents), invoices: r.invoices, members: r.members }]));
}

export type ScheduledDay = { day: string; cents: number; count: number };

/**
 * Membership renewals due in the next `days` days, by day, at each membership's price before tax and
 * discounts. Memberships set to end before their renewal day are left out.
 */
export async function getScheduledRenewals(locationIds: string[], days = 30, now = new Date()): Promise<ScheduledDay[]> {
  if (locationIds.length === 0) return [];
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const to = new Date(from.getTime() + days * DAY_MS);
  const rows = await getPrisma().$queryRaw<Array<{ day: string; cents: number; count: number }>>`
    select to_char(s."nextInvoiceDate", 'YYYY-MM-DD') as day, sum(s."priceCents")::float8 as cents, count(*)::int as count
    from "MembershipSubscription" s join "MembershipPlan" p on p.id = s."planId"
    where s."locationId" in (${inList(locationIds)}) and s.status::text = 'ACTIVE' and s."autoRenew" = true and p."productType" = 'RECURRING'
      and s."priceCents" > 0 and s."nextInvoiceDate" >= ${from} and s."nextInvoiceDate" < ${to}
    group by 1 order by 1`;
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: ScheduledDay[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(from.getTime() + i * DAY_MS).toISOString().slice(0, 10);
    const r = byDay.get(day);
    out.push({ day, cents: Number(r?.cents ?? 0), count: r?.count ?? 0 });
  }
  return out;
}

/* ───────────────────────────── Memberships ─────────────────────────────── */

export type MembershipRow = {
  memberId: string;
  locationId: string;
  planName: string;
  status: string;
  start: Date;
  /**
   * When the membership stopped counting: the day it ended, or, for one that is frozen now, the day it
   * was frozen. Null while it is running. A frozen membership counts again from its start once it resumes.
   */
  end: Date | null;
  priceCents: number;
  cadence: string;
};

/**
 * Every recurring membership ever held at the locations, except complimentary ones.
 * A frozen member is not an active member: a membership that is frozen now stops on its freeze date.
 */
export async function getMemberships(locationIds: string[]): Promise<MembershipRow[]> {
  if (locationIds.length === 0) return [];
  return getPrisma().$queryRaw<MembershipRow[]>`
    select s."memberId" as "memberId", s."locationId" as "locationId", p.name as "planName", s.status::text as status, s."startDate" as start,
           case when s.status::text = 'CANCELLED' then coalesce(s."cancelledAt", s."endDate", s."updatedAt")
                when s.status::text = 'FROZEN' then least(greatest(coalesce(s."freezeStartDate", s."updatedAt"), s."startDate"), now())
                else null end as "end",
           s."priceCents" as "priceCents", s."billingCadence" as cadence
    from "MembershipSubscription" s join "MembershipPlan" p on p.id = s."planId"
    where s."locationId" in (${inList(locationIds)}) and p."productType" = 'RECURRING' and s.status::text not in ('COMP', 'PENDING')`;
}

/**
 * Everything each person who has held a membership has paid at a location, less refunds sent back,
 * keyed `memberId|locationId`: day passes and guest fees as well as dues. For lifetime value.
 */
export async function getMemberPayments(locationIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (locationIds.length === 0) return out;
  const sandbox = await sandboxLocationIds();
  const notSandbox = sandbox.length ? Prisma.sql`and not (c."locationId" in (${inList(sandbox)}) and c."squarePaymentId" is not null)` : Prisma.empty;
  const rows = await getPrisma().$queryRaw<Array<{ member: string; loc: string; cents: number }>>`
    select c."memberId" as member, c."locationId" as loc,
           (sum(c."amountCents") - coalesce(sum((
             select sum(r."amountCents") from "Refund" r where r."chargeId" = c.id and r.status::text in (${inList([...SETTLED_REFUND_STATUSES])})
           )), 0))::float8 as cents
    from "Charge" c
    where c."locationId" in (${inList(locationIds)}) and c."memberId" is not null
      and c.status::text in (${inList([...COLLECTED_CHARGE_STATUSES])}) and c."amountCents" > 0 ${notSandbox}
      and exists (
        select 1 from "MembershipSubscription" s join "MembershipPlan" p on p.id = s."planId"
        where s."memberId" = c."memberId" and s."locationId" = c."locationId" and p."productType" = 'RECURRING' and s.status::text not in ('COMP', 'PENDING')
      )
    group by 1, 2`;
  for (const r of rows) out.set(`${r.member}|${r.loc}`, Number(r.cents));
  return out;
}

/** A membership's price as dollars-per-month cents, whatever its billing period. */
export function monthlyCents(priceCents: number, cadence: string): number {
  const c = cadence.toUpperCase();
  if (c === "YEARLY" || c === "ANNUAL") return priceCents / 12;
  if (c === "QUARTERLY") return priceCents / 3;
  if (c === "WEEKLY") return (priceCents * 52) / 12;
  return priceCents;
}

/** One month of membership history: see lib/member-analytics.ts for how each figure is counted. */
export type MembershipMonth = MemberMonth;

export type MembershipHistory = {
  /** One row per month, first membership month through the current month. The current month is to date. */
  months: MembershipMonth[];
  /** Same shape, per location. */
  byLocation: Map<string, MembershipMonth[]>;
  /** Share of memberships still running N months after they started (N = 1…24), among those started at least N months ago. */
  retention: { month: number; pct: number; members: number }[];
  /** How long today's members have been members. */
  tenure: { bucket: string; members: number }[];
  /** Typical length of a membership that has ended, in months (median). */
  medianLifetimeMonths: number | null;
  /** Recurring revenue from memberships running today, in cents per month. */
  mrrCents: number;
  mrrByLocation: Map<string, number>;
  mrrByPlan: { plan: string; cents: number; members: number }[];
  /** Memberships running today that are frozen (not in MRR). */
  frozenCents: number;
  frozenCount: number;
  /** Memberships with an end date already set. */
  endingSoon: { count: number; cents: number };
};

/**
 * Pure: turn the list of memberships into monthly history, retention and today's recurring revenue.
 * Members are counted per person per location, and a change of plan or a short lapse is one
 * membership carrying on (lib/member-analytics.ts), so the locations add up to the total.
 */
export function buildMembershipHistory(rows: MembershipRow[], now = new Date()): MembershipHistory {
  const empty: MembershipHistory = {
    months: [], byLocation: new Map(), retention: [], tenure: TENURE_BUCKETS.map((bucket) => ({ bucket, members: 0 })), medianLifetimeMonths: null,
    mrrCents: 0, mrrByLocation: new Map(), mrrByPlan: [], frozenCents: 0, frozenCount: 0, endingSoon: { count: 0, cents: 0 },
  };
  if (rows.length === 0) return empty;

  const stints = memberStints(rows);
  const first = firstMonthIndex(stints, now);
  const months = memberMonths(stints, now);
  // Every location's months start at the first month on record, so they line up with the total.
  const byLocation = new Map<string, MembershipMonth[]>();
  if (first != null) {
    for (const loc of new Set(rows.map((r) => r.locationId))) byLocation.set(loc, memberMonths(stints.filter((s) => s.locationId === loc), now, first));
  }
  const length = membershipLength(stints, now);
  const retention = retentionCurve(stints, now);
  const tenure = length.tenure;
  const medianLifetimeMonths = length.medianMonths;

  // Today's recurring revenue.
  let mrrCents = 0;
  let frozenCents = 0;
  let frozenCount = 0;
  const mrrByLocation = new Map<string, number>();
  const byPlan = new Map<string, { plan: string; cents: number; members: number }>();
  const endingSoon = { count: 0, cents: 0 };
  for (const r of rows) {
    const cents = monthlyCents(r.priceCents, r.cadence);
    if (r.status === "FROZEN") {
      frozenCents += cents;
      frozenCount++;
      continue;
    }
    if (r.end) continue;
    if (r.status === "CANCEL_SCHEDULED") {
      endingSoon.count++;
      endingSoon.cents += cents;
    }
    mrrCents += cents;
    mrrByLocation.set(r.locationId, (mrrByLocation.get(r.locationId) ?? 0) + cents);
    const p = byPlan.get(r.planName) ?? { plan: r.planName, cents: 0, members: 0 };
    p.cents += cents;
    p.members++;
    byPlan.set(r.planName, p);
  }

  return {
    months,
    byLocation,
    retention,
    tenure,
    medianLifetimeMonths,
    mrrCents: Math.round(mrrCents),
    mrrByLocation,
    mrrByPlan: [...byPlan.values()].sort((a, b) => b.cents - a.cents),
    frozenCents: Math.round(frozenCents),
    frozenCount,
    endingSoon: { count: endingSoon.count, cents: Math.round(endingSoon.cents) },
  };
}

/** People whose first membership at a location started in [start, end), per location: the "new members" of the monthly history. */
export function firstTimeMembersBetween(rows: MembershipRow[], start: Date, end: Date): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of memberStints(rows)) {
    if (s.order === 1 && s.startMs >= start.getTime() && s.startMs < end.getTime()) out.set(s.locationId, (out.get(s.locationId) ?? 0) + 1);
  }
  return out;
}

export type StatusCounts = { active: number; frozen: number; cancelled: number; guests: number; comp: number };

/** People on file per location, by where they stand today. Merged records are left out. */
export async function getStatusCounts(locationIds: string[]): Promise<Map<string, StatusCounts>> {
  const out = new Map<string, StatusCounts>(locationIds.map((id) => [id, { active: 0, frozen: 0, cancelled: 0, guests: 0, comp: 0 }]));
  if (locationIds.length === 0) return out;
  const prisma = getPrisma();
  const [byStatus, active] = await Promise.all([
    prisma.$queryRaw<Array<{ loc: string; status: string; n: number }>>`
      select m."locationId" as loc, m.status::text as status, count(*)::int as n
      from "Member" m where m."locationId" in (${inList(locationIds)}) and m."mergedIntoId" is null group by 1, 2`,
    prisma.member.groupBy({ by: ["locationId"], _count: { _all: true }, where: { locationId: { in: locationIds }, mergedIntoId: null, ...ACTIVE_MEMBER_WHERE } }),
  ]);
  const activeAll = new Map<string, number>();
  for (const r of byStatus) {
    const c = out.get(r.loc);
    if (!c) continue;
    if (r.status === "ACTIVE") activeAll.set(r.loc, r.n);
    else if (r.status === "FROZEN") c.frozen = r.n;
    else if (r.status === "CANCELLED") c.cancelled = r.n;
    else if (r.status === "VISITOR") c.guests = r.n;
  }
  for (const a of active) {
    const c = out.get(a.locationId);
    if (!c) continue;
    c.active = a._count._all;
    c.comp = Math.max(0, (activeAll.get(a.locationId) ?? 0) - a._count._all);
  }
  return out;
}

export type DayPassStats = {
  months: { ym: string; locationId: string; passes: number }[];
  /** People whose first purchase was a day pass, and how many of them later took a membership. */
  guests: number;
  converted: number;
};

export async function getDayPassStats(locationIds: string[]): Promise<DayPassStats> {
  if (locationIds.length === 0) return { months: [], guests: 0, converted: 0 };
  const prisma = getPrisma();
  const [months, conv] = await Promise.all([
    prisma.$queryRaw<Array<{ ym: string; locationId: string; passes: number }>>`
      select to_char(date_trunc('month', s."startDate"), 'YYYY-MM') as ym, s."locationId" as "locationId", count(*)::int as passes
      from "MembershipSubscription" s join "MembershipPlan" p on p.id = s."planId"
      where s."locationId" in (${inList(locationIds)}) and p."productType" = 'DAY_PASS'
      group by 1, 2 order by 1`,
    prisma.$queryRaw<Array<{ guests: number; converted: number }>>`
      select count(*)::int as guests,
             (count(*) filter (where exists (
               select 1 from "MembershipSubscription" r join "MembershipPlan" rp on rp.id = r."planId"
               where r."memberId" = d."memberId" and rp."productType" = 'RECURRING' and r.status::text <> 'COMP' and r."startDate" >= d.first_pass
             )))::int as converted
      from (
        select s."memberId", min(s."startDate") as first_pass
        from "MembershipSubscription" s join "MembershipPlan" p on p.id = s."planId"
        where s."locationId" in (${inList(locationIds)}) and p."productType" = 'DAY_PASS'
        group by 1
      ) d
      where not exists (
        select 1 from "MembershipSubscription" e join "MembershipPlan" ep on ep.id = e."planId"
        where e."memberId" = d."memberId" and ep."productType" = 'RECURRING' and e."startDate" < d.first_pass
      )`,
  ]);
  return { months, guests: conv[0]?.guests ?? 0, converted: conv[0]?.converted ?? 0 };
}

/* ───────────────────────────── Visits and bays ─────────────────────────── */

export type VisitMonthRow = { ym: string; locationId: string; visits: number; members: number; reservations: number };

export async function getVisitsByMonth(locationIds: string[]): Promise<{ rows: VisitMonthRow[]; uniqueMembers: MonthValue[] }> {
  if (locationIds.length === 0) return { rows: [], uniqueMembers: [] };
  const prisma = getPrisma();
  const [rows, unique] = await Promise.all([
    prisma.$queryRaw<VisitMonthRow[]>`
      select to_char(date_trunc('month', v."enteredAt"), 'YYYY-MM') as ym, v."locationId" as "locationId", count(*)::int as visits,
             count(distinct v."memberId")::int as members, (count(*) filter (where v.type::text = 'RESERVATION'))::int as reservations
      from "Visit" v where v."locationId" in (${inList(locationIds)})
      group by 1, 2 order by 1`,
    prisma.$queryRaw<Array<{ ym: string; value: number }>>`
      select to_char(date_trunc('month', v."enteredAt"), 'YYYY-MM') as ym, count(distinct v."memberId")::int as value
      from "Visit" v where v."locationId" in (${inList(locationIds)})
      group by 1 order by 1`,
  ]);
  return { rows, uniqueMembers: unique };
}

export type VisitPatterns = {
  /** Visits by weekday (0 = Sunday) and hour of day, club time, over the period. */
  byHour: { dow: number; hour: number; visits: number }[];
  /** Visits per club day, oldest first. */
  byDay: { day: string; locationId: string; visits: number }[];
  days: number;
};

export async function getVisitPatterns(locationIds: string[], days = 90, now = new Date()): Promise<VisitPatterns> {
  if (locationIds.length === 0) return { byHour: [], byDay: [], days };
  const prisma = getPrisma();
  const since = new Date(now.getTime() - days * DAY_MS);
  const [byHour, byDay] = await Promise.all([
    prisma.$queryRaw<Array<{ dow: number; hour: number; visits: number }>>`
      select extract(dow from (v."enteredAt" at time zone 'UTC' at time zone l.timezone))::int as dow,
             extract(hour from (v."enteredAt" at time zone 'UTC' at time zone l.timezone))::int as hour, count(*)::int as visits
      from "Visit" v join "Location" l on l.id = v."locationId"
      where v."locationId" in (${inList(locationIds)}) and v."enteredAt" >= ${since}
      group by 1, 2`,
    prisma.$queryRaw<Array<{ day: string; locationId: string; visits: number }>>`
      select to_char(v."enteredAt" at time zone 'UTC' at time zone l.timezone, 'YYYY-MM-DD') as day, v."locationId" as "locationId", count(*)::int as visits
      from "Visit" v join "Location" l on l.id = v."locationId"
      where v."locationId" in (${inList(locationIds)}) and v."enteredAt" >= ${since}
      group by 1, 2 order by 1`,
  ]);
  return { byHour, byDay, days };
}

export type BookingMonthRow = { ym: string; locationId: string; bookings: number; cancelled: number; hours: number; guests: number };

export async function getBookingsByMonth(locationIds: string[]): Promise<BookingMonthRow[]> {
  if (locationIds.length === 0) return [];
  const rows = await getPrisma().$queryRaw<BookingMonthRow[]>`
    select to_char(date_trunc('month', b."start"), 'YYYY-MM') as ym, b."locationId" as "locationId",
           (count(*) filter (where b."canceledAt" is null))::int as bookings,
           (count(*) filter (where b."canceledAt" is not null))::int as cancelled,
           coalesce(sum(extract(epoch from (b."end" - b."start")) / 3600) filter (where b."canceledAt" is null), 0)::float8 as hours,
           coalesce(sum(b."guestCount") filter (where b."canceledAt" is null), 0)::int as guests
    from "Booking" b where b."locationId" in (${inList(locationIds)})
    group by 1, 2 order by 1`;
  return rows.map((r) => ({ ...r, hours: Number(r.hours) }));
}

export async function getBayCounts(locationIds: string[]): Promise<Map<string, number>> {
  if (locationIds.length === 0) return new Map();
  const rows = await getPrisma().bay.groupBy({ by: ["locationId"], _count: { _all: true }, where: { locationId: { in: locationIds }, disabled: false } });
  return new Map(rows.map((r) => [r.locationId, r._count._all]));
}

export type TodayStats = { visitsToday: Map<string, number>; leads30d: Map<string, number>; unassignedLeads30d: number; atRisk: Map<string, number> };

/** The handful of "right now" numbers on the summary: visits since midnight club time, new leads, churn risk. */
export async function getTodayStats(locationIds: string[], now = new Date()): Promise<TodayStats> {
  const empty: TodayStats = { visitsToday: new Map(), leads30d: new Map(), unassignedLeads30d: 0, atRisk: new Map() };
  if (locationIds.length === 0) return empty;
  const prisma = getPrisma();
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const [visits, leads, unassigned, risk] = await Promise.all([
    prisma.$queryRaw<Array<{ loc: string; n: number }>>`
      select v."locationId" as loc, count(*)::int as n
      from "Visit" v join "Location" l on l.id = v."locationId"
      where v."locationId" in (${inList(locationIds)})
        and v."enteredAt" >= ((date_trunc('day', now() at time zone l.timezone) at time zone l.timezone) at time zone 'UTC')
      group by 1`,
    prisma.visitor.groupBy({ by: ["locationId"], _count: { _all: true }, where: { locationId: { in: locationIds }, createdAt: { gte: since30 } } }),
    prisma.visitor.count({ where: { locationId: null, createdAt: { gte: since30 } } }),
    prisma.$queryRaw<Array<{ loc: string; n: number }>>`
      select m."locationId" as loc, count(*)::int as n
      from "Member" m
      join lateral (select cr.score from "ChurnRiskScore" cr where cr."memberId" = m.id order by cr."computedAt" desc limit 1) c on true
      where m."locationId" in (${inList(locationIds)}) and m.status::text = 'ACTIVE' and c.score >= 60
      group by 1`,
  ]);
  return {
    visitsToday: new Map(visits.map((v) => [v.loc, v.n])),
    leads30d: new Map(leads.filter((l) => l.locationId).map((l) => [l.locationId as string, l._count._all])),
    unassignedLeads30d: unassigned,
    atRisk: new Map(risk.map((r) => [r.loc, r.n])),
  };
}

/* ───────────────────────────── Month helpers ───────────────────────────── */

/** Sum rows into one value per month. */
export function sumByMonth<T extends { ym: string }>(rows: T[], value: (row: T) => number): MonthValue[] {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.ym, (totals.get(r.ym) ?? 0) + value(r));
  return [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([ym, v]) => ({ ym, value: v }));
}

/** Share of the current month that has passed, 0–1 (UTC, like the month buckets). */
export function monthProgress(now = new Date()): number {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.min(1, Math.max(0, (now.getTime() - start) / (end - start)));
}
