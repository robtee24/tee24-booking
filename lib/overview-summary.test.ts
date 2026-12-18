import { describe, expect, it } from "vitest";
import { daysOfMonth, summarizeMonth } from "./billing-month";
import { blendCurrentMonth, forecastMonthly, yearTotals, type MonthValue } from "./forecast";
import { memberLifetimeValue, recurringThisMonth, visitsPerMember, yearOutlook } from "./overview-summary";

describe("recurringThisMonth", () => {
  const days = daysOfMonth("2026-12");
  const inv = (dueDay: string, status: string, totalCents: number, paidCents = 0, refundedCents = 0) => ({ dueDay, status, totalCents, paidCents, refundedCents });
  const louisville = summarizeMonth({
    days,
    today: "2026-12-15",
    invoices: [
      inv("2026-12-01", "PAID", 10000, 10000),
      inv("2026-12-03", "PAST_DUE", 10000), // card declined
      inv("2026-12-05", "CANCELLED", 6000), // given up on
      inv("2026-12-08", "REFUNDED", 6000, 6000, 6000),
      inv("2026-12-15", "SCHEDULED", 10000), // raised, not charged yet
    ],
    toBill: [{ day: "2026-12-20", cents: 10000 }],
    // A day pass and a payment on an old balance: money in, but not this month's renewals.
    money: [{ day: "2026-12-02", cents: 4000 }, { day: "2026-12-04", cents: 10000 }],
  });
  const clarksville = summarizeMonth({
    days,
    today: "2026-12-15",
    invoices: [inv("2026-12-02", "PAID", 6000, 6000), inv("2026-12-10", "FAILED", 6000)],
    toBill: [{ day: "2026-12-31", cents: 6000 }],
    money: [],
  });

  it("adds the locations up", () => {
    expect(recurringThisMonth([louisville, clarksville])).toEqual({
      due: 9,
      // 16,000 in hand and 26,000 not charged yet. The 16,000 past due, 6,000 written off and 6,000 refunded are not expected.
      expectedCents: 42000,
      collectedCents: 16000,
      firstPayments: 0,
      firstPaymentCents: 0,
      failed: 2,
      failedCents: 16000,
      toComeCents: 26000,
      writtenOffCents: 6000,
      refundedCents: 6000,
    });
  });

  it("expects only what is in hand and what is still to be charged, never a past due renewal", () => {
    const t = recurringThisMonth([louisville, clarksville]);
    expect(t.expectedCents).toBe(t.collectedCents + t.toComeCents);
    expect(t.expectedCents + t.failedCents + t.writtenOffCents + t.refundedCents).toBe(louisville.month.dueCents + clarksville.month.dueCents);
  });

  it("is all zero with nothing to add", () => {
    expect(recurringThisMonth([])).toMatchObject({ due: 0, expectedCents: 0, collectedCents: 0, failedCents: 0 });
  });
});

describe("yearOutlook", () => {
  // Two and a half years of steady revenue with a busier winter.
  const history: MonthValue[] = [];
  for (let i = 0; i < 35; i++) {
    const y = 2024 + Math.floor(i / 12);
    const m = (i % 12) + 1;
    history.push({ ym: `${y}-${String(m).padStart(2, "0")}`, value: 20000 + i * 100 + (m === 12 || m <= 2 ? 6000 : 0) });
  }
  const finished2026 = history.filter((h) => h.ym.startsWith("2026")).reduce((s, h) => s + h.value, 0);

  it("is the finished months plus this month, which cannot finish below what is already in", () => {
    const o = yearOutlook({ history, currentYm: "2026-12", toDate: 60000, progress: 0.5 })!;
    expect(o).toMatchObject({ year: 2026, finished: finished2026, finishedMonths: 11, forecastMonths: 1 });
    expect(o.forecast).toBeGreaterThanOrEqual(60000);
    expect(o.expected).toBeCloseTo(o.finished + o.forecast, 6);
    expect(o.low).toBeLessThanOrEqual(o.expected);
    expect(o.high).toBeGreaterThanOrEqual(o.expected);
  });

  it("matches the Forecast tab's own sum for the year", () => {
    const points = forecastMonthly(history, 13).points.map((p) => ({ ...p }));
    points[0] = blendCurrentMonth(points[0], { toDate: 9000, progress: 0.48, mode: "sum", previous: history[history.length - 1].value });
    const tab = yearTotals(history, points, "sum").find((y) => y.year === 2026)!;
    const o = yearOutlook({ history, currentYm: "2026-12", toDate: 9000, progress: 0.48 })!;
    expect(o.expected).toBeCloseTo(tab.total, 6);
    expect(o.low).toBeCloseTo(tab.low, 6);
    expect(o.high).toBeCloseTo(tab.high, 6);
  });

  it("forecasts the months still to come early in a year", () => {
    const o = yearOutlook({ history: history.slice(0, 26), currentYm: "2026-03", toDate: 5000, progress: 0.2 })!;
    expect(o).toMatchObject({ year: 2026, finishedMonths: 2, forecastMonths: 10 });
    expect(o.expected).toBeGreaterThan(o.finished + 9 * 15000);
  });

  it("has nothing to say without a finished month", () => {
    expect(yearOutlook({ history: [], currentYm: "2026-12", toDate: 100, progress: 0.5 })).toBeNull();
  });
});

describe("visitsPerMember", () => {
  it("is this month's check-ins over the members there are now, with where it is heading", () => {
    const v = visitsPerMember({ visits: 1200, members: 500, progress: 0.5 });
    expect(v.soFar).toBeCloseTo(2.4);
    expect(v.pace).toBeCloseTo(4.8);
  });

  it("gives no pace in the first days of a month and nothing at all without members", () => {
    expect(visitsPerMember({ visits: 30, members: 500, progress: 0.05 })).toEqual({ soFar: 0.06, pace: null });
    expect(visitsPerMember({ visits: 30, members: 0, progress: 0.5 })).toEqual({ soFar: null, pace: null });
  });
});

describe("memberLifetimeValue", () => {
  const months = [
    { ym: "2026-05", active: 400, churnPct: null },
    { ym: "2026-06", active: 410, churnPct: 4 },
    { ym: "2026-07", active: 420, churnPct: 6 },
    { ym: "2026-08", active: 430, churnPct: 5 },
    { ym: "2026-09", active: 440, churnPct: 5 },
    { ym: "2026-10", active: 450, churnPct: 4 },
    { ym: "2026-11", active: 500, churnPct: 6 },
    { ym: "2026-12", active: 520, churnPct: 1 }, // the month in progress is left out
  ];
  const net: MonthValue[] = [{ ym: "2026-11", value: 5_000_000 }, { ym: "2026-12", value: 2_000_000 }];

  it("is last month's revenue a member, for as long as an average member stays", () => {
    const v = memberLifetimeValue({ months, net, currentYm: "2026-12" });
    expect(v).toMatchObject({ ym: "2026-11", members: 500, perMemberCents: 10000 });
    expect(v.lifetimeMonths).toBeCloseTo(20); // 5% leaving a month
    expect(v.valueCents).toBeCloseTo(200000);
  });

  it("has no value when nobody has left or there was no revenue", () => {
    expect(memberLifetimeValue({ months: months.map((m) => ({ ...m, churnPct: 0 })), net, currentYm: "2026-12" })).toMatchObject({ lifetimeMonths: null, valueCents: null });
    expect(memberLifetimeValue({ months, net: [], currentYm: "2026-12" })).toMatchObject({ perMemberCents: 0, valueCents: null });
  });
});
