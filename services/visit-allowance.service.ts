/**
 * Plan visit allowances for the member app.
 *
 * Rules (per the Noonan plan: "3 visits per month"):
 *  - The period is *rolling from the member's signup day*, not the calendar
 *    month. If the subscription started on the 17th, periods run 17th → 16th.
 *  - A "visit" is a distinct calendar day (in the facility's timezone), however
 *    many times the member opens the door or signs in on a bay that day.
 *  - What uses a visit depends on the membership:
 *      · a limited membership (The Noonan, The Gilmore Plus): a day the member
 *        signed in on a bay. Opening the door alone doesn't use one. Days before
 *        BAY_SIGN_IN_RULE_FROM count the way they did then (any check-in), so
 *        nobody's cycle was reset when the rule came in.
 *      · a day pass: a day with any check-in, the door or a bay sign-in.
 *  - A day that already has a visit never blocks further unlocks that day.
 *  - Plans with `visitsPerPeriod = null` are unlimited.
 *  - Plans with `extraVisitCents` (The Gilmore Plus) never lock the door: visits
 *    beyond the allowance are billed per visit day instead
 *    (services/extra-visit.service.ts). Only visits made since the member moved
 *    onto the plan count, so nothing from their previous plan is ever billed.
 *  - A team member can add visits to a limited membership for its current period
 *    (VisitGrant, services/visit-grant.service.ts). They count on top of the plan's
 *    allowance until that period ends.
 *  - A day pass is unlimited while it lasts. Once a team member adds visits to it,
 *    it is good for that many visit days in all (its own one plus the added ones)
 *    until the date they run to, and ends when the last one has been used.
 */
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { getPrisma } from "@/lib/db";
import { oneTimeEndDate } from "@/lib/membership-pricing";

export type VisitAllowance = {
  unlimited: boolean;
  limit: number | null;
  used: number;
  remaining: number | null;
  periodStart: string | null; // ISO
  periodEnd: string | null; // ISO (exclusive)
  periodLabel: string | null; // "Oct 17 – Nov 16"
  todayCounted: boolean;
  visitDays: string[]; // YYYY-MM-DD in facility tz, within period
  planName: string | null;
  subscriptionStatus: string | null;
  canUnlock: boolean;
  blockedReason: string | null;
  blockedCode: "NO_MEMBERSHIP" | "FROZEN" | "PENDING" | "QUOTA_EXCEEDED" | null;
  /** Price of each visit beyond `limit` (null = the door locks at the limit instead). */
  extraVisitCents: number | null;
  /** Visit days beyond the allowance this period (billed at `extraVisitCents` each). */
  extraVisits: number;
  /** Visits a team member added for this period; already included in `limit`. */
  addedVisits: number;
};

/**
 * What uses a visit: "bay" is a day with a bay kiosk sign-in (limited memberships),
 * "check-in" is a day with any check-in, the door or a bay (day passes).
 */
export type VisitBasis = "bay" | "check-in";

/**
 * Limited memberships count bay sign-ins from this moment (midnight Eastern, Dec 14 2026).
 * Before it there were no kiosks to sign in on for most of the cycle, so earlier days count
 * the way they always did: any check-in.
 */
export const BAY_SIGN_IN_RULE_FROM = new Date("2026-12-14T05:00:00Z");

/** What the visit rules need to know about a membership. */
export type VisitSub = {
  id: string;
  startDate: Date;
  endDate: Date | null;
  paidThroughDate: Date | null;
  planChangedAt: Date | null;
  plan: { visitsPerPeriod: number | null; visitPeriod: string | null; extraVisitCents: number | null; productType: string; durationDays: number | null };
};

/** The stretch of time a membership's visits are counted over, and how many the plan itself includes. */
export type VisitWindow = {
  /** "period": a limited plan's rolling week or month. "pass": a day pass, from its start to its end. */
  kind: "period" | "pass";
  start: Date;
  end: Date;
  planLimit: number;
  /** What uses a visit on this membership. */
  counts: VisitBasis;
};

/** Null when the membership isn't visit based (unlimited plans, prepaid blocks, deposits). */
export function visitWindow(sub: VisitSub, now: Date, tz: string): VisitWindow | null {
  if (sub.plan.visitsPerPeriod != null) {
    const period = allowancePeriod(sub.plan.visitPeriod, sub.startDate, now, tz);
    return { kind: "period", start: period.start, end: period.end, planLimit: sub.plan.visitsPerPeriod, counts: "bay" };
  }
  if (sub.plan.productType === "DAY_PASS") {
    const end = sub.paidThroughDate ?? sub.endDate ?? oneTimeEndDate(sub.startDate, sub.plan.durationDays ?? 1);
    return { kind: "pass", start: sub.startDate, end, planLimit: 1, counts: "check-in" };
  }
  return null;
}

