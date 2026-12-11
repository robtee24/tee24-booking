import { describe, expect, it } from "vitest";
import { computeProrationCents } from "@/services/membership.service";
import { changeDirection, periodDiscountFrom, upgradeTaxCents, withPeriodDiscount } from "@/services/portal-membership.service";

const halfOff = { id: "d_half", type: "PERCENT", value: 50 };
const military = { id: "d_mil", type: "PERCENT", value: 25 };
const fiftyDollars = { id: "d_50", type: "FIXED", value: 5000 };

describe("periodDiscountFrom", () => {
  it("finds nothing when the period's invoice had no discount", () => {
    expect(periodDiscountFrom(null, [], [])).toBeNull();
    expect(periodDiscountFrom({ subtotalCents: 10000, discountCents: 0 }, [], [])).toBeNull();
  });

  it("uses the discount recorded on the invoice (half off the first month)", () => {
    const found = periodDiscountFrom({ subtotalCents: 10000, discountCents: 5000 }, [halfOff], []);
    expect(found?.discounts).toEqual([halfOff]);
    expect(found?.label).toBe("50% off");
  });

  it("leaves out standing discounts, which are already in the monthly prices", () => {
    expect(periodDiscountFrom({ subtotalCents: 10000, discountCents: 2500 }, [military], [military])).toBeNull();
    const both = periodDiscountFrom({ subtotalCents: 10000, discountCents: 7500 }, [military, halfOff], [military]);
    expect(both?.discounts).toEqual([halfOff]);
  });

  it("reads a carried-over invoice with no record as a percentage", () => {
    const found = periodDiscountFrom({ subtotalCents: 9500, discountCents: 4750 }, [], []);
    expect(found?.discounts).toEqual([{ type: "PERCENT", value: 50 }]);
    expect(found?.label).toBe("50% off");
  });

  it("does not treat a carried-over standing discount as a one-off", () => {
    expect(periodDiscountFrom({ subtotalCents: 10000, discountCents: 2500 }, [], [military])).toBeNull();
  });
});

describe("withPeriodDiscount", () => {
  it("takes a percentage off the price", () => {
    expect(withPeriodDiscount(10000, [halfOff])).toBe(5000);
    expect(withPeriodDiscount(6000, [halfOff])).toBe(3000);
  });

  it("never goes below zero and ignores an empty list", () => {
    expect(withPeriodDiscount(4000, [fiftyDollars])).toBe(0);
    expect(withPeriodDiscount(10000, [])).toBe(10000);
  });
});

describe("upgrade during a discounted period", () => {
  const period = { periodStart: new Date("2026-12-01T00:00:00Z"), periodEnd: new Date("2026-12-31T00:00:00Z"), changeDate: new Date("2026-12-16T00:00:00Z") };

  it("halves the prorated difference when the first month was half off", () => {
    const full = computeProrationCents({ currentPriceCents: 6000, newPriceCents: 10000, ...period });
    const discounted = computeProrationCents({ currentPriceCents: withPeriodDiscount(6000, [halfOff]), newPriceCents: withPeriodDiscount(10000, [halfOff]), ...period });
    expect(full.deltaCents).toBe(2000);
    expect(discounted.deltaCents).toBe(1000);
  });

  it("charges the full difference when the discount was a fixed amount already used on the invoice", () => {
    const discounted = computeProrationCents({ currentPriceCents: withPeriodDiscount(6000, [fiftyDollars]), newPriceCents: withPeriodDiscount(10000, [fiftyDollars]), ...period });
    expect(discounted.deltaCents).toBe(2000);
  });
});

describe("changeDirection", () => {
  it("follows what the member pays", () => {
    expect(changeDirection(4000, 4000)).toBe("upgrade");
    expect(changeDirection(-4000, -4000)).toBe("downgrade");
    // A discount tied to the current plan can make the pricier plan cost the member less.
    expect(changeDirection(-500, 4000)).toBe("downgrade");
  });

  it("uses the regular prices when the member pays the same either way", () => {
    // Complimentary membership: $0 on The Noonan and $0 on The Tin Cup.
    expect(changeDirection(0, 4000)).toBe("upgrade");
    expect(changeDirection(0, -4000)).toBe("downgrade");
    expect(changeDirection(0, 0)).toBe("downgrade");
  });
});

describe("upgradeTaxCents", () => {
  it("adds Louisville's 6% to the prorated upgrade charge", () => {
    expect(upgradeTaxCents(1677, 600)).toBe(101);
    expect(upgradeTaxCents(3355, 600)).toBe(201);
  });

  it("adds nothing where the club charges no tax, or when nothing is due", () => {
    expect(upgradeTaxCents(1677, 0)).toBe(0); // Clarksville
    expect(upgradeTaxCents(0, 600)).toBe(0);
  });
});
