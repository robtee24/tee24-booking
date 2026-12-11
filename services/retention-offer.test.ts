import { describe, expect, it } from "vitest";
import { daysBeyondAllowance } from "./visit-allowance.service";
import { visitDayLabel } from "./extra-visit.service";
import { feesNoteFor, offerTerms } from "./retention-offer.service";

describe("daysBeyondAllowance", () => {
  it("includes the first visits of the period and bills the rest", () => {
    expect(daysBeyondAllowance([], 1)).toEqual([]);
    expect(daysBeyondAllowance(["2026-12-14"], 1)).toEqual([]);
    expect(daysBeyondAllowance(["2026-12-14", "2026-12-20", "2026-12-27"], 1)).toEqual(["2026-12-20", "2026-12-27"]);
    expect(daysBeyondAllowance(["2026-12-14", "2026-12-20", "2026-12-27"], 3)).toEqual([]);
  });

  it("counts a day once however many unlocks it had, in date order", () => {
    expect(daysBeyondAllowance(["2026-12-20", "2026-12-14", "2026-12-20", "2026-12-14"], 1)).toEqual(["2026-12-20"]);
  });
});

describe("visitDayLabel", () => {
  it("formats the visit day without shifting it across time zones", () => {
    expect(visitDayLabel("2026-12-14")).toBe("Dec 14, 2026");
    expect(visitDayLabel("2027-01-01")).toBe("Jan 1, 2027");
  });
});

describe("offerTerms", () => {
  it("describes The Gilmore Plus", () => {
    expect(offerTerms({ priceCents: 2500, billingCadence: "MONTHLY", visitsPerPeriod: 1, visitPeriod: "ROLLING_MONTH", extraVisitCents: 2500 })).toBe(
      "$25.00 a month with 1 visit a month included; extra visits $25.00 each",
    );
  });

  it("leaves out what a plan doesn't have", () => {
    expect(offerTerms({ priceCents: 6000, billingCadence: "MONTHLY", visitsPerPeriod: 3, visitPeriod: "ROLLING_MONTH", extraVisitCents: null })).toBe("$60.00 a month with 3 visits a month included");
    expect(offerTerms({ priceCents: 10000, billingCadence: "MONTHLY", visitsPerPeriod: null, visitPeriod: "ROLLING_MONTH", extraVisitCents: null })).toBe("$100.00 a month");
  });
});

describe("feesNoteFor", () => {
  it("says what is added on top, when anything is", () => {
    expect(feesNoteFor({ taxRateBps: 0, cardSurchargeBps: 0 }, false)).toBeNull();
    expect(feesNoteFor({ taxRateBps: 600, cardSurchargeBps: 0 }, false)).toBe("Prices are before sales tax, the same as your current membership.");
    expect(feesNoteFor({ taxRateBps: 0, cardSurchargeBps: 300 }, false)).toBe("Prices are before the 3% card fee, the same as your current membership.");
    expect(feesNoteFor({ taxRateBps: 600, cardSurchargeBps: 350 }, false)).toBe("Prices are before sales tax and the 3.5% card fee, the same as your current membership.");
  });

  it("leaves out the card fee for members who don't pay it", () => {
    expect(feesNoteFor({ taxRateBps: 0, cardSurchargeBps: 300 }, true)).toBeNull();
  });
});
