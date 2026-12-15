/**
 * Keeps a person's record on the right side of member / guest as passes and
 * memberships start and end. The rules themselves are in lib/member-standing.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { HELD_MEMBERSHIP_STATUSES, isGuestPlan, statusWhenGuestPassStarts, statusWhenNoMembershipLeft } from "@/lib/member-standing";

/** Every status in which a pass or membership is not over yet (same list the cancellation code uses). */
const NOT_ENDED = ["ACTIVE", "CANCEL_SCHEDULED", "FROZEN", "FREEZE_SCHEDULED", "COMP", "PENDING"];
/** A pass the person can use today. */
const USABLE = ["ACTIVE", "CANCEL_SCHEDULED", "COMP"];

async function setStatus(memberId: string, from: string, to: string, why: string, actorId?: string | null) {
  await getPrisma().member.update({ where: { id: memberId }, data: { status: to } });
  void audit({ actorId: actorId ?? undefined, action: "member.status-change", entityType: "Member", entityId: memberId, before: { status: from }, after: { status: to }, metadata: { reason: why } });
}

/** True when the person holds a membership (not a guest pass) that is active, frozen or complimentary. */
export async function holdsMembership(memberId: string): Promise<boolean> {
  const n = await getPrisma().membershipSubscription.count({
    where: { memberId, status: { in: [...HELD_MEMBERSHIP_STATUSES] }, plan: { category: { not: "VISITOR" } } },
  });
  return n > 0;
}

/**
 * A guest pass (The Gilmore) has just become active for this person: they are a
 * guest unless they also hold a membership. Returns the status they end up with.
 */
export async function settleAfterGuestPassStarted(memberId: string, actorId?: string | null): Promise<string | null> {
  const member = await getPrisma().member.findUnique({ where: { id: memberId }, select: { status: true } });
  if (!member) return null;
  const next = statusWhenGuestPassStarts(member.status, await holdsMembership(memberId));
  if (!next || next === member.status) return member.status;
  await setStatus(memberId, member.status, next, next === "VISITOR" ? "guest pass, no membership" : "guest pass alongside a membership", actorId);
  return next;
}

/**
 * A pass or membership has just ended (cancelled, refunded or lapsed). If the
 * person still holds something else that is a membership, nothing changes.
 * Otherwise a member becomes a cancelled member and a guest stays a guest.
 * Returns the status they end up with.
 */
export async function settleAfterSubscriptionEnded(
  memberId: string,
  ended: { subscriptionId: string; plan: { category?: string | null } | null },
  actorId?: string | null,
): Promise<string | null> {
  const prisma = getPrisma();
  const [member, others] = await Promise.all([
    prisma.member.findUnique({ where: { id: memberId }, select: { status: true } }),
    prisma.membershipSubscription.findMany({
      where: { memberId, id: { not: ended.subscriptionId }, status: { in: NOT_ENDED } },
      select: { status: true, plan: { select: { category: true } } },
    }),
  ]);
  if (!member) return null;
  if (others.some((o) => !isGuestPlan(o.plan))) return member.status; // still has (or is starting) a membership
  const liveGuestPass = others.some((o) => USABLE.includes(o.status));
  if (others.length > 0 && !liveGuestPass) return member.status; // only an unpaid pass in progress: leave as is
  const next = statusWhenNoMembershipLeft(member.status, { guestPlan: isGuestPlan(ended.plan) }, liveGuestPass);
  if (!next || next === member.status) return member.status;
  await setStatus(memberId, member.status, next, next === "VISITOR" ? "guest pass ended or is all that is left" : "membership ended", actorId);
  return next;
}
