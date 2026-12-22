import { describe, expect, it } from "vitest";
import {
  certificateNumber,
  drawGiftCredit,
  giftCoverageLabel,
  giftCreditCoverage,
  giftDiscountAmountLabel,
  giftDiscountCents,
  formatUsPhone,
  giftDurationLabel,
  giftExpiry,
  giftHighlights,
  giftKindOf,
  giftMembershipEnd,
  giftProductName,
  giftRedeemable,
  giftSummary,
  giftTotals,
  isGiftDiscount,
  isGiftablePlan,
  phoneEnding,
  validGiftMonths,
} from "@/lib/gift";
import { isRecurringMembership } from "@/lib/membership-pricing";
import { declineMessage } from "@/services/gift.service";

const tinCup = { productType: "RECURRING", billingCadence: "MONTHLY", guestAddonCents: 2500, maxGuests: 1, dayPassGuestPricing: null };
const dayPass = { productType: "DAY_PASS", billingCadence: "ONE_OFF", guestAddonCents: null, maxGuests: 3, dayPassGuestPricing: [1500, 1000, 500] };

describe("what can be given", () => {
  it("is a monthly membership or a day pass, and nothing else", () => {
    expect(giftKindOf(tinCup)).toBe("MEMBERSHIP");
    expect(giftKindOf(dayPass)).toBe("DAY_PASS");
    expect(giftKindOf({ productType: "RECURRING", billingCadence: "ANNUAL" })).toBeNull();
    expect(giftKindOf({ productType: "PUNCH_CARD", billingCadence: "ONE_OFF" })).toBeNull();
    expect(giftKindOf({ productType: "COMP", billingCadence: "MONTHLY" })).toBeNull();
  });

  it("leaves out plans that are archived or only offered to people cancelling", () => {
    expect(isGiftablePlan(tinCup)).toBe(true);
    expect(isGiftablePlan({ ...tinCup, archived: true })).toBe(false);
    expect(isGiftablePlan({ ...tinCup, cancelOfferOnly: true })).toBe(false);
    // A plan that bills each extra visit to a card can't be given: a gifted member has no card on file.
    expect(isGiftablePlan({ ...tinCup, extraVisitCents: 1500 })).toBe(false);
    expect(isGiftablePlan({ ...tinCup, extraVisitCents: 0 })).toBe(true);
  });

  it("only takes the lengths on offer", () => {
    expect([1, 2, 3, 6, 12].map(validGiftMonths)).toEqual([1, 2, 3, 6, 12]);
    expect(validGiftMonths("6")).toBe(6);
    expect(validGiftMonths(4)).toBeNull();
    expect(validGiftMonths(0)).toBeNull();
    expect(validGiftMonths(-2)).toBeNull();
    expect(validGiftMonths(1200)).toBeNull();
    expect(validGiftMonths("lots")).toBeNull();
    expect(validGiftMonths(null)).toBeNull();
  });
});

