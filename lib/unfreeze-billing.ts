/**
 * What taking a membership off a freeze does to its billing. Pure: no database
 * or server imports, so all of it can be unit tested.
 *
 * The rule: a membership that comes off a freeze is billed that day for a full
 * period at its usual rate (the same invoice a renewal would be: ongoing
 * discounts, family members, tax), and that day becomes its renewal date.
 * Nothing is prorated, and it does not wait for the old renewal date.
 *
 * Unfrozen by a team member, the card is charged there and then. A freeze that
 * ends on its own date ends just after midnight, so the charge waits for that
 * morning's billing run: nobody is charged in the middle of the night.
 */
import { BILLING_TIME_ZONE } from "@/lib/billing-clock";
import { isRecurringMembership } from "@/lib/membership-pricing";

/**
 * The day a membership unfrozen at `now` is billed for: today at the club.
 * Billing days are kept as UTC days (Dec 28 is 2026-12-28T00:00Z), so a
 * membership unfrozen at 8 PM Eastern on the 28th renews on the 28th, not on
 * the 29th that it already is in UTC.
 *
 * Never later than the UTC day: a day that has not started in UTC would not be
 * charged until it had.
 */
export function unfreezeBillingDay(now: Date, timeZone: string | null | undefined): Date {
  const ymdIn = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  let ymd: string;
  try {
    ymd = ymdIn(timeZone || BILLING_TIME_ZONE);
  } catch {
    ymd = ymdIn(BILLING_TIME_ZONE);
  }
  const clubDay = new Date(`${ymd}T00:00:00Z`);
  const utcDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return clubDay.getTime() < utcDay.getTime() ? clubDay : utcDay;
}

/**
 * Whether coming off a freeze starts a new billing period. Only a membership
 * that renews, and that is billed on its own account: a family member's dues are
 * on the account holder's invoice and keep the holder's renewal date.
 */
export function billsOnUnfreeze(sub: {
  billingCadence: string | null;
  familyOfSubscriptionId: string | null;
  billedToMemberId: string | null;
  plan: { productType: string | null };
}): boolean {
  if (sub.familyOfSubscriptionId && sub.billedToMemberId) return false;
  return isRecurringMembership(sub.billingCadence, sub.plan.productType);
}
