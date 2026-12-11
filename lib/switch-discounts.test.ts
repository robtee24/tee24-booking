import { describe, expect, it } from "vitest";
import { parseSwitchDiscounts, splitDiscountCents, switchDiscountLabel } from "@/lib/switch-discounts";

describe("parseSwitchDiscounts", () => {
  it("reads nothing as no discounts", () => {
    expect(parseSwitchDiscounts(undefined)).toEqual([]);
    expect(parseSwitchDiscounts(null)).toEqual([]);
    expect(parseSwitchDiscounts([])).toEqual([]);
  });

  it("reads standard and custom discounts with their timing", () => {
    expect(
      parseSwitchDiscounts([
        { kind: "standard", discountId: " d_half ", timing: "signup" },
        { kind: "custom", type: "PERCENT", value: 25, label: "  Friend of the owner ", timing: "ongoing" },
        { kind: "custom", type: "FIXED", value: 1250, timing: "signup" },
      ]),
    ).toEqual([
      { kind: "standard", discountId: "d_half", timing: "signup" },
      { kind: "custom", type: "PERCENT", value: 25, label: "Friend of the owner", timing: "ongoing" },
      { kind: "custom", type: "FIXED", value: 1250, label: null, timing: "signup" },
    ]);
  });

  it("refuses anything it cannot be sure about", () => {
    expect(() => parseSwitchDiscounts("x")).toThrow(/list/);
    expect(() => parseSwitchDiscounts([{ kind: "standard", discountId: "d", timing: "later" }])).toThrow(/signup or ongoing/);
    expect(() => parseSwitchDiscounts([{ kind: "standard", discountId: "", timing: "signup" }])).toThrow(/choose a discount/);
    expect(() => parseSwitchDiscounts([{ kind: "custom", type: "PERCENT", value: 101, timing: "signup" }])).toThrow(/more than 100/);
    expect(() => parseSwitchDiscounts([{ kind: "custom", type: "PERCENT", value: 12.5, timing: "signup" }])).toThrow(/whole percent/);
    expect(() => parseSwitchDiscounts([{ kind: "custom", type: "FIXED", value: 0, timing: "signup" }])).toThrow(/enter an amount/);
    expect(() => parseSwitchDiscounts([{ kind: "custom", type: "FIXED", value: -500, timing: "signup" }])).toThrow(/enter an amount/);
    expect(() => parseSwitchDiscounts([{ kind: "other", timing: "signup" }])).toThrow(/standard or custom/);
  });

  it("refuses the same standard discount twice and more than eight discounts", () => {
    expect(() => parseSwitchDiscounts([{ kind: "standard", discountId: "d", timing: "signup" }, { kind: "standard", discountId: "d", timing: "ongoing" }])).toThrow(/already on this switch/);
    expect(() => parseSwitchDiscounts(Array.from({ length: 9 }, () => ({ kind: "custom", type: "FIXED", value: 100, timing: "signup" })))).toThrow(/at most 8/);
  });
});

describe("splitDiscountCents", () => {
  it("works each discount out on the full amount", () => {
    expect(splitDiscountCents([{ type: "PERCENT", value: 50 }], 4875)).toEqual([2438]);
    expect(splitDiscountCents([{ type: "PERCENT", value: 25 }, { type: "PERCENT", value: 25 }], 10000)).toEqual([2500, 2500]);
    expect(splitDiscountCents([{ type: "PERCENT", value: 50 }, { type: "FIXED", value: 1000 }], 8000)).toEqual([4000, 1000]);
  });

  it("never takes off more than the amount", () => {
    expect(splitDiscountCents([{ type: "PERCENT", value: 75 }, { type: "PERCENT", value: 50 }], 10000)).toEqual([7500, 2500]);
    expect(splitDiscountCents([{ type: "FIXED", value: 9000 }, { type: "FIXED", value: 9000 }], 5000)).toEqual([5000, 0]);
    expect(splitDiscountCents([{ type: "PERCENT", value: 50 }], 0)).toEqual([0]);
    expect(splitDiscountCents([{ type: "PERCENT", value: 50 }], -200)).toEqual([0]);
  });
});

describe("switchDiscountLabel", () => {
  it("names a discount the way the rest of the console does", () => {
    expect(switchDiscountLabel({ type: "PERCENT", value: 50 })).toBe("50% off");
    expect(switchDiscountLabel({ type: "FIXED", value: 1000 })).toBe("$10 off");
    expect(switchDiscountLabel({ type: "FIXED", value: 1250 })).toBe("$12.50 off");
  });
});