describe("a discount the recipient qualifies for", () => {
  const service25 = { type: "PERCENT", value: 25 };

  it("comes off every month, before tax and the card surcharge", () => {
    // 3 months of The Tin Cup in Louisville (6% sales tax): $75 a month instead of $100.
    const t = giftTotals({ plan: tinCup, priceCents: 10000, guestCount: 0, months: 3, taxRateBps: 600, cardSurchargeBps: 0, discount: service25 });
    expect(t).toEqual({ unitCents: 10000, guestCents: 0, quantity: 3, discountCents: 7500, subtotalCents: 22500, taxCents: 1350, surchargeCents: 0, totalCents: 23850 });
    // Clarksville: no sales tax, 3% card surcharge.
    const c = giftTotals({ plan: tinCup, priceCents: 10000, guestCount: 0, months: 1, taxRateBps: 0, cardSurchargeBps: 300, discount: service25 });
    expect(c).toMatchObject({ discountCents: 2500, subtotalCents: 7500, surchargeCents: 225, totalCents: 7725 });
  });

  it("is worked out on the price with the guest add-on, as it is on a signup", () => {
    const t = giftTotals({ plan: tinCup, priceCents: 10000, guestCount: 1, months: 2, taxRateBps: 0, cardSurchargeBps: 0, discount: service25 });
    // 25% of $125 is $31.25 a month: $62.50 off two months.
    expect(t).toMatchObject({ unitCents: 12500, discountCents: 6250, subtotalCents: 18750, totalCents: 18750 });
  });

  it("rounds each month the way a monthly payment would be rounded", () => {
    // 25% of $59.99 is $14.9975: $15.00 off each month, so exactly 6 x $44.99.
    const t = giftTotals({ plan: { ...tinCup, guestAddonCents: null }, priceCents: 5999, guestCount: 0, months: 6, taxRateBps: 0, cardSurchargeBps: 0, discount: service25 });
    expect(t.discountCents).toBe(1500 * 6);
    expect(t.subtotalCents).toBe(4499 * 6);
  });

  it("can be a fixed amount, and never takes more than the price", () => {
    expect(giftDiscountCents({ type: "FIXED", value: 2000 }, 10000)).toBe(2000);
    expect(giftDiscountCents({ type: "FIXED", value: 20000 }, 10000)).toBe(10000);
    expect(giftDiscountCents({ type: "PERCENT", value: 150 }, 10000)).toBe(10000);
    expect(giftDiscountCents({ type: "PERCENT", value: -5 }, 10000)).toBe(0);
    expect(giftDiscountCents(null, 10000)).toBe(0);
    expect(giftDiscountCents(service25, 0)).toBe(0);
  });

  it("changes nothing when there is none", () => {
    const opts = { plan: tinCup, priceCents: 10000, guestCount: 1, months: 6, taxRateBps: 600, cardSurchargeBps: 300 };
    expect(giftTotals({ ...opts, discount: null })).toEqual(giftTotals(opts));
  });

  it("is only a standing rate with no minimum term", () => {
    // The first responder / senior rate: every payment, no commitment.
    expect(isGiftDiscount({ scope: "FOREVER", commitmentMonths: null })).toBe(true);
    expect(isGiftDiscount({ scope: "FOREVER" })).toBe(true);
    // "First month half off, 2-month minimum" is for someone joining and paying monthly.
    expect(isGiftDiscount({ scope: "ONE_TIME", commitmentMonths: 2 })).toBe(false);
    expect(isGiftDiscount({ scope: "ONE_TIME", commitmentMonths: null })).toBe(false);
    expect(isGiftDiscount({ scope: "RECURRING", commitmentMonths: null })).toBe(false);
    expect(isGiftDiscount({ scope: "FOREVER", commitmentMonths: 3 })).toBe(false);
  });

  it("is named by what it takes off", () => {
    expect(giftDiscountAmountLabel(service25)).toBe("25% off");
    expect(giftDiscountAmountLabel({ type: "FIXED", value: 2000 })).toBe("$20.00 off");
  });
});

describe("what the buyer pays", () => {
  it("is the monthly price with guests, for every month, plus sales tax", () => {
    const t = giftTotals({ plan: tinCup, priceCents: 10000, guestCount: 1, months: 2, taxRateBps: 600, cardSurchargeBps: 0 });
    expect(t).toEqual({ unitCents: 12500, guestCents: 2500, quantity: 2, discountCents: 0, subtotalCents: 25000, taxCents: 1500, surchargeCents: 0, totalCents: 26500 });
  });

  it("adds the card surcharge on top of the taxed amount", () => {
    const t = giftTotals({ plan: tinCup, priceCents: 10000, guestCount: 0, months: 3, taxRateBps: 600, cardSurchargeBps: 300 });
    expect(t.subtotalCents).toBe(30000);
    expect(t.taxCents).toBe(1800);
    expect(t.surchargeCents).toBe(954);
    expect(t.totalCents).toBe(32754);
  });

  it("charges a day pass once whatever months are sent, with its own guest prices", () => {
    const t = giftTotals({ plan: dayPass, priceCents: 5000, guestCount: 2, months: 12, taxRateBps: 0, cardSurchargeBps: 0 });
    expect(t).toMatchObject({ unitCents: 7500, guestCents: 2500, quantity: 1, subtotalCents: 7500, totalCents: 7500 });
  });

  it("never sells more guests than the plan allows, or a negative number", () => {
    expect(giftTotals({ plan: tinCup, priceCents: 10000, guestCount: 9, months: 1, taxRateBps: 0, cardSurchargeBps: 0 }).unitCents).toBe(12500);
    expect(giftTotals({ plan: tinCup, priceCents: 10000, guestCount: -3, months: 1, taxRateBps: 0, cardSurchargeBps: 0 }).unitCents).toBe(10000);
    expect(giftTotals({ plan: { ...tinCup, guestAddonCents: null }, priceCents: 10000, guestCount: 1, months: 1, taxRateBps: 0, cardSurchargeBps: 0 }).unitCents).toBe(10000);
  });

  it("treats a missing length as one month", () => {
    expect(giftTotals({ plan: tinCup, priceCents: 6000, guestCount: 0, months: null, taxRateBps: 0, cardSurchargeBps: 0 }).totalCents).toBe(6000);
  });
});

