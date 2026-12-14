/**
 * Visits a team member adds to a visit-based membership from the member's profile.
 *
 *  - A limited plan (The Noonan: 3 visits a month): the visits are added to the
 *    billing cycle the member is in and are gone when it rolls over. Door access
 *    comes back straight away if the member had run out.
 *  - A day pass (The Gilmore): each added visit is one more day at the club. The
 *    pass stays open until the date the team member picks (30 days by default) or
 *    until the visits are used, whichever comes first (services/visit-quota.service.ts
 *    ends it). From then on the pass is held to its visit count: its own one plus
 *    the added ones.
 *
 * Nothing is charged here: taking payment for an extra visit is a separate step.
 */
import { fromZonedTime } from "date-fns-tz";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { applyAccessState, computeDesiredAccessState } from "@/lib/access-sync";
import { getSubscriptionVisits, localDay, visitWindow, type SubscriptionVisits } from "@/services/visit-allowance.service";

export class VisitGrantError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** The most visits one entry can add: enough for any real case, small enough to catch a typo. */
export const MAX_VISITS_PER_GRANT = 31;
/** A day pass's added visits run for 30 days unless the team member picks another date. */
export const PASS_VISIT_DEFAULT_DAYS = 30;
/** The furthest ahead a day pass's added visits can run. */
export const PASS_VISIT_MAX_DAYS = 366;

/** Memberships that open the door today: the only ones visits can be added to. */
const CURRENT = new Set(["ACTIVE", "CANCEL_SCHEDULED", "COMP"]);

