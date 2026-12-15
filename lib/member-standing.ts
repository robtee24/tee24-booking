/**
 * Member or guest?
 *
 * A person who only buys a guest pass (The Gilmore day pass) is a guest: their
 * record has status VISITOR, which the admin lists as "Visitors" / "Guests" and
 * keeps out of the member counts. A person on a membership, including The
 * Gilmore Plus, is a member (ACTIVE). What decides it is the plan's category,
 * never its name, so "The Gilmore Plus" is a membership even though it shares a
 * name with the pass.
 *
 * Door access does not depend on this: it follows the live pass or membership.
 */

type PlanKind = { category?: string | null };

/** A pass bought for a visit, not a membership. Set per plan in Memberships → plan → Category "Visitor". */
export function isGuestPlan(plan: PlanKind | null | undefined): boolean {
  return plan?.category === "VISITOR";
}

/**
 * The same question when all we have is a plan name (a GymDesk import or
 * webhook): a "Gilmore" pass is a guest pass, "Gilmore Plus" is a membership.
 */
export function isGuestMembershipName(name: string | null | undefined): boolean {
  const n = (name ?? "").toLowerCase();
  return n.includes("gilmore") && !/gilmore\s*(plus|\+)/.test(n);
}

/** Subscription statuses that make someone a member right now when the plan is a membership. */
export const HELD_MEMBERSHIP_STATUSES = ["ACTIVE", "CANCEL_SCHEDULED", "FROZEN", "FREEZE_SCHEDULED", "COMP"] as const;

/**
 * A guest pass has just become active on this person's record.
 * Returns the status to move them to, or null to leave them as they are.
 */
export function statusWhenGuestPassStarts(current: string, holdsMembership: boolean): "VISITOR" | "ACTIVE" | null {
  if (holdsMembership) return current === "PENDING" ? "ACTIVE" : null; // a member who also bought a pass is still a member
  // New (PENDING), a former member back for a visit (CANCELLED), or wrongly marked a member (ACTIVE).
  if (current === "PENDING" || current === "CANCELLED" || current === "ACTIVE") return "VISITOR";
  return null;
}

/**
 * A pass or membership has just ended and the person holds no membership any more.
 * Returns the status to move them to, or null to leave them as they are.
 *
 * - They still hold a live guest pass: they are a guest (and must not be CANCELLED, which locks the door).
 * - What ended was a guest pass: a guest stays a guest; it never makes a "cancelled member".
 * - What ended was a membership: they are a cancelled member.
 */
export function statusWhenNoMembershipLeft(current: string, ended: { guestPlan: boolean }, liveGuestPass: boolean): "VISITOR" | "CANCELLED" | null {
  if (current === "MERGED") return null;
  if (liveGuestPass) return current === "VISITOR" ? null : "VISITOR";
  if (ended.guestPlan) return current === "ACTIVE" || current === "PENDING" ? "VISITOR" : null;
  return current === "CANCELLED" ? null : "CANCELLED";
}