describe("how a gift is described", () => {
  const g = { planName: "The Tin Cup", productType: "RECURRING", guestCount: 1, months: 2 };
  it("names the membership with its guest", () => {
    expect(giftProductName(g)).toBe("The Tin Cup + Guest");
    expect(giftSummary(g)).toBe("2 months of The Tin Cup + Guest");
    expect(giftSummary({ ...g, guestCount: 0, months: 1 })).toBe("1 month of The Tin Cup");
    expect(giftSummary({ ...g, guestCount: 0, months: 12 })).toBe("1 year of The Tin Cup");
  });
  it("names the length", () => {
    expect(giftDurationLabel(g)).toBe("2-month membership");
    expect(giftDurationLabel({ productType: "RECURRING", months: 12 })).toBe("1-year membership");
    expect(giftDurationLabel({ productType: "DAY_PASS", months: null })).toBe("Day pass");
  });
  it("describes a day pass and who it covers", () => {
    const p = { planName: "The Gilmore", productType: "DAY_PASS", months: null };
    expect(giftSummary({ ...p, guestCount: 0 })).toBe("A day pass (The Gilmore)");
    expect(giftSummary({ ...p, guestCount: 1 })).toBe("A day pass (The Gilmore) for you and a guest");
    expect(giftSummary({ ...p, guestCount: 3 })).toBe("A day pass (The Gilmore) for you and 3 guests");
  });
  it("always gives three highlights", () => {
    expect(giftHighlights({ ...g, visitsPerPeriod: null })).toHaveLength(3);
    expect(giftHighlights({ ...g, guestCount: 0, visitsPerPeriod: 3 })[1]).toEqual(["3", "visits every month"]);
    expect(giftHighlights({ planName: "The Gilmore", productType: "DAY_PASS", guestCount: 0, months: null })).toHaveLength(3);
  });
  it("numbers certificates and formats phone numbers", () => {
    expect(certificateNumber(1042)).toBe("GC-1042");
    expect(formatUsPhone("+15025550142")).toBe("(502) 555-0142");
    expect(formatUsPhone("502.555.0142")).toBe("(502) 555-0142");
    expect(formatUsPhone("12345")).toBe("12345");
    expect(phoneEnding("+15025550142")).toBe("0142");
  });
});

