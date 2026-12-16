/**
 * A membership added by a team member (admin → member → Memberships → Add membership).
 *
 * Adding one bills its first period, like a signup does. The team member picks
 * how that first payment is handled:
 *
 *  - "charge":  the invoice is charged to the card on file straight away.
 *  - "invoice": the invoice is created and left open. It is collected when a
 *               card is added (with "charge the unpaid balance" ticked), marked
 *               paid from the Payments tab, or tried on the card on file by the
 *               hourly collection job once it is a day old.
 *  - "none":    nothing is billed for the first period (they paid another way,
 *               or it is being given to them). Billing starts one period later.
 *
 * Discounts work as they do on a switch (lib/switch-discounts.ts): "signup"
 * ones come off the first invoice only, "ongoing" ones off every invoice.
 */
import { parseSwitchDiscounts, splitDiscountCents, type SwitchDiscountInput, type SwitchDiscountTerms } from "@/lib/switch-discounts";

export type FirstPayment = "charge" | "invoice" | "none";

export const FIRST_PAYMENTS: readonly FirstPayment[] = ["charge", "invoice", "none"];

/** Read the first-payment choice sent with a request. Left out: nothing is billed (how this worked before the choice existed). */
export function parseFirstPayment(raw: unknown): FirstPayment {
  if (raw == null || raw === "") return "none";
  if (raw === "charge" || raw === "invoice" || raw === "none") return raw;
  throw new Error("Choose how the first payment is handled");
}

/** The "Add membership" form as sent by the admin. */
export type AddMembershipForm = {
  planId: string;
  startDate?: Date;
  guestCount: number;
  /** A price per period typed in by the team member, in place of plan + guests. */
  priceOverrideCents: number | null;
  comp: boolean;
  /** Start the membership (and door access) now rather than when the first invoice is paid. */
  activate: boolean;
  discounts: SwitchDiscountInput[];
  firstPayment: FirstPayment;
};

/** Read the form sent with a request. Anything malformed is refused rather than guessed at. */
export function readAddMembershipBody(body: Record<string, unknown>): AddMembershipForm {
  if (!body.planId) throw new Error("Choose a plan");
  const guestCount = body.guestCount === undefined || body.guestCount === null || body.guestCount === "" ? 0 : Number(body.guestCount);
  if (!Number.isInteger(guestCount) || guestCount < 0) throw new Error("Guests must be a whole number");
  let priceOverrideCents: number | null = null;
  if (body.priceOverrideCents != null && body.priceOverrideCents !== "") {
    const cents = Math.round(Number(body.priceOverrideCents));
    if (!Number.isFinite(cents) || cents < 0) throw new Error("The price override must be zero or more");
    priceOverrideCents = cents;
  }
  let startDate: Date | undefined;
  if (body.startDate != null && body.startDate !== "") {
    const d = new Date(String(body.startDate));
    if (Number.isNaN(d.getTime())) throw new Error("The start date could not be read");
    startDate = d;
  }
  return {
    planId: String(body.planId),
    startDate,
    guestCount,
    priceOverrideCents,
    comp: !!body.comp,
    activate: body.activate !== false,
    discounts: parseSwitchDiscounts(body.discounts),
    firstPayment: parseFirstPayment(body.firstPayment),
  };
}

export type FirstInvoiceMath = {
  /** The price per period before any discount (plan + guests, or the price typed in). */
  priceCents: number;
  /** What each ongoing discount takes off every period, in the order given. */
  ongoingSplit: number[];
  ongoingCents: number;
  /** What each signup discount takes off the first invoice, in the order given. */
  signupSplit: number[];
  signupCents: number;
  /** The first invoice. */
  first: { subtotalCents: number; discountCents: number; taxCents: number; surchargeCents: number; totalCents: number };
  /** Every invoice after it. */
  renewal: { discountCents: number; taxCents: number; surchargeCents: number; totalCents: number };
};

function bps(cents: number, rate: number): number {
  if (!rate || rate <= 0 || cents <= 0) return 0;
  return Math.round((cents * rate) / 10_000);
}

function totals(subtotalCents: number, discountCents: number, taxRateBps: number, surchargeBps: number, applySurcharge: boolean) {
  const taxable = Math.max(0, subtotalCents - discountCents);
  const taxCents = bps(taxable, taxRateBps);
  const surchargeCents = applySurcharge ? bps(taxable + taxCents, surchargeBps) : 0;
  return { discountCents: subtotalCents - taxable, taxCents, surchargeCents, totalCents: taxable + taxCents + surchargeCents };
}

/**
 * What the first invoice and the renewals after it come to.
 *
 * Ongoing discounts are each worked out on the full price and together capped
 * at it, exactly as renewals do. Signup discounts then come off what is left,
 * each worked out on that amount and together capped at it. Tax and the card
 * fee follow, the same way every other invoice is totalled (billing.service).
 */
export function priceFirstInvoice(opts: {
  priceCents: number;
  ongoing: SwitchDiscountTerms[];
  signup: SwitchDiscountTerms[];
  taxRateBps: number;
  surchargeBps: number;
  applySurcharge: boolean;
}): FirstInvoiceMath {
  const priceCents = Math.max(0, Math.round(opts.priceCents));
  const ongoingSplit = splitDiscountCents(opts.ongoing, priceCents);
  const ongoingCents = ongoingSplit.reduce((a, b) => a + b, 0);
  const signupSplit = splitDiscountCents(opts.signup, priceCents - ongoingCents);
  const signupCents = signupSplit.reduce((a, b) => a + b, 0);
  const first = totals(priceCents, ongoingCents + signupCents, opts.taxRateBps, opts.surchargeBps, opts.applySurcharge);
  const renewal = totals(priceCents, ongoingCents, opts.taxRateBps, opts.surchargeBps, opts.applySurcharge);
  return { priceCents, ongoingSplit, ongoingCents, signupSplit, signupCents, first: { subtotalCents: priceCents, ...first }, renewal };
}
