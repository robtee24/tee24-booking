import { describe, expect, it } from "vitest";
import { planStandingDiscountMove, type StandingDiscountMark } from "./member-merge.service";

const now = new Date("2026-12-10T18:00:00Z");
const mark = (id: string, code: string, over: Partial<StandingDiscountMark["discount"]> = {}): StandingDiscountMark => ({
  id,
  discountId: `d_${code}`,
  discount: { code, active: true, scope: "FOREVER", endsAt: null, ...over },
});

describe("planStandingDiscountMove", () => {
  it("carries the merged record's discount when the kept record has none", () => {
    expect(planStandingDiscountMove([], [mark("a", "LEGACY-95")], now)).toEqual({ moveIds: ["a"], notCarried: [] });
  });

  it("carries every discount the merged record held, so a deliberate pair stays a pair", () => {
    expect(planStandingDiscountMove([], [mark("a", "LEGACY-95"), mark("b", "MILITARY")], now)).toEqual({ moveIds: ["a", "b"], notCarried: [] });
  });

  it("never adds a second discount on top of the kept record's own", () => {
    expect(planStandingDiscountMove([mark("k", "FAMILY-50")], [mark("a", "LEGACY-95")], now)).toEqual({ moveIds: [], notCarried: ["LEGACY-95"] });
  });

  it("does not report a discount the kept record already has", () => {
    expect(planStandingDiscountMove([mark("k", "LEGACY-95")], [mark("a", "LEGACY-95"), mark("b", "LEGACY-95")], now)).toEqual({ moveIds: [], notCarried: [] });
  });

  it("treats a kept discount that is over as no discount", () => {
    for (const over of [{ active: false }, { scope: "ONE_TIME" }, { endsAt: new Date("2026-01-01") }]) {
      expect(planStandingDiscountMove([mark("k", "OLD-PROMO", over)], [mark("a", "LEGACY-95")], now)).toEqual({ moveIds: ["a"], notCarried: [] });
    }
  });

  it("moves the merged record's finished discounts as history and names only the ones in force", () => {
    const merged = [mark("a", "OLD-PROMO", { endsAt: new Date("2026-01-01") }), mark("b", "LEGACY-95"), mark("c", "LEGACY-95")];
    expect(planStandingDiscountMove([mark("k", "FAMILY-50")], merged, now)).toEqual({ moveIds: ["a"], notCarried: ["LEGACY-95"] });
  });
});
