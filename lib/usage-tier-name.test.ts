import { describe, expect, it } from "vitest";
import { classifyUsageTier, type UsageTier } from "@/services/attendance.service";
import { usageTierName } from "./usage-tier-name";

describe("usageTierName", () => {
  it("names high, middle and low usage", () => {
    expect(usageTierName("ABOVE_AVG")).toBe("Pro");
    expect(usageTierName("AVERAGE")).toBe("Amateur");
    expect(usageTierName("LIGHT")).toBe("Recreational");
  });

  it("never tells a member they are at risk or inactive", () => {
    expect(usageTierName("AT_RISK")).toBe("Recreational");
    expect(usageTierName("INACTIVE")).toBe("Recreational");
  });

  it("has a name for every tier the nightly job can produce", () => {
    const tiers: UsageTier[] = [
      classifyUsageTier({ visits30d: 0, visits90d: 0, cohortP30Visits90d: 2, cohortP70Visits90d: 8 }),
      classifyUsageTier({ visits30d: 1, visits90d: 9, cohortP30Visits90d: 2, cohortP70Visits90d: 8, prevTier: "ABOVE_AVG" }),
      classifyUsageTier({ visits30d: 5, visits90d: 9, cohortP30Visits90d: 2, cohortP70Visits90d: 8 }),
      classifyUsageTier({ visits30d: 2, visits90d: 2, cohortP30Visits90d: 2, cohortP70Visits90d: 8 }),
      classifyUsageTier({ visits30d: 2, visits90d: 5, cohortP30Visits90d: 2, cohortP70Visits90d: 8 }),
    ];
    expect(tiers).toEqual(["INACTIVE", "AT_RISK", "ABOVE_AVG", "LIGHT", "AVERAGE"]);
    for (const t of tiers) expect(usageTierName(t)).toMatch(/^(Recreational|Amateur|Pro)$/);
  });

  it("shows nothing when there is no tier yet", () => {
    expect(usageTierName(null)).toBeNull();
    expect(usageTierName(undefined)).toBeNull();
    expect(usageTierName("SOMETHING_NEW")).toBeNull();
  });
});
