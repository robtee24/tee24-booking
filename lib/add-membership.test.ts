import { describe, expect, it } from "vitest";
import { parseFirstPayment, priceFirstInvoice } from "@/lib/add-membership";

const base = { ongoing: [], signup: [], taxRateBps: 0, surchargeBps: 0, applySurcharge: false };

describe("parseFirstPayment", () => {
  it("bills nothing when the choice is left out, as before the choice existed", () => {
    expect(parseFirstPayment(undefined)).toBe("none");
    expect(parseFirstPayment(null)).toBe("none");
    expect(parseFirstPayment("")).toBe("none");
  });

  it("reads the three choices and refuses anything else", () => {
    expect(parseFirstPayment("charge")).toBe("charge");
    expect(parseFirstPayment("invoice")).toBe("invoice");
    expect(parseFirstPayment("none")).toBe("none");
    expect(() => parseFirstPayment("later")).toThrow(/first payment/);
  });
});

describe("priceFirstInvoice", () => {
  it("bills the full price when there are no discounts", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 10_000 });
    expect(m.first).toEqual({ subtotalCents: 10_000, discountCents: 0, taxCents: 0, surchargeCents: 0, totalCents: 10_000 });
    expect(m.renewal.totalCents).toBe(10_000);
  });

  it("adds sales tax after discounts (Louisville 6%)", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 7_000, taxRateBps: 600 });
    expect(m.first.taxCents).toBe(420);
    expect(m.first.totalCents).toBe(7_420);
  });

  it("adds the card fee on top of tax only when a card pays", () => {
    const withCard = priceFirstInvoice({ ...base, priceCents: 10_000, surchargeBps: 300, applySurcharge: true });
    expect(withCard.first.surchargeCents).toBe(300);
    expect(withCard.first.totalCents).toBe(10_300);
    const without = priceFirstInvoice({ ...base, priceCents: 10_000, surchargeBps: 300, applySurcharge: false });
    expect(without.first.totalCents).toBe(10_000);
  });

  it("takes a signup discount off the first invoice only", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 10_000, signup: [{ type: "PERCENT", value: 50 }], taxRateBps: 600 });
    expect(m.signupSplit).toEqual([5_000]);
    expect(m.first.discountCents).toBe(5_000);
    expect(m.first.taxCents).toBe(300);
    expect(m.first.totalCents).toBe(5_300);
    expect(m.renewal.discountCents).toBe(0);
    expect(m.renewal.totalCents).toBe(10_600);
  });

  it("takes an ongoing discount off the first invoice and every renewal", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 10_000, ongoing: [{ type: "FIXED", value: 3_000 }] });
    expect(m.ongoingSplit).toEqual([3_000]);
    expect(m.first.totalCents).toBe(7_000);
    expect(m.renewal.totalCents).toBe(7_000);
  });

  it("works a signup discount out on what is left after ongoing discounts", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 10_000, ongoing: [{ type: "PERCENT", value: 25 }], signup: [{ type: "PERCENT", value: 50 }] });
    expect(m.ongoingCents).toBe(2_500);
    expect(m.signupSplit).toEqual([3_750]);
    expect(m.first.totalCents).toBe(3_750);
    expect(m.renewal.totalCents).toBe(7_500);
  });

  it("stacks ongoing discounts on the full price, as renewals do", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 10_000, ongoing: [{ type: "PERCENT", value: 25 }, { type: "PERCENT", value: 25 }] });
    expect(m.ongoingSplit).toEqual([2_500, 2_500]);
    expect(m.renewal.totalCents).toBe(5_000);
  });

  it("never takes off more than the price", () => {
    const m = priceFirstInvoice({ ...base, priceCents: 6_000, ongoing: [{ type: "FIXED", value: 5_000 }], signup: [{ type: "FIXED", value: 5_000 }, { type: "PERCENT", value: 100 }], taxRateBps: 600 });
    expect(m.ongoingSplit).toEqual([5_000]);
    expect(m.signupSplit).toEqual([1_000, 0]);
    expect(m.first).toEqual({ subtotalCents: 6_000, discountCents: 6_000, taxCents: 0, surchargeCents: 0, totalCents: 0 });
    expect(m.renewal.totalCents).toBe(1_060);
  });
});
