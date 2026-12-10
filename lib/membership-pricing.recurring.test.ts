// Which purchases renew and which are paid for once. The Gilmore is a day pass:
// one payment, one day, never billed again.
import { describe, expect, it } from "vitest";
import { isRecurringMembership, oneTimeEndDate } from "@/lib/membership-pricing";

describe("isRecurringMembership", () => {
  it("treats the monthly memberships as recurring", () => {
    expect(isRecurringMembership("MONTHLY", "RECURRING")).toBe(true); // The Tin Cup, The Noonan
    expect(isRecurringMembership("YEARLY", "RECURRING")).toBe(true);
    expect(isRecurringMembership("WEEKLY", "RECURRING")).toBe(true);
    expect(isRecurringMembership("monthly", "RECURRING")).toBe(true);
  });

  it("treats The Gilmore and every other one-time purchase as paid once", () => {
    expect(isRecurringMembership("ONE_OFF", "DAY_PASS")).toBe(false); // The Gilmore
    expect(isRecurringMembership("ONE_OFF", "ONE_OFF")).toBe(false); // waiting-list deposit, lesson packs
    expect(isRecurringMembership("ONE_OFF", "PUNCH_CARD")).toBe(false);
    expect(isRecurringMembership("ONE_OFF", "COMP")).toBe(false);
  });

  it("never renews a day pass or a one-off history row, whichever half says so", () => {
    // A day-pass plan mis-set to a monthly cadence still does not renew…
    expect(isRecurringMembership("MONTHLY", "DAY_PASS")).toBe(false);
    // …and neither does an old paid-in-full membership now filed under a monthly plan.
    expect(isRecurringMembership("ONE_OFF", "RECURRING")).toBe(false);
  });

  it("falls back to a monthly membership when nothing is recorded", () => {
    expect(isRecurringMembership(null, null)).toBe(true);
    expect(isRecurringMembership(undefined, undefined)).toBe(true);
  });
});

describe("oneTimeEndDate", () => {
  const start = new Date("2026-12-10T15:00:00Z");

  it("ends a day pass one day after it starts", () => {
    expect(oneTimeEndDate(start, 1).toISOString()).toBe("2026-12-11T15:00:00.000Z");
  });

  it("uses the plan's length, or 30 days when the plan does not say", () => {
    expect(oneTimeEndDate(start, 120).toISOString()).toBe("2027-04-09T15:00:00.000Z");
    expect(oneTimeEndDate(start, null).toISOString()).toBe("2027-01-09T15:00:00.000Z");
    expect(oneTimeEndDate(start, 0).toISOString()).toBe("2026-12-11T15:00:00.000Z");
  });
});
