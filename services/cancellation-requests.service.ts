/**
 * Cancellation requests for the admin (Organization → Cancellation Requests and
 * each location's Cancellation Requests tab).
 *
 * A request is a membership a member has asked to cancel: from the clubhouse
 * (reason → stay-with-us offer → request), from the Tee24 app, or because
 * auto-renew was switched off. It stays open until a team member cancels the
 * membership, moves the member onto the stay-with-us plan, or keeps them on
 * their plan.
 *
 *  - Open:     `cancelRequestedAt` set and the membership is neither cancelled
 *              nor scheduled to end.
 *  - Resolved: the last 90 days of requests that ended in a cancellation, plus
 *              members who stayed (took the offer themselves, or were kept or
 *              moved by a team member).
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { membershipDisplayName } from "@/lib/membership-pricing";
import { cancelOfferForSubscription, closeCancellationTasks } from "@/services/retention-offer.service";

export type CancellationOutcome =
  | { kind: "open" }
  | { kind: "ending"; endsAt: string | null }
  | { kind: "cancelled"; at: string | null }
  | { kind: "moved"; planName: string; effectiveAt: string | null }
  | { kind: "kept" };

export type CancellationRequestRow = {
  subscriptionId: string;
  memberId: string;
  memberName: string;
  email: string | null;
  phone: string | null;
  location: { id: string; slug: string; name: string };
  planName: string;
  priceCents: number;
  billingCadence: string;
  status: string;
  /** When the member asked (open and cancelled rows) or answered the offer (saved rows). */
  requestedAt: string | null;
  reason: string | null;
  /** The stay-with-us offer: ACCEPTED, DECLINED, KEPT (a team member kept them) or null when it wasn't shown. */
  offerOutcome: string | null;
  paidThroughDate: string | null;
  memberSince: string | null;
  autoRenewOff: boolean;
  outcome: CancellationOutcome;
  /** Open rows: the stay-with-us plan this member can be moved to, if any. */
  offer: { planName: string; priceCents: number; effectiveAt: string | null } | null;
};

const select = {
  id: true,
  memberId: true,
  status: true,
  priceCents: true,
  billingCadence: true,
  guestCount: true,
  autoRenew: true,
  planId: true,
  pendingPlanId: true,
  pendingChangeAt: true,
  planChangedAt: true,
  cancelRequestedAt: true,
  cancelRequestReason: true,
  cancelOfferAt: true,
  cancelOfferOutcome: true,
  cancelOfferReason: true,
  cancelScheduledFor: true,
  cancelledAt: true,
  endDate: true,
  paidThroughDate: true,
  plan: { select: { name: true, productType: true, cancelOfferOnly: true } },
  member: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, joinDate: true } },
  location: { select: { id: true, slug: true, name: true } },
} as const;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** How many requests are waiting, for the tab label and page header. */
export async function countOpenCancellationRequests(locationIds: string[]): Promise<number> {
  if (!locationIds.length) return 0;
  return getPrisma().membershipSubscription.count({ where: openWhere(locationIds) });
}

function openWhere(locationIds: string[]) {
  return { locationId: { in: locationIds }, cancelRequestedAt: { not: null }, cancelledAt: null, status: { notIn: ["CANCELLED", "CANCEL_SCHEDULED"] } };
}

