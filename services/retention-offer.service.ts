/**
 * The cancellation flow's stay-with-us offer (churn prevention).
 *
 * When a member asks to cancel they first say why, then are offered the
 * stay-with-us plan (a plan flagged `cancelOfferOnly`, e.g. The Gilmore Plus:
 * $25 a month with 1 visit, extra visits $25 each) instead of leaving.
 *
 *  - Accept: the move is scheduled for the next renewal, so they keep what
 *    they've paid for and nothing is charged today. Recurring billing applies it
 *    just before that period's invoice (`applyPendingChangeIfDue`). The plan is a
 *    flat price: no standing discount, guest or family add-on carries over.
 *  - Decline: the usual cancellation request goes to the team, with the reason
 *    and the fact that the offer was turned down.
 *
 * The offer is only made when it is a real step down for a member who manages
 * their own billing: ACTIVE monthly membership, not part of someone else's
 * family plan, no family members riding on theirs, auto-renew on, paying more
 * than the offer, and not already on (or scheduled for) the plan.
 */
import type { MembershipPlan, MembershipSubscription } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { adminNotify } from "@/lib/admin-notify";
import { adminRoutes } from "@/lib/admin/routes";
import { emitMemberEvent } from "@/lib/events";
import { isMigrationFrozen } from "@/lib/migration-freeze";
import { MEMBER_CANCEL_REASONS, parseMemberCancelReason, CancelReasonError, visitAllowanceLabel } from "@/lib/cancellation";
import { membershipDisplayName } from "@/lib/membership-pricing";
import { findRecurringDiscountsForMember, stackedDiscountCents } from "@/services/discount.service";
import { applySubscriptionChange } from "@/services/portal-membership.service";
import { PortalError, submitMembershipRequest } from "@/services/portal.service";

export type CancelOffer = {
  planId: string;
  name: string;
  description: string | null;
  priceCents: number;
  /** What the member pays per period today, after any standing discount. */
  currentPriceCents: number;
  billingCadence: string;
  visitsPerPeriod: number | null;
  visitPeriod: string;
  extraVisitCents: number | null;
  /** When the switch would happen (next renewal). null = straight away. */
  effectiveAt: string | null;
  /** Sales tax / card fee that is added on top, the same way as on the member's current membership. */
  feesNote: string | null;
};

type OfferMember = { locationId: string; organizationId: string | null; location: { taxRateBps: number; cardSurchargeBps: number } };

/** "Prices are before sales tax and the 3% card fee, the same as your current membership." */
export function feesNoteFor(location: { taxRateBps: number; cardSurchargeBps: number }, cardSurchargeExempt: boolean): string | null {
  const extras: string[] = [];
  if (location.taxRateBps > 0) extras.push("sales tax");
  if (location.cardSurchargeBps > 0 && !cardSurchargeExempt) extras.push(`the ${(location.cardSurchargeBps / 100).toFixed(2).replace(/\.?0+$/, "")}% card fee`);
  return extras.length ? `Prices are before ${extras.join(" and ")}, the same as your current membership.` : null;
}

export type CancelFlow = {
  reasons: readonly string[];
  membership: { subscriptionId: string; displayName: string; status: string; priceCents: number; billingCadence: string };
  /** A cancellation request is already with the team. */
  alreadyRequested: boolean;
  offer: CancelOffer | null;
};

export type AcceptedOffer = { applied: "scheduled" | "now"; planName: string; priceCents: number; effectiveAt: string | null };

type SubWithPlan = MembershipSubscription & { plan: MembershipPlan };

const LIVE = ["ACTIVE", "CANCEL_SCHEDULED", "FROZEN", "COMP", "PENDING", "FREEZE_SCHEDULED"];

async function loadSub(memberId: string): Promise<SubWithPlan | null> {
  return getPrisma().membershipSubscription.findFirst({ where: { memberId, status: { in: LIVE } }, include: { plan: true }, orderBy: { startDate: "desc" } });
}

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function per(cadence: string) {
  return cadence === "MONTHLY" ? "month" : cadence === "ANNUAL" || cadence === "YEARLY" ? "year" : cadence.toLowerCase();
}

/** "$25.00 a month with 1 visit a month included; extra visits $25.00 each". */
export function offerTerms(plan: Pick<MembershipPlan, "priceCents" | "billingCadence" | "visitsPerPeriod" | "visitPeriod" | "extraVisitCents">): string {
  const allowance = visitAllowanceLabel(plan.visitsPerPeriod, plan.visitPeriod);
  const parts = [`${money(plan.priceCents)} a ${per(plan.billingCadence)}${allowance ? ` with ${allowance} included` : ""}`];
  if (plan.extraVisitCents != null && plan.extraVisitCents > 0) parts.push(`extra visits ${money(plan.extraVisitCents)} each`);
  return parts.join("; ");
}

