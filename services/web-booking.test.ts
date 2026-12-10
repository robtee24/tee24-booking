import { describe, expect, it } from "vitest";
import { dayPassQuote, rankBookingMember, type DayPassOffer } from "./web-booking.service";

const now = new Date("2026-12-10T18:00:00Z");
const later = new Date("2027-01-10T00:00:00Z");
const earlier = new Date("2026-11-01T00:00:00Z");

const person = (over: Partial<Parameters<typeof rankBookingMember>[0]> = {}): Parameters<typeof rankBookingMember>[0] => ({
  id: "m",
  status: "ACTIVE",
  locationId: "lou",
  createdAt: earlier,
  membershipSubscriptions: [],
  ...over,
});
const sub = (status: string, productType: string, paidThroughDate: Date | null = later) => ({ status, paidThroughDate, plan: { productType } });

describe("rankBookingMember", () => {
  it("prefers the record with a live membership over one at this club without", () => {
    const memberElsewhere = person({ locationId: "clk", membershipSubscriptions: [sub("ACTIVE", "RECURRING")] });
    const oldRecordHere = person({ status: "CANCELLED", membershipSubscriptions: [sub("CANCELLED", "RECURRING", earlier)] });
    expect(rankBookingMember(memberElsewhere, "lou", now)).toBeGreaterThan(rankBookingMember(oldRecordHere, "lou", now));
  });

  it("prefers a frozen membership over day-pass history", () => {
    const frozen = person({ status: "FROZEN", membershipSubscriptions: [sub("FROZEN", "RECURRING")] });
    const passes = person({ status: "VISITOR", membershipSubscriptions: [sub("CANCELLED", "DAY_PASS", earlier)] });
    expect(rankBookingMember(frozen, "lou", now)).toBeGreaterThan(rankBookingMember(passes, "lou", now));
  });

  it("does not count a day pass that has run out as a live membership", () => {
    const spent = person({ membershipSubscriptions: [sub("ACTIVE", "DAY_PASS", earlier)] });
    const current = person({ membershipSubscriptions: [sub("ACTIVE", "DAY_PASS", later)] });
    expect(rankBookingMember(spent, "lou", now)).toBeLessThan(1000);
    expect(rankBookingMember(current, "lou", now)).toBeGreaterThanOrEqual(1000);
  });

  it("breaks a tie toward the club being booked", () => {
    const here = person({ status: "VISITOR", locationId: "lou" });
    const there = person({ status: "VISITOR", locationId: "clk" });
    expect(rankBookingMember(here, "lou", now)).toBeGreaterThan(rankBookingMember(there, "lou", now));
  });
});

const gilmore: DayPassOffer = { planId: "p", name: "The Gilmore", priceCents: 5000, guestTiersCents: [1500, 1000, 500], maxGuests: 3, taxRateBps: 0, surchargeBps: 0 };

describe("dayPassQuote", () => {
  it("charges the pass alone for a solo visit", () => {
    expect(dayPassQuote(gilmore, 0)).toMatchObject({ lines: [{ label: "The Gilmore", cents: 5000 }], totalCents: 5000 });
  });

  it("prices each guest on its own tier", () => {
    const q = dayPassQuote(gilmore, 3);
    expect(q.lines.map((l) => l.cents)).toEqual([5000, 1500, 1000, 500]);
    expect(q.totalCents).toBe(8000);
  });

  it("never prices more guests than the pass allows", () => {
    expect(dayPassQuote(gilmore, 9).totalCents).toBe(8000);
    expect(dayPassQuote(gilmore, -2).totalCents).toBe(5000);
  });

  it("adds the club's card surcharge as its own line", () => {
    const q = dayPassQuote({ ...gilmore, surchargeBps: 300 }, 2);
    expect(q.subtotalCents).toBe(7500);
    expect(q.surchargeCents).toBe(225);
    expect(q.totalCents).toBe(7725);
    expect(q.lines.at(-1)).toEqual({ label: "Card surcharge", cents: 225 });
  });

  it("adds tax when the club collects it", () => {
    const q = dayPassQuote({ ...gilmore, taxRateBps: 600 }, 0);
    expect(q.taxCents).toBe(300);
    expect(q.totalCents).toBe(5300);
  });
});
