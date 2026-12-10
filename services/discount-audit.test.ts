import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPrisma: () => ({}) }));

import { isDoubleDiscountRisk } from "./discount-audit.service";

const legacy95 = { type: "FIXED", value: 3000 };
const service25 = { type: "PERCENT", value: 25 };

describe("isDoubleDiscountRisk", () => {
  it("list price with a standing discount is the normal set-up", () => {
    expect(isDoubleDiscountRisk({ priceCents: 12500, listCents: 12500, discounts: [legacy95] })).toBe(false);
    expect(isDoubleDiscountRisk({ priceCents: 10000, listCents: 10000, discounts: [service25] })).toBe(false);
  });
  it("an already-discounted price with the discount still attached is flagged", () => {
    expect(isDoubleDiscountRisk({ priceCents: 9500, listCents: 12500, discounts: [legacy95] })).toBe(true); // would bill $65
    expect(isDoubleDiscountRisk({ priceCents: 7500, listCents: 10000, discounts: [service25] })).toBe(true);
  });
  it("a reduced price with no standing discount is just a special price", () => {
    expect(isDoubleDiscountRisk({ priceCents: 9500, listCents: 12500, discounts: [] })).toBe(false);
  });
  it("a price above list, or a free membership, is not flagged", () => {
    expect(isDoubleDiscountRisk({ priceCents: 15000, listCents: 12500, discounts: [legacy95] })).toBe(false);
    expect(isDoubleDiscountRisk({ priceCents: 0, listCents: 12500, discounts: [legacy95] })).toBe(false);
  });
});
