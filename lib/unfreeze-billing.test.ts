// A membership that comes off a freeze is billed that day, and that day is its renewal date.
import { describe, expect, it } from "vitest";
import { billsOnUnfreeze, unfreezeBillingDay } from "./unfreeze-billing";

const at = (iso: string) => new Date(iso);
const ymd = (d: Date) => d.toISOString();

describe("the day an unfrozen membership is billed for", () => {
  it("is today at the club", () => {
    // 12:18 PM Eastern on Dec 28.
    expect(ymd(unfreezeBillingDay(at("2026-12-28T17:18:53Z"), "America/New_York"))).toBe("2026-12-28T00:00:00.000Z");
  });

  it("is still today in the evening, when it is already tomorrow in UTC", () => {
    // 8:00 PM Eastern on Dec 28 is 1:00 AM UTC on Dec 29.
    expect(ymd(unfreezeBillingDay(at("2026-12-29T01:00:00Z"), "America/New_York"))).toBe("2026-12-28T00:00:00.000Z");
    // 11:30 PM Eastern in summer.
    expect(ymd(unfreezeBillingDay(at("2027-07-05T03:30:00Z"), "America/New_York"))).toBe("2027-07-04T00:00:00.000Z");
  });

  it("is the new day for a freeze that ends just after midnight", () => {
    // The freeze job runs at 5:15 UTC: 12:15 AM Eastern in winter, 1:15 AM in summer.
    expect(ymd(unfreezeBillingDay(at("2026-12-28T05:15:00Z"), "America/New_York"))).toBe("2026-12-28T00:00:00.000Z");
    expect(ymd(unfreezeBillingDay(at("2027-07-04T05:15:00Z"), "America/New_York"))).toBe("2027-07-04T00:00:00.000Z");
  });

  it("goes by Eastern time when the club's time zone is missing or not recognised", () => {
    expect(ymd(unfreezeBillingDay(at("2026-12-29T01:00:00Z"), null))).toBe("2026-12-28T00:00:00.000Z");
    expect(ymd(unfreezeBillingDay(at("2026-12-29T01:00:00Z"), "Not/AZone"))).toBe("2026-12-28T00:00:00.000Z");
  });

  it("is never a day that has not started in UTC, so the charge is not held back", () => {
    // 9:00 AM on Dec 29 in Auckland is still Dec 28 in UTC.
    expect(ymd(unfreezeBillingDay(at("2026-12-28T20:00:00Z"), "Pacific/Auckland"))).toBe("2026-12-28T00:00:00.000Z");
  });
});

describe("which memberships are billed when they come off a freeze", () => {
  const sub = (over: Partial<Parameters<typeof billsOnUnfreeze>[0]> = {}) => ({
    billingCadence: "MONTHLY",
    familyOfSubscriptionId: null,
    billedToMemberId: null,
    plan: { productType: "RECURRING" },
    ...over,
  });

  it("a membership that renews", () => {
    expect(billsOnUnfreeze(sub())).toBe(true);
    expect(billsOnUnfreeze(sub({ billingCadence: "YEARLY" }))).toBe(true);
  });

  it("not a one-time purchase", () => {
    expect(billsOnUnfreeze(sub({ plan: { productType: "DAY_PASS" } }))).toBe(false);
    expect(billsOnUnfreeze(sub({ billingCadence: "ONE_OFF" }))).toBe(false);
  });

  it("not a family member, whose dues are on the account holder's invoice", () => {
    expect(billsOnUnfreeze(sub({ familyOfSubscriptionId: "sub_holder", billedToMemberId: "m_holder" }))).toBe(false);
  });
});