export async function listCancellationRequests(locationIds: string[], view: "open" | "resolved"): Promise<CancellationRequestRow[]> {
  if (!locationIds.length) return [];
  const prisma = getPrisma();

  if (view === "open") {
    const subs = await prisma.membershipSubscription.findMany({ where: openWhere(locationIds), orderBy: { cancelRequestedAt: "asc" }, select, take: 500 });
    return Promise.all(
      subs.map(async (s) => {
        const offer = await cancelOfferForSubscription(s.id).catch(() => null);
        return {
          ...base(s),
          requestedAt: iso(s.cancelRequestedAt),
          reason: s.cancelRequestReason ?? (s.autoRenew === false ? "Auto-renew was switched off" : null),
          outcome: { kind: "open" } as const,
          offer: offer ? { planName: offer.name, priceCents: offer.priceCents, effectiveAt: offer.effectiveAt } : null,
        };
      }),
    );
  }

  const since = new Date(Date.now() - 90 * 86_400_000);
  const subs = await prisma.membershipSubscription.findMany({
    where: {
      locationId: { in: locationIds },
      OR: [
        { cancelRequestedAt: { gte: since }, status: { in: ["CANCELLED", "CANCEL_SCHEDULED"] } },
        { cancelOfferOutcome: { in: ["ACCEPTED", "KEPT"] }, cancelOfferAt: { gte: since } },
      ],
    },
    select,
    take: 500,
  });
  const pendingIds = [...new Set(subs.map((s) => s.pendingPlanId).filter((id): id is string => !!id))];
  const pendingPlans = pendingIds.length ? await prisma.membershipPlan.findMany({ where: { id: { in: pendingIds } }, select: { id: true, name: true, cancelOfferOnly: true } }) : [];
  const pendingById = new Map(pendingPlans.map((p) => [p.id, p]));

  const rows = subs.map((s): CancellationRequestRow => {
    const ended = s.status === "CANCELLED" || s.status === "CANCEL_SCHEDULED";
    const pending = s.pendingPlanId ? pendingById.get(s.pendingPlanId) : null;
    let outcome: CancellationOutcome;
    if (s.status === "CANCELLED") outcome = { kind: "cancelled", at: iso(s.cancelledAt ?? s.endDate) };
    else if (s.status === "CANCEL_SCHEDULED") outcome = { kind: "ending", endsAt: iso(s.cancelScheduledFor ?? s.endDate ?? s.paidThroughDate) };
    else if (s.cancelOfferOutcome === "ACCEPTED" && pending?.cancelOfferOnly) outcome = { kind: "moved", planName: pending.name, effectiveAt: iso(s.pendingChangeAt) };
    else if (s.cancelOfferOutcome === "ACCEPTED" && s.plan.cancelOfferOnly) outcome = { kind: "moved", planName: s.plan.name, effectiveAt: null };
    else outcome = { kind: "kept" };
    return {
      ...base(s),
      requestedAt: iso(ended ? s.cancelRequestedAt ?? s.cancelOfferAt : s.cancelOfferAt ?? s.cancelRequestedAt),
      reason: (ended ? s.cancelRequestReason ?? s.cancelOfferReason : s.cancelOfferReason ?? s.cancelRequestReason) ?? null,
      outcome,
      offer: null,
    };
  });
  return rows.sort((a, b) => (b.requestedAt ?? "").localeCompare(a.requestedAt ?? ""));
}

type Loaded = {
  id: string;
  memberId: string;
  status: string;
  priceCents: number;
  billingCadence: string;
  guestCount: number;
  autoRenew: boolean;
  cancelOfferOutcome: string | null;
  paidThroughDate: Date | null;
  plan: { name: string; productType: string };
  member: { id: string; firstName: string; lastName: string; email: string | null; phone: string | null; joinDate: Date | null };
  location: { id: string; slug: string; name: string };
};

function base(s: Loaded) {
  return {
    subscriptionId: s.id,
    memberId: s.memberId,
    memberName: `${s.member.firstName} ${s.member.lastName}`.trim(),
    email: s.member.email,
    phone: s.member.phone,
    location: s.location,
    planName: membershipDisplayName(s.plan.name, s.guestCount, s.plan.productType),
    priceCents: s.priceCents,
    billingCadence: s.billingCadence,
    status: s.status,
    offerOutcome: s.cancelOfferOutcome,
    paidThroughDate: iso(s.paidThroughDate),
    memberSince: iso(s.member.joinDate),
    autoRenewOff: s.autoRenew === false,
  };
}

/**
 * A team member talked the member into staying on their plan: close the request.
 * Auto-renew is switched back on if it was off, since they're keeping the membership.
 * Nothing is sent to the member.
 */
export async function keepMembership(subscriptionId: string, actorId?: string) {
  const prisma = getPrisma();
  const sub = await prisma.membershipSubscription.findUnique({ where: { id: subscriptionId }, include: { member: { select: { organizationId: true } } } });
  if (!sub) throw new Error("Subscription not found");
  if (!sub.cancelRequestedAt) throw new Error("There's no open cancellation request on this membership");
  if (sub.status === "CANCELLED" || sub.status === "CANCEL_SCHEDULED") throw new Error("This membership is already set to end. Undo the cancellation from the member's profile instead.");

  const updated = await prisma.membershipSubscription.update({
    where: { id: subscriptionId },
    data: {
      cancelRequestedAt: null,
      cancelRequestReason: null,
      cancelOfferAt: new Date(),
      cancelOfferOutcome: "KEPT",
      cancelOfferReason: sub.cancelRequestReason ?? sub.cancelOfferReason,
      autoRenew: true,
    },
  });
  await closeCancellationTasks(sub.memberId);
  void audit({
    organizationId: sub.member.organizationId,
    actorId,
    action: "membership.cancel-undo",
    entityType: "MembershipSubscription",
    entityId: subscriptionId,
    before: { cancelRequestedAt: sub.cancelRequestedAt, cancelRequestReason: sub.cancelRequestReason, autoRenew: sub.autoRenew },
    after: { cancelRequestedAt: null, autoRenew: true },
    metadata: { request: "kept", memberId: sub.memberId },
  });
  return updated;
}