/**
 * Visits a team member added that count at `at`: for a limited plan, the ones added to the
 * period `at` falls in; for a day pass, every one added to that pass.
 */
export async function addedVisitsFor(subscriptionId: string, kind: VisitWindow["kind"], at: Date): Promise<number> {
  const rows = await getPrisma().visitGrant.findMany({
    where: kind === "pass" ? { subscriptionId } : { subscriptionId, periodStart: { lte: at }, periodEnd: { gt: at } },
    select: { visits: true },
  });
  return Math.max(0, rows.reduce((n, r) => n + r.visits, 0));
}

/** Visit days beyond a plan's allowance, oldest allowance first: the first `limit` days are included. */
export function daysBeyondAllowance(visitDays: string[], limit: number): string[] {
  return [...new Set(visitDays)].sort().slice(Math.max(0, limit));
}

/** The rolling period a plan's allowance runs over, anchored on the subscription's start day. */
export function allowancePeriod(visitPeriod: string | null | undefined, anchor: Date, now: Date, tz: string): { start: Date; end: Date } {
  return visitPeriod === "ROLLING_WEEK" ? rollingWeekPeriod(anchor, now, tz) : rollingMonthPeriod(anchor, now, tz);
}

/** Does this check-in use a visit under `counts`? */
export function usesVisit(v: { enteredAt: Date; source: string; bayCheckInAt: Date | null }, counts: VisitBasis): boolean {
  if (counts === "check-in") return true;
  // A bay sign-in, a visit a team member entered by hand, or anything from before the rule.
  return v.bayCheckInAt != null || v.source === "BAY_APP" || v.source === "MANUAL" || v.enteredAt < BAY_SIGN_IN_RULE_FROM;
}

/** Distinct local calendar days in [from, to) that used a visit: see VisitBasis. */
export async function visitDaysBetween(memberId: string, from: Date, to: Date, tz: string, counts: VisitBasis): Promise<string[]> {
  if (from.getTime() >= to.getTime()) return [];
  const visits = await getPrisma().visit.findMany({ where: { memberId, enteredAt: { gte: from, lt: to } }, select: { enteredAt: true, source: true, bayCheckInAt: true } });
  return Array.from(new Set(visits.filter((v) => usesVisit(v, counts)).map((v) => ymd(v.enteredAt, tz)))).sort();
}

/** Local calendar day (YYYY-MM-DD) of an instant in `tz`. */
export function localDay(d: Date, tz: string): string {
  return ymd(d, tz);
}

const ACTIVE_STATUSES = ["ACTIVE", "CANCEL_SCHEDULED", "COMP"];

