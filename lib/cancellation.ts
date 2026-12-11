/**
 * What a member is asked when they cancel (clubhouse portal). Pure, so the
 * browser and the server share the same list and the same validation.
 *
 * The flow: pick a reason → see the stay-with-us plan (when one is on offer) →
 * either switch to it or send the cancellation request to the team.
 */

/** Reasons a member picks from when cancelling. One is always required. */
export const MEMBER_CANCEL_REASONS = [
  "Too expensive",
  "Not using it enough",
  "Moving away",
  "Seasonal, I'll be back",
  "Injury or health",
  "Schedule changed",
  "Bays weren't available when I wanted",
  "Switching to another facility",
  "Something else",
] as const;

/** The reason that needs a written explanation. */
export const CANCEL_REASON_OTHER = "Something else";

export class CancelReasonError extends Error {}

/** Validate what a member picked and typed. Returns the reason as it is stored, or throws with a member-facing message. */
export function parseMemberCancelReason(reason: unknown, details: unknown): string {
  const picked = typeof reason === "string" ? reason.trim() : "";
  const extra = typeof details === "string" ? details.trim().slice(0, 500) : "";
  if (!picked) throw new CancelReasonError("Please choose a reason for cancelling.");
  if (!(MEMBER_CANCEL_REASONS as readonly string[]).includes(picked)) throw new CancelReasonError("Please choose one of the listed reasons.");
  if (picked === CANCEL_REASON_OTHER && extra.length < 3) throw new CancelReasonError("Please tell us a little about why you're cancelling.");
  return extra ? `${picked}: ${extra}` : picked;
}

/** How the stay-with-us offer ended. KEPT = a team member talked them into staying on their plan. */
export const CANCEL_OFFER_OUTCOMES = ["ACCEPTED", "DECLINED", "KEPT"] as const;
export type CancelOfferOutcome = (typeof CANCEL_OFFER_OUTCOMES)[number];

/** "1 visit a month" / "3 visits a week" for a plan's allowance; null when unlimited. */
export function visitAllowanceLabel(visitsPerPeriod: number | null | undefined, visitPeriod?: string | null): string | null {
  if (visitsPerPeriod == null) return null;
  const per = visitPeriod === "ROLLING_WEEK" ? "week" : "month";
  return `${visitsPerPeriod} visit${visitsPerPeriod === 1 ? "" : "s"} a ${per}`;
}
