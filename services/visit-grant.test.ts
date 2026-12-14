import { describe, expect, it } from "vitest";
import { BAY_SIGN_IN_RULE_FROM, usesVisit, visitWindow, type VisitSub } from "./visit-allowance.service";
import { addDaysToDay, passVisitsEnd, VisitGrantError } from "./visit-grant.service";

const tz = "America/New_York";
const base = { id: "s1", endDate: null, paidThroughDate: null, planChangedAt: null };
const plan = (p: Partial<VisitSub["plan"]>): VisitSub["plan"] => ({ visitsPerPeriod: null, visitPeriod: "ROLLING_MONTH", extraVisitCents: null, productType: "RECURRING", durationDays: null, ...p });

describe("visitWindow", () => {
  const now = new Date("2026-12-20T17:00:00Z");

  it("is the rolling month a limited plan's visits are counted over", () => {
    const w = visitWindow({ ...base, startDate: new Date("2026-10-11T15:00:00Z"), plan: plan({ visitsPerPeriod: 3 }) }, now, tz);
    expect(w).toMatchObject({ kind: "period", planLimit: 3, counts: "bay" });
    expect(w?.start.toISOString()).toBe("2026-12-11T05:00:00.000Z");
    expect(w?.end.toISOString()).toBe("2027-01-11T05:00:00.000Z");
  });

  it("is a day pass from its start to its end, and one visit", () => {
    const start = new Date("2026-12-19T21:00:00Z");
    const until = new Date("2026-12-20T21:00:00Z");
    expect(visitWindow({ ...base, startDate: start, paidThroughDate: until, plan: plan({ productType: "DAY_PASS", durationDays: 1 }) }, now, tz)).toEqual({ kind: "pass", start, end: until, planLimit: 1, counts: "check-in" });
    // No end on file: the plan's length from its start.
    expect(visitWindow({ ...base, startDate: start, plan: plan({ productType: "DAY_PASS", durationDays: 1 }) }, now, tz)?.end.toISOString()).toBe("2026-12-20T21:00:00.000Z");
  });

  it("is nothing for a membership that isn't visit based", () => {
    expect(visitWindow({ ...base, startDate: new Date("2026-10-11T15:00:00Z"), plan: plan({}) }, now, tz)).toBeNull();
    expect(visitWindow({ ...base, startDate: new Date("2026-10-11T15:00:00Z"), plan: plan({ productType: "ONE_OFF", durationDays: 120 }) }, now, tz)).toBeNull();
  });
});

describe("usesVisit", () => {
  const after = new Date(BAY_SIGN_IN_RULE_FROM.getTime() + 36 * 3_600_000);
  const before = new Date(BAY_SIGN_IN_RULE_FROM.getTime() - 1);
  const door = { enteredAt: after, source: "KISI", bayCheckInAt: null };

  it("a day pass is used by any check-in, the door or a bay", () => {
    expect(usesVisit(door, "check-in")).toBe(true);
    expect(usesVisit({ ...door, source: "MOBILE_APP" }, "check-in")).toBe(true);
    expect(usesVisit({ ...door, source: "BAY_APP" }, "check-in")).toBe(true);
  });

  it("a limited membership is used by a bay sign-in, not by opening the door", () => {
    expect(usesVisit(door, "bay")).toBe(false);
    expect(usesVisit({ ...door, source: "MOBILE_APP" }, "bay")).toBe(false);
    expect(usesVisit({ ...door, bayCheckInAt: after }, "bay")).toBe(true); // the door, then a bay sign-in
    expect(usesVisit({ ...door, source: "BAY_APP" }, "bay")).toBe(true); // a sign-in with no door open
    expect(usesVisit({ ...door, source: "MANUAL" }, "bay")).toBe(true); // entered by a team member
  });

  it("check-ins from before the rule keep counting on a limited membership", () => {
    expect(usesVisit({ ...door, enteredAt: before }, "bay")).toBe(true);
    expect(usesVisit({ ...door, enteredAt: BAY_SIGN_IN_RULE_FROM }, "bay")).toBe(false);
  });
});

describe("addDaysToDay", () => {
  it("moves a calendar day across months and years", () => {
    expect(addDaysToDay("2026-12-20", 30)).toBe("2027-01-19");
    expect(addDaysToDay("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDaysToDay("2026-12-20", 0)).toBe("2026-12-20");
  });
});

describe("passVisitsEnd", () => {
  const now = new Date("2026-12-20T17:00:00Z"); // Dec 20, noon Eastern

  it("runs to the end of the chosen day at the club", () => {
    expect(passVisitsEnd("2027-01-05", now, tz).toISOString()).toBe("2027-01-06T05:00:00.000Z");
    expect(passVisitsEnd("2026-12-20", now, tz).toISOString()).toBe("2026-12-21T05:00:00.000Z"); // today is fine
    expect(passVisitsEnd("2027-07-04", now, tz).toISOString()).toBe("2027-07-05T04:00:00.000Z"); // summer time
  });

  it("is 30 days when no date is given", () => {
    expect(passVisitsEnd(null, now, tz).toISOString()).toBe("2027-01-20T05:00:00.000Z");
    expect(passVisitsEnd("  ", now, tz).toISOString()).toBe("2027-01-20T05:00:00.000Z");
  });

  it("refuses the past, more than a year ahead, and anything that isn't a date", () => {
    expect(() => passVisitsEnd("2026-12-19", now, tz)).toThrow("can't be in the past");
    expect(() => passVisitsEnd("2027-12-22", now, tz)).toThrow("up to a year");
    expect(() => passVisitsEnd("next week", now, tz)).toThrow(VisitGrantError);
    expect(() => passVisitsEnd("2027-02-31", now, tz)).toThrow("Pick the date"); // not a real day
  });
});