function ymd(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function daysInMonth(y: number, m0: number) {
  return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
}

/** Local-midnight instant for (y, m0, d) in tz. */
function localMidnight(y: number, m0: number, d: number, tz: string): Date {
  const clampDay = Math.min(d, daysInMonth(y, m0));
  const iso = `${y}-${String(m0 + 1).padStart(2, "0")}-${String(clampDay).padStart(2, "0")}T00:00:00`;
  return fromZonedTime(iso, tz);
}

/** Current rolling period anchored to `anchor`'s local day-of-month. */
export function rollingMonthPeriod(anchor: Date, now: Date, tz: string): { start: Date; end: Date } {
  const anchorLocal = toZonedTime(anchor, tz);
  const anchorDay = anchorLocal.getDate();
  const nowLocal = toZonedTime(now, tz);
  let y = nowLocal.getFullYear();
  let m = nowLocal.getMonth();
  // Candidate start this month; if it's in the future, step back one month.
  let start = localMidnight(y, m, anchorDay, tz);
  if (start > now) {
    m -= 1;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
    start = localMidnight(y, m, anchorDay, tz);
  }
  let ey = y;
  let em = m + 1;
  if (em > 11) {
    em = 0;
    ey += 1;
  }
  const end = localMidnight(ey, em, anchorDay, tz);
  return { start, end };
}

export function rollingWeekPeriod(anchor: Date, now: Date, tz: string): { start: Date; end: Date } {
  const anchorLocal = toZonedTime(anchor, tz);
  const nowLocal = toZonedTime(now, tz);
  const diffDays = Math.floor((Date.UTC(nowLocal.getFullYear(), nowLocal.getMonth(), nowLocal.getDate()) - Date.UTC(anchorLocal.getFullYear(), anchorLocal.getMonth(), anchorLocal.getDate())) / 86_400_000);
  const periodsElapsed = Math.max(0, Math.floor(diffDays / 7));
  const startLocal = new Date(Date.UTC(anchorLocal.getFullYear(), anchorLocal.getMonth(), anchorLocal.getDate() + periodsElapsed * 7));
  const endLocal = new Date(startLocal.getTime() + 7 * 86_400_000);
  const toInstant = (d: Date) => fromZonedTime(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}T00:00:00`, tz);
  return { start: toInstant(startLocal), end: toInstant(endLocal) };
}

function label(start: Date, end: Date, tz: string) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" });
  const lastDay = new Date(end.getTime() - 1);
  return `${fmt.format(start)} – ${fmt.format(lastDay)}`;
}

export async function getVisitAllowance(memberId: string, opts: { timezone?: string; now?: Date } = {}): Promise<VisitAllowance> {
  const prisma = getPrisma();
  const now = opts.now ?? new Date();
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { joinDate: true, membershipStartDate: true, createdAt: true, status: true, location: { select: { timezone: true } } },
  });
  const tz = opts.timezone ?? member?.location.timezone ?? "America/New_York";

  const sub = await prisma.membershipSubscription.findFirst({
    where: { memberId, status: { in: [...ACTIVE_STATUSES, "FROZEN", "PENDING"] } },
    include: { plan: { select: { name: true, visitsPerPeriod: true, visitPeriod: true, extraVisitCents: true, productType: true, durationDays: true } } },
    orderBy: [{ status: "asc" }, { startDate: "desc" }],
  });

  const base: VisitAllowance = {
    unlimited: true,
    limit: null,
    used: 0,
    remaining: null,
    periodStart: null,
    periodEnd: null,
    periodLabel: null,
    todayCounted: false,
    visitDays: [],
    planName: sub?.plan.name ?? null,
    subscriptionStatus: sub?.status ?? null,
    canUnlock: true,
    blockedReason: null,
    blockedCode: null,
    extraVisitCents: null,
    extraVisits: 0,
    addedVisits: 0,
  };

  if (!sub) {
    // Legacy/imported members may have a status but no subscription row.
    if (member?.status === "ACTIVE") return base;
    return { ...base, canUnlock: false, blockedCode: "NO_MEMBERSHIP", blockedReason: "You don't have an active membership." };
  }
  if (sub.status === "FROZEN") return { ...base, canUnlock: false, blockedCode: "FROZEN", blockedReason: "Your membership is frozen. Contact us to resume it." };
  if (sub.status === "PENDING") return { ...base, canUnlock: false, blockedCode: "PENDING", blockedReason: "Your membership is still pending activation." };

  const planLimit = sub.plan.visitsPerPeriod;
  if (planLimit == null) {
    // A day pass is unlimited while it lasts, unless a team member added visits to it.
    if (sub.plan.productType !== "DAY_PASS") return base;
    const added = await addedVisitsFor(sub.id, "pass", now);
    const pass = added > 0 ? visitWindow(sub, now, tz) : null;
    if (!pass) return base;
    const passLimit = pass.planLimit + added;
    const passDays = await visitDaysBetween(memberId, pass.start, pass.end, tz, pass.counts);
    const visitedToday = passDays.includes(ymd(now, tz));
    const left = Math.max(0, passLimit - passDays.length);
    const open = visitedToday || left > 0;
    return {
      ...base,
      unlimited: false,
      limit: passLimit,
      used: passDays.length,
      remaining: left,
      periodStart: pass.start.toISOString(),
      periodEnd: pass.end.toISOString(),
      periodLabel: label(pass.start, pass.end, tz),
      todayCounted: visitedToday,
      visitDays: passDays,
      canUnlock: open,
      addedVisits: added,
      blockedCode: open ? null : "QUOTA_EXCEEDED",
      blockedReason: open ? null : `You've used all ${passLimit} visits on this pass.`,
    };
  }

  const anchor = sub.startDate ?? member?.membershipStartDate ?? member?.joinDate ?? member?.createdAt ?? now;
  const period = allowancePeriod(sub.plan.visitPeriod, anchor, now, tz);
  const addedVisits = await addedVisitsFor(sub.id, "period", now);
  const limit = planLimit + addedVisits;
  const extraVisitCents = sub.plan.extraVisitCents != null && sub.plan.extraVisitCents > 0 ? sub.plan.extraVisitCents : null;

  // Pay-per-extra-visit plans only count visits made since the member moved onto the plan.
  const countFrom = extraVisitCents != null && sub.planChangedAt && sub.planChangedAt > period.start ? sub.planChangedAt : period.start;
  const days = await visitDaysBetween(memberId, countFrom, period.end, tz, "bay");
  const today = ymd(now, tz);
  const todayCounted = days.includes(today);
  const used = days.length;
  const remaining = Math.max(0, limit - used);
  // Extra visits are billed, never blocked.
  const canUnlock = extraVisitCents != null || todayCounted || remaining > 0;

  return {
    unlimited: false,
    limit,
    used,
    remaining,
    periodStart: period.start.toISOString(),
    periodEnd: period.end.toISOString(),
    periodLabel: label(period.start, period.end, tz),
    todayCounted,
    visitDays: days,
    planName: sub.plan.name,
    subscriptionStatus: sub.status,
    canUnlock,
    extraVisitCents,
    extraVisits: extraVisitCents != null ? daysBeyondAllowance(days, limit).length : 0,
    addedVisits,
    blockedCode: canUnlock ? null : "QUOTA_EXCEEDED",
    blockedReason: canUnlock
      ? null
      : `You've used all ${limit} visits for this period (${label(period.start, period.end, tz)}). Your next visit unlocks ${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(period.end)}.`,
  };
}