/** The stay-with-us plan sold at this member's location, if there is one. */
async function findOfferPlan(member: { locationId: string; organizationId: string | null }): Promise<MembershipPlan | null> {
  const plans = await getPrisma().membershipPlan.findMany({
    where: { archived: false, cancelOfferOnly: true, productType: "RECURRING", OR: [{ organizationId: member.organizationId }, { organizationId: null }] },
    orderBy: [{ sortOrder: "asc" }, { priceCents: "asc" }],
  });
  return plans.find((p) => !p.allowedLocations || p.allowedLocations.split(",").map((s) => s.trim()).includes(member.locationId)) ?? null;
}

/** What the member pays per period today (standing discounts applied). */
async function currentNetCents(sub: SubWithPlan): Promise<number> {
  const discounts = await findRecurringDiscountsForMember(sub.memberId, sub.planId);
  return Math.max(0, sub.priceCents - stackedDiscountCents(discounts, sub.priceCents));
}

/** The offer for this subscription, or null when it shouldn't be made. The same rules apply to members and staff. */
async function offerFor(sub: SubWithPlan, member: OfferMember): Promise<{ offer: CancelOffer; plan: MembershipPlan } | null> {
  if (isMigrationFrozen()) return null;
  if (sub.status !== "ACTIVE") return null;
  if (sub.plan.productType !== "RECURRING") return null;
  if (sub.billedToMemberId) return null; // on someone else's family plan
  if (sub.plan.cancelOfferOnly) return null; // already on it
  if (sub.autoRenew === false) return null;
  const plan = await findOfferPlan(member);
  if (!plan) return null;
  if (sub.pendingPlanId === plan.id) return null; // already scheduled
  const family = await getPrisma().membershipSubscription.count({ where: { familyOfSubscriptionId: sub.id, status: { in: ["PENDING", "ACTIVE", "CANCEL_SCHEDULED", "FROZEN"] } } });
  if (family > 0) return null;
  const current = await currentNetCents(sub);
  if (current <= plan.priceCents) return null; // not a saving
  const effectiveAt = sub.nextInvoiceDate ?? sub.paidThroughDate;
  return {
    plan,
    offer: {
      planId: plan.id,
      name: plan.name,
      description: plan.description,
      priceCents: plan.priceCents,
      currentPriceCents: current,
      billingCadence: plan.billingCadence,
      visitsPerPeriod: plan.visitsPerPeriod,
      visitPeriod: plan.visitPeriod,
      extraVisitCents: plan.extraVisitCents,
      effectiveAt: effectiveAt && effectiveAt.getTime() > Date.now() ? effectiveAt.toISOString() : null,
      feesNote: feesNoteFor(member.location, sub.cardSurchargeExempt),
    },
  };
}

async function loadMember(memberId: string) {
  const member = await getPrisma().member.findUnique({
    where: { id: memberId },
    select: { id: true, firstName: true, lastName: true, organizationId: true, locationId: true, location: { select: { slug: true, taxRateBps: true, cardSurchargeBps: true } } },
  });
  if (!member) throw new PortalError("Member not found", 404);
  return member;
}

/** Mark the member's open "Cancellation request" tasks done: the request has been dealt with. */
export async function closeCancellationTasks(memberId: string) {
  await getPrisma()
    .task.updateMany({ where: { memberId, status: { in: ["OPEN", "IN_PROGRESS"] }, title: { startsWith: "Cancellation request" } }, data: { status: "DONE", completedAt: new Date() } })
    .catch(() => undefined);
}

/** What the cancellation flow shows: the reasons to pick from and the offer, when there is one. */
export async function getCancelFlow(memberId: string): Promise<CancelFlow> {
  const member = await loadMember(memberId);
  const sub = await loadSub(memberId);
  if (!sub) throw new PortalError("You don't have an active membership");
  const found = await offerFor(sub, member);
  return {
    reasons: MEMBER_CANCEL_REASONS,
    membership: {
      subscriptionId: sub.id,
      displayName: membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType),
      status: sub.status,
      priceCents: found?.offer.currentPriceCents ?? (await currentNetCents(sub)),
      billingCadence: sub.billingCadence,
    },
    alreadyRequested: Boolean(sub.cancelRequestedAt && !sub.cancelledAt),
    offer: found?.offer ?? null,
  };
}

function reasonOrThrow(reason: unknown, details: unknown): string {
  try {
    return parseMemberCancelReason(reason, details);
  } catch (e) {
    if (e instanceof CancelReasonError) throw new PortalError(e.message);
    throw e;
  }
}

/**
 * Move the membership onto the stay-with-us plan instead of cancelling.
 * `by` is set when a team member applies it for the member from the admin.
 */
