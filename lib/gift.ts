/**
 * Gift certificates: the rules that don't need the database.
 *
 * A gift is a membership for a number of months, or one day pass, bought for
 * someone else and redeemed by the mobile number it was bought for. What can be
 * given, what it costs, how it is described and when it ends are all decided
 * here so the gift page, the certificate, the signup form and the server agree.
 */
import { addMonths } from "date-fns";
import { guestCentsFor, isRecurringMembership, maxGuestsFor, membershipDisplayName, type GuestPlanFields } from "@/lib/membership-pricing";

/** How many months of membership can be given. */
export const GIFT_MONTH_OPTIONS = [1, 2, 3, 6, 12] as const;
/** A certificate can be redeemed for this long after it is bought. */
export const GIFT_VALID_YEARS = 5;

export type GiftKind = "MEMBERSHIP" | "DAY_PASS";

export type GiftPlanFields = GuestPlanFields & {
  billingCadence: string;
  archived?: boolean;
  cancelOfferOnly?: boolean;
  extraVisitCents?: number | null;
};

/** A monthly membership or a day pass: the two things that can be given. Null for anything else. */
export function giftKindOf(plan: Pick<GiftPlanFields, "billingCadence" | "productType">): GiftKind | null {
  if (plan.productType === "DAY_PASS") return "DAY_PASS";
  if (isRecurringMembership(plan.billingCadence, plan.productType) && String(plan.billingCadence).toUpperCase() === "MONTHLY") return "MEMBERSHIP";
  return null;
}

export function isGiftablePlan(plan: GiftPlanFields): boolean {
  // A plan that bills each extra visit can't be given: a gift promises the recipient is never charged.
  if ((plan.extraVisitCents ?? 0) > 0) return false;
  return !plan.archived && !plan.cancelOfferOnly && giftKindOf(plan) !== null;
}

/** The months asked for, when it is one of the choices offered. Null otherwise. */
export function validGiftMonths(raw: unknown): number | null {
  const n = Math.round(Number(raw));
  return (GIFT_MONTH_OPTIONS as readonly number[]).includes(n) ? n : null;
}

/** A discount as a gift needs it: a percentage or a fixed amount off each month. */
export type GiftDiscountFields = { type: string; value: number };

/**
 * Which of the signup form's promotions can also go on a gift: a standing rate (it comes off every
 * payment) with no minimum term, such as the first responder and senior rate. A first-month offer is
 * for someone joining and paying monthly; a gift is paid for up front.
 */
export function isGiftDiscount(d: { scope: string; commitmentMonths?: number | null }): boolean {
  return d.scope === "FOREVER" && !d.commitmentMonths;
}

/** What a discount takes off one month (or one pass): the same sum as on a signup, never more than the price. */
export function giftDiscountCents(d: GiftDiscountFields | null | undefined, unitCents: number): number {
  if (!d || unitCents <= 0) return 0;
  if (d.type === "PERCENT") return Math.min(unitCents, Math.round((unitCents * Math.min(100, Math.max(0, d.value))) / 100));
  return Math.min(unitCents, Math.max(0, d.value));
}

/** "25% off" / "$20.00 off" */
export function giftDiscountAmountLabel(d: GiftDiscountFields): string {
  return d.type === "PERCENT" ? `${d.value}% off` : `$${(d.value / 100).toFixed(2)} off`;
}

export type GiftTotals = {
  /** One month (or one pass) with its guests, before any discount and before tax. */
  unitCents: number;
  guestCents: number;
  /** Months for a membership, 1 for a day pass. */
  quantity: number;
  /** What the discount takes off in total (every month). 0 without one. */
  discountCents: number;
  /** What is paid before tax: every month after the discount. */
  subtotalCents: number;
  taxCents: number;
  surchargeCents: number;
  totalCents: number;
};

const bps = (cents: number, rate: number) => Math.round((cents * Math.max(0, rate)) / 10_000);

/**
 * What the buyer pays: the same price the recipient would pay signing up themselves
 * (plan + guests, each month, less a discount they qualify for), with the club's sales
 * tax and card surcharge.
 */
export function giftTotals(opts: {
  plan: GiftPlanFields;
  /** The plan's price at this club (location override applied). */
  priceCents: number;
  guestCount: number;
  months: number | null;
  taxRateBps: number;
  cardSurchargeBps: number;
  /** A discount the recipient qualifies for. It comes off every month, as it would on their own membership. */
  discount?: GiftDiscountFields | null;
}): GiftTotals {
  const kind = giftKindOf(opts.plan);
  const guests = Math.max(0, Math.min(Math.floor(opts.guestCount) || 0, maxGuestsFor(opts.plan)));
  const guestCents = guestCentsFor(opts.plan, guests);
  const unitCents = Math.max(0, opts.priceCents) + guestCents;
  const quantity = kind === "MEMBERSHIP" ? Math.max(1, opts.months ?? 1) : 1;
  const eachOffCents = giftDiscountCents(opts.discount, unitCents);
  const discountCents = eachOffCents * quantity;
  const subtotalCents = (unitCents - eachOffCents) * quantity;
  const taxCents = bps(subtotalCents, opts.taxRateBps);
  const surchargeCents = bps(subtotalCents + taxCents, opts.cardSurchargeBps);
  return { unitCents, guestCents, quantity, discountCents, subtotalCents, taxCents, surchargeCents, totalCents: subtotalCents + taxCents + surchargeCents };
}