/** A membership's visits as the team sees them on the member's profile. */
export type SubscriptionVisits = {
  kind: VisitWindow["kind"];
  /** What uses a visit: a bay sign-in (limited memberships) or any check-in (day passes). */
  counts: VisitBasis;
  /** Included by the plan itself (a day pass is one visit). */
  planLimit: number;
  /** Added by a team member for this period. */
  added: number;
  limit: number;
  used: number;
  remaining: number;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  todayCounted: boolean;
  visitDays: string[];
  /** Price of each visit past the allowance (null: the door stops at the limit). */
  extraVisitCents: number | null;
  /** A day pass with no added visits isn't held to its one visit: the door works until the pass ends. */
  enforced: boolean;
  timezone: string;
  grants: Array<{ id: string; visits: number; reason: string | null; createdAt: string; createdBy: string | null }>;
};

/** Visits used and left on one membership; null when it isn't visit based. */
export async function getSubscriptionVisits(subscriptionId: string, now = new Date()): Promise<SubscriptionVisits | null> {
  const prisma = getPrisma();
  const sub = await prisma.membershipSubscription.findUnique({
    where: { id: subscriptionId },
    select: {
      id: true, memberId: true, startDate: true, endDate: true, paidThroughDate: true, planChangedAt: true,
      plan: { select: { visitsPerPeriod: true, visitPeriod: true, extraVisitCents: true, productType: true, durationDays: true } },
      location: { select: { timezone: true } },
    },
  });
  if (!sub) return null;
  const tz = sub.location.timezone || "America/New_York";
  const w = visitWindow(sub, now, tz);
  if (!w) return null;

  const grants = await prisma.visitGrant.findMany({
    where: w.kind === "pass" ? { subscriptionId } : { subscriptionId, periodStart: { lte: now }, periodEnd: { gt: now } },
    orderBy: { createdAt: "asc" },
  });
  const adminIds = [...new Set(grants.map((g) => g.createdById).filter((x): x is string => !!x))];
  const admins = adminIds.length ? await prisma.admin.findMany({ where: { id: { in: adminIds } }, select: { id: true, name: true } }) : [];
  const adminName = new Map(admins.map((a) => [a.id, a.name]));

  const added = Math.max(0, grants.reduce((n, g) => n + g.visits, 0));
  const limit = w.planLimit + added;
  const extraVisitCents = sub.plan.extraVisitCents != null && sub.plan.extraVisitCents > 0 ? sub.plan.extraVisitCents : null;
  // The same counting the door uses: pay-per-extra-visit plans only count visits made since the member moved onto the plan.
  const countFrom = w.kind === "period" && extraVisitCents != null && sub.planChangedAt && sub.planChangedAt > w.start ? sub.planChangedAt : w.start;
  const visitDays = await visitDaysBetween(sub.memberId, countFrom, w.end, tz, w.counts);
  return {
    kind: w.kind,
    counts: w.counts,
    planLimit: w.planLimit,
    added,
    limit,
    used: visitDays.length,
    remaining: Math.max(0, limit - visitDays.length),
    periodStart: w.start.toISOString(),
    periodEnd: w.end.toISOString(),
    periodLabel: label(w.start, w.end, tz),
    todayCounted: visitDays.includes(ymd(now, tz)),
    visitDays,
    extraVisitCents,
    enforced: w.kind === "period" ? extraVisitCents == null : added > 0,
    timezone: tz,
    grants: grants.map((g) => ({ id: g.id, visits: g.visits, reason: g.reason, createdAt: g.createdAt.toISOString(), createdBy: (g.createdById && adminName.get(g.createdById)) || null })),
  };
}