describe("when a gift ends", () => {
  it("runs to the same day of the month, that many months later", () => {
    expect(giftMembershipEnd(new Date(2026, 11, 18, 15, 30), 2)).toEqual(new Date(2027, 1, 18, 15, 30));
    expect(giftMembershipEnd(new Date(2026, 0, 5), 12)).toEqual(new Date(2027, 0, 5));
  });
  it("stops at the end of a shorter month", () => {
    expect(giftMembershipEnd(new Date(2027, 0, 31), 1)).toEqual(new Date(2027, 1, 28));
  });
  it("can be redeemed for five years, and only while it is paid and unused", () => {
    const bought = new Date(2026, 11, 18);
    const expires = giftExpiry(bought);
    expect(expires).toEqual(new Date(2031, 11, 18));
    expect(giftRedeemable({ status: "PAID", expiresAt: expires }, new Date(2031, 11, 17))).toBe(true);
    expect(giftRedeemable({ status: "PAID", expiresAt: expires }, new Date(2031, 11, 19))).toBe(false);
    expect(giftRedeemable({ status: "PAID", expiresAt: null })).toBe(true);
    for (const status of ["PENDING", "REDEEMED", "REFUNDED", "VOID"]) expect(giftRedeemable({ status, expiresAt: null })).toBe(false);
  });
  it("is set up as a membership that does not renew", () => {
    // The signup route starts a gifted membership with a one-off cadence on the monthly plan.
    expect(isRecurringMembership("ONE_OFF", "RECURRING")).toBe(false);
    expect(isRecurringMembership("MONTHLY", "RECURRING")).toBe(true);
  });
});

describe("when the card doesn't go through", () => {
  it("says why in plain words and that nothing was charged", () => {
    const generic = declineMessage("[square] /v2/payments failed (402) GENERIC_DECLINE: Authorization error: 'GENERIC_DECLINE'");
    expect(generic).toBe("Your bank declined the payment. You have not been charged. Check the card details or try another card.");
    expect(declineMessage("... CVV_FAILURE ...")).toMatch(/^The security code/);
    expect(declineMessage("... INSUFFICIENT_FUNDS ...")).toMatch(/^Your bank said there isn't enough money/);
    expect(declineMessage("fetch failed")).toMatch(/^The payment didn't go through\. You have not been charged\./);
    for (const m of [generic, declineMessage("fetch failed")]) expect(m).not.toMatch(/square|\/v2|402|GENERIC/i);
  });
});

describe("a gift put toward a membership the recipient already has", () => {
  it("says how many payments the gift covers at their current price", () => {
    // 3 months of a $100 plan, for someone paying $100 a month.
    expect(giftCreditCoverage(30000, 10000)).toEqual({ fullPayments: 3, partCents: 0 });
    // The same gift for someone on a $125 plan: two payments and $50 of the third.
    expect(giftCreditCoverage(30000, 12500)).toEqual({ fullPayments: 2, partCents: 5000 });
    // Smaller than one payment.
    expect(giftCreditCoverage(4500, 10000)).toEqual({ fullPayments: 0, partCents: 4500 });
    // Nothing to pay per month (shouldn't happen): no promise is made.
    expect(giftCreditCoverage(30000, 0)).toEqual({ fullPayments: 0, partCents: 0 });
  });

  it("puts that in plain words", () => {
    expect(giftCoverageLabel({ fullPayments: 3, partCents: 0 })).toBe("your next 3 payments in full");
    expect(giftCoverageLabel({ fullPayments: 1, partCents: 0 })).toBe("your next payment in full");
    expect(giftCoverageLabel({ fullPayments: 2, partCents: 5000 })).toBe("your next 2 payments in full, and $50.00 of the one after");
    expect(giftCoverageLabel({ fullPayments: 0, partCents: 4500 })).toBe("$45.00 of your next payment");
    expect(giftCoverageLabel({ fullPayments: 0, partCents: 0 })).toBe("");
  });

  it("uses the oldest gift first and never more than the payment or the balance", () => {
    const a = { id: "a", creditCents: 6000 };
    const b = { id: "b", creditCents: 30000 };
    expect(drawGiftCredit([a, b], 10000)).toEqual([{ gift: a, cents: 6000 }, { gift: b, cents: 4000 }]);
    expect(drawGiftCredit([a, b], 5000)).toEqual([{ gift: a, cents: 5000 }]);
    expect(drawGiftCredit([a, b], 100000)).toEqual([{ gift: a, cents: 6000 }, { gift: b, cents: 30000 }]);
    expect(drawGiftCredit([{ id: "c", creditCents: 0 }, a], 1000)).toEqual([{ gift: a, cents: 1000 }]);
    expect(drawGiftCredit([a], 0)).toEqual([]);
    expect(drawGiftCredit([], 10000)).toEqual([]);
  });
});