export async function acceptCancelOffer(memberId: string, input: { reason?: string | null; by?: { adminId: string; subscriptionId: string } }): Promise<AcceptedOffer> {
  const prisma = getPrisma();
  const member = await loadMember(memberId);
  const sub = input.by
    ? await prisma.membershipSubscription.findFirst({ where: { id: input.by.subscriptionId, memberId }, include: { plan: true } })
    : await loadSub(memberId);
  if (!sub) throw new PortalError("You don't have an active membership");
  const found = await offerFor(sub, member);
  if (!found) throw new PortalError("That offer isn't available for this membership", 409);
  const { plan, offer } = found;

  const now = new Date();
  const reason = input.reason?.trim() || sub.cancelRequestReason || null;
  const previous = membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType);
  const name = `${member.firstName} ${member.lastName}`.trim();
  const effectiveAt = offer.effectiveAt ? new Date(offer.effectiveAt) : null;
  // The offer answers the cancellation: any open request is closed.
  const outcome = { cancelOfferAt: now, cancelOfferOutcome: "ACCEPTED", cancelOfferReason: reason, cancelRequestedAt: null, cancelRequestReason: null };

  if (effectiveAt) {
    await prisma.membershipSubscription.update({
      where: { id: sub.id },
      data: { ...outcome, pendingPlanId: plan.id, pendingGuestCount: 0, pendingPriceCents: plan.priceCents, pendingChangeAt: effectiveAt },
    });
  } else {
    // Nothing paid ahead: switch now, and the next invoice is at the new price.
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data: outcome });
    await applySubscriptionChange(sub, plan, 0, plan.priceCents, 0, memberId);
  }

  await closeCancellationTasks(memberId);

  void audit({
    organizationId: member.organizationId,
    actorId: input.by?.adminId ?? memberId,
    actorRole: input.by ? "ADMIN" : "MEMBER",
    action: "membership.plan-change",
    entityType: "MembershipSubscription",
    entityId: sub.id,
    before: { planId: sub.planId, priceCents: sub.priceCents, guestCount: sub.guestCount },
    after: { planId: plan.id, priceCents: plan.priceCents, guestCount: 0 },
    metadata: { via: input.by ? "admin" : "portal", memberId, cancelOffer: "ACCEPTED", reason, scheduled: Boolean(effectiveAt), effectiveAt },
  });

  const due = (effectiveAt ?? now).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  void emitMemberEvent(effectiveAt ? "membership.downgrade-scheduled" : "membership.plan-changed", {
    memberId,
    locationId: member.locationId,
    organizationId: member.organizationId,
    actorAdminId: input.by?.adminId ?? null,
    refs: { subscriptionId: sub.id },
    vars: {
      planName: plan.name,
      previousPlan: previous,
      newPrice: offerTerms(plan),
      changeSummary: effectiveAt ? `You keep ${previous} through ${due}. Nothing is charged today.` : `You're now on ${plan.name}. No extra charge today.`,
      dueDate: due,
      amount: "",
    },
  });

  await adminNotify({
    organizationId: member.organizationId ?? undefined,
    locationId: member.locationId,
    kind: "membership.plan-change",
    severity: "INFO",
    title: `Stayed on ${plan.name} · ${name}`,
    body: `${name} ${input.by ? "was moved" : "chose to move"} from ${previous} to ${plan.name} (${money(plan.priceCents)}/${per(plan.billingCadence)}) instead of cancelling${effectiveAt ? `, starting ${due}` : ""}.${reason ? ` Reason for leaving: ${reason}` : ""}`,
    link: adminRoutes.loc.members.detailTab(member.location.slug, member.id, "memberships"),
    data: { memberId: member.id, subscriptionId: sub.id, reason, cancelOffer: "ACCEPTED" },
  }).catch(() => undefined);

  return { applied: effectiveAt ? "scheduled" : "now", planName: plan.name, priceCents: plan.priceCents, effectiveAt: effectiveAt?.toISOString() ?? null };
}

/**
 * Send the cancellation request to the team (the member said no to the offer, or
 * there was none to make). The reason is required.
 */
export async function requestCancellation(memberId: string, input: { reason: unknown; details?: unknown }): Promise<{ taskId: string; offerDeclined: boolean }> {
  const reason = reasonOrThrow(input.reason, input.details);
  const member = await loadMember(memberId);
  const sub = await loadSub(memberId);
  // Work out whether the offer was on the table before the request changes anything.
  const found = sub ? await offerFor(sub, member).catch(() => null) : null;
  const { taskId, subscriptionId } = await submitMembershipRequest(memberId, "cancel", { reason: found ? `${reason} (declined ${found.plan.name})` : reason });
  await getPrisma().membershipSubscription.update({
    where: { id: subscriptionId },
    data: found ? { cancelRequestReason: reason, cancelOfferAt: new Date(), cancelOfferOutcome: "DECLINED", cancelOfferReason: reason } : { cancelRequestReason: reason },
  });
  return { taskId, offerDeclined: Boolean(found) };
}

/** Admin: could this subscription be moved to the stay-with-us plan, and on what terms? */
export async function cancelOfferForSubscription(subscriptionId: string): Promise<CancelOffer | null> {
  const prisma = getPrisma();
  const sub = await prisma.membershipSubscription.findUnique({ where: { id: subscriptionId }, include: { plan: true } });
  if (!sub) return null;
  const member = await prisma.member.findUnique({ where: { id: sub.memberId }, select: { locationId: true, organizationId: true, location: { select: { taxRateBps: true, cardSurchargeBps: true } } } });
  if (!member) return null;
  return (await offerFor(sub, member))?.offer ?? null;
}