export type GiftDescribed = { planName: string; productType: string; guestCount: number; months: number | null };

/** "The Tin Cup + Guest" */
export function giftProductName(g: GiftDescribed): string {
  return membershipDisplayName(g.planName, g.guestCount, "RECURRING");
}

/** "2-month membership" / "Day pass" */
export function giftDurationLabel(g: Pick<GiftDescribed, "productType" | "months">): string {
  if (g.productType === "DAY_PASS") return "Day pass";
  const m = g.months ?? 1;
  return m === 12 ? "1-year membership" : `${m}-month membership`;
}

/** "2 months of The Tin Cup + Guest" / "A day pass (The Gilmore) for you and 2 guests" */
export function giftSummary(g: GiftDescribed): string {
  if (g.productType === "DAY_PASS") {
    const who = g.guestCount > 0 ? ` for you and ${g.guestCount === 1 ? "a guest" : `${g.guestCount} guests`}` : "";
    return `A day pass (${g.planName})${who}`;
  }
  const m = g.months ?? 1;
  return `${m === 12 ? "1 year" : m === 1 ? "1 month" : `${m} months`} of ${giftProductName(g)}`;
}

/** The day a gifted membership runs out: the same day of the month, `months` later. */
export function giftMembershipEnd(start: Date, months: number): Date {
  return addMonths(start, Math.max(1, months));
}

export function giftExpiry(purchasedAt: Date): Date {
  const d = new Date(purchasedAt);
  d.setFullYear(d.getFullYear() + GIFT_VALID_YEARS);
  return d;
}

/** "GC-1042" */
export function certificateNumber(n: number): string {
  return `GC-${n}`;
}

/** "(502) 555-0142" from any stored form of a US number; the input back when it isn't one. */
export function formatUsPhone(raw: string | null | undefined): string {
  const d = String(raw ?? "").replace(/\D/g, "").slice(-10);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(raw ?? "");
}

/** "ending in 0142": enough for the recipient to know which of their numbers, without printing it in full. */
export function phoneEnding(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/\D/g, "").slice(-4);
}

/** Whether a certificate can still be redeemed. */
export function giftRedeemable(g: { status: string; expiresAt: Date | null }, now = new Date()): boolean {
  return g.status === "PAID" && (!g.expiresAt || g.expiresAt.getTime() > now.getTime());
}

/** Three short selling points for the certificate and the gift page, e.g. ["24/7", "facility access"]. */
export function giftHighlights(g: GiftDescribed & { visitsPerPeriod?: number | null }): Array<[string, string]> {
  const guests: [string, string] | null = g.guestCount > 0 ? [`+${g.guestCount}`, g.productType === "DAY_PASS" ? (g.guestCount === 1 ? "guest included" : "guests included") : g.guestCount === 1 ? "guest each visit" : "guests each visit"] : null;
  if (g.productType === "DAY_PASS") {
    return [["24 hours", "of play"], ["24/7", "facility access"], guests ?? ["Any day", "you choose"]];
  }
  const visits: [string, string] = g.visitsPerPeriod ? [String(g.visitsPerPeriod), g.visitsPerPeriod === 1 ? "visit every month" : "visits every month"] : ["Unlimited", "visits"];
  return [["24/7", "facility access"], visits, guests ?? ["$0", "due at signup"]];
}

// ---------------------------------------------------------------------------
// A gift for someone who is already a member
// ---------------------------------------------------------------------------
// They don't need a second membership, so the gift's value (what was paid for it before tax) goes on
// their account and comes off their upcoming membership payments until it is used up.

/** How far a gift balance goes at the member's current price: payments covered in full, then part of the next. */
export function giftCreditCoverage(creditCents: number, perPaymentCents: number): { fullPayments: number; partCents: number } {
  const credit = Math.max(0, Math.floor(creditCents));
  const each = Math.max(0, Math.floor(perPaymentCents));
  if (each <= 0) return { fullPayments: 0, partCents: 0 };
  return { fullPayments: Math.floor(credit / each), partCents: credit % each };
}

/** "your next 2 payments in full, and $50.00 of the one after" */
export function giftCoverageLabel(c: { fullPayments: number; partCents: number }): string {
  const part = `$${(c.partCents / 100).toFixed(2)}`;
  if (c.fullPayments <= 0) return c.partCents > 0 ? `${part} of your next payment` : "";
  const full = c.fullPayments === 1 ? "your next payment in full" : `your next ${c.fullPayments} payments in full`;
  return c.partCents > 0 ? `${full}, and ${part} of the one after` : full;
}

/** Take up to `upToCents` from the gift balances given, in the order given (oldest first). */
export function drawGiftCredit<T extends { id: string; creditCents: number }>(balances: T[], upToCents: number): Array<{ gift: T; cents: number }> {
  let left = Math.max(0, Math.floor(upToCents));
  const out: Array<{ gift: T; cents: number }> = [];
  for (const g of balances) {
    if (left <= 0) break;
    const cents = Math.min(left, Math.max(0, g.creditCents));
    if (cents <= 0) continue;
    out.push({ gift: g, cents });
    left -= cents;
  }
  return out;
}