/** YYYY-MM-DD plus a number of days, as a calendar date (no time zone involved). */
export function addDaysToDay(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

/**
 * The moment a day pass's added visits stop: the end of the chosen day at the club.
 * Throws when the date is in the past, unreadable, or too far ahead.
 */
export function passVisitsEnd(goodThrough: string | null | undefined, now: Date, tz: string): Date {
  const today = localDay(now, tz);
  const day = goodThrough?.trim() || addDaysToDay(today, PASS_VISIT_DEFAULT_DAYS);
  // A real calendar day: "2027-02-31" is refused rather than quietly read as March 3.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || addDaysToDay(day, 0) !== day) throw new VisitGrantError("Pick the date the visits are good through");
  if (day < today) throw new VisitGrantError("The date the visits are good through can't be in the past");
  if (day > addDaysToDay(today, PASS_VISIT_MAX_DAYS)) throw new VisitGrantError("The visits can be good for up to a year");
  return fromZonedTime(`${addDaysToDay(day, 1)}T00:00:00`, tz);
}

async function refreshDoorAccess(memberId: string) {
  try {
    const desired = await computeDesiredAccessState(memberId);
    await applyAccessState(memberId, desired);
  } catch (e) {
    // The visits are saved either way; the door-access check that runs every few minutes catches up.
    console.warn("[visit-grant] door access update failed", memberId, e);
  }
}

export async function addVisits(opts: {
  subscriptionId: string;
  visits: number;
  reason?: string | null;
  /** Day pass only: the last day the visits can be used, YYYY-MM-DD at the club. */
  goodThrough?: string | null;
  actorId?: string | null;
  now?: Date;
}): Promise<SubscriptionVisits> {
  const prisma = getPrisma();
  const now = opts.now ?? new Date();
  if (!Number.isInteger(opts.visits) || opts.visits < 1) throw new VisitGrantError("Enter how many visits to add");
  if (opts.visits > MAX_VISITS_PER_GRANT) throw new VisitGrantError(`Up to ${MAX_VISITS_PER_GRANT} visits can be added at a time`);

  const sub = await prisma.membershipSubscription.findUnique({
    where: { id: opts.subscriptionId },
    select: {
      id: true, memberId: true, status: true, startDate: true, endDate: true, paidThroughDate: true, planChangedAt: true, quotaNotifiedPeriodStart: true,
      plan: { select: { name: true, visitsPerPeriod: true, visitPeriod: true, extraVisitCents: true, productType: true, durationDays: true } },
      member: { select: { organizationId: true } },
      location: { select: { timezone: true } },
    },
  });
  if (!sub) throw new VisitGrantError("Membership not found", 404);
  if (!CURRENT.has(sub.status)) throw new VisitGrantError("Visits can only be added to a membership that is active right now");
  const tz = sub.location.timezone || "America/New_York";
  const w = visitWindow(sub, now, tz);
  if (!w) throw new VisitGrantError(`${sub.plan.name} has unlimited visits, so there is nothing to add`);
  const reason = opts.reason?.trim().slice(0, 300) || null;

  let periodEnd = w.end;
  let previousEnd: Date | null = null;
  if (w.kind === "pass") {
    if (sub.startDate.getTime() > now.getTime()) throw new VisitGrantError("This pass hasn't started yet. Add visits once it has.");
    const until = passVisitsEnd(opts.goodThrough, now, tz);
    periodEnd = until.getTime() > w.end.getTime() ? until : w.end;
    previousEnd = w.end;
  }

  await prisma.$transaction(async (tx) => {
    await tx.visitGrant.create({ data: { subscriptionId: sub.id, visits: opts.visits, periodStart: w.start, periodEnd, previousEnd, reason, createdById: opts.actorId ?? null } });
    if (w.kind === "pass") {
      // The pass stays open until the visits run out or this date, whichever comes first.
      await tx.membershipSubscription.update({ where: { id: sub.id }, data: { paidThroughDate: periodEnd, endDate: periodEnd } });
    } else if (sub.quotaNotifiedPeriodStart && sub.quotaNotifiedPeriodStart.getTime() === w.start.getTime()) {
      // They were told they had used every visit. With more added, tell them again when those are gone.
      await tx.membershipSubscription.update({ where: { id: sub.id }, data: { quotaNotifiedPeriodStart: null } });
    }
  });

  void audit({
    organizationId: sub.member.organizationId,
    actorId: opts.actorId ?? undefined,
    actorRole: "ADMIN",
    action: "membership.visits-add",
    entityType: "MembershipSubscription",
    entityId: sub.id,
    before: w.kind === "pass" ? { paidThroughDate: sub.paidThroughDate, endDate: sub.endDate } : undefined,
    after: w.kind === "pass" ? { paidThroughDate: periodEnd, endDate: periodEnd } : undefined,
    metadata: { memberId: sub.memberId, plan: sub.plan.name, visits: opts.visits, reason, periodStart: w.start, periodEnd },
  });
  await refreshDoorAccess(sub.memberId);

  const visits = await getSubscriptionVisits(sub.id, now);
  if (!visits) throw new VisitGrantError("Membership not found", 404);
  return visits;
}

/** Take back visits that were added (a slip of the finger, the wrong member). */
export async function removeAddedVisits(opts: { subscriptionId: string; grantId: string; actorId?: string | null; now?: Date }): Promise<SubscriptionVisits | null> {
  const prisma = getPrisma();
  const now = opts.now ?? new Date();
  const grant = await prisma.visitGrant.findUnique({ where: { id: opts.grantId } });
  if (!grant || grant.subscriptionId !== opts.subscriptionId) throw new VisitGrantError("Those added visits were not found", 404);
  const sub = await prisma.membershipSubscription.findUnique({
    where: { id: opts.subscriptionId },
    select: { id: true, memberId: true, status: true, paidThroughDate: true, endDate: true, plan: { select: { name: true, productType: true, visitsPerPeriod: true } }, member: { select: { organizationId: true } } },
  });
  if (!sub) throw new VisitGrantError("Membership not found", 404);
  const isPass = sub.plan.visitsPerPeriod == null && sub.plan.productType === "DAY_PASS";

  let passEnd: Date | null = null;
  await prisma.$transaction(async (tx) => {
    await tx.visitGrant.delete({ where: { id: grant.id } });
    if (!isPass || !CURRENT.has(sub.status)) return;
    // Put the pass's end back: to where the remaining added visits run, or to where it was before any were added.
    const rest = await tx.visitGrant.findMany({ where: { subscriptionId: sub.id }, select: { id: true, periodEnd: true, previousEnd: true } });
    const originals = [grant.previousEnd, ...rest.map((r) => r.previousEnd)].filter((d): d is Date => !!d).map((d) => d.getTime());
    const original = originals.length ? new Date(Math.min(...originals)) : null;
    if (rest.length) {
      passEnd = new Date(Math.max(...rest.map((r) => r.periodEnd.getTime())));
      // Keep the pass's own end on record with the visits that remain.
      if (original) await tx.visitGrant.updateMany({ where: { subscriptionId: sub.id }, data: { previousEnd: original } });
    } else {
      passEnd = original;
    }
    if (passEnd) await tx.membershipSubscription.update({ where: { id: sub.id }, data: { paidThroughDate: passEnd, endDate: passEnd } });
  });

  void audit({
    organizationId: sub.member.organizationId,
    actorId: opts.actorId ?? undefined,
    actorRole: "ADMIN",
    action: "membership.visits-remove",
    entityType: "MembershipSubscription",
    entityId: sub.id,
    before: isPass ? { paidThroughDate: sub.paidThroughDate, endDate: sub.endDate } : undefined,
    after: isPass && passEnd ? { paidThroughDate: passEnd, endDate: passEnd } : undefined,
    metadata: { memberId: sub.memberId, plan: sub.plan.name, visits: grant.visits, reason: grant.reason, addedAt: grant.createdAt },
  });
  await refreshDoorAccess(sub.memberId);
  return getSubscriptionVisits(sub.id, now);
}
