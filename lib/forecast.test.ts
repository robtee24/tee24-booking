import { describe, expect, it } from "vitest";
import {
  addMonths, backtest, blendCurrentMonth, fillMonths, forecastMonthly, monthLabel, seasonalFactors, trimLeadingZeros, yearTotals, ymOf, type MonthValue,
} from "./forecast";

/** `n` months starting at `from`, each valued by `f(index, calendarMonth)`. */
function series(from: string, n: number, f: (i: number, month: number) => number): MonthValue[] {
  return Array.from({ length: n }, (_, i) => {
    const ym = addMonths(from, i);
    return { ym, value: f(i, Number(ym.slice(5)) - 1) };
  });
}

describe("month helpers", () => {
  it("steps across a year end in both directions", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(ymOf(new Date(Date.UTC(2026, 11, 11)))).toBe("2026-12");
  });

  it("labels a month so it cannot be read as a day of the month", () => {
    expect(monthLabel("2026-12")).toBe("Dec '26");
  });

  it("fills missing months with zero and drops the empty run before a series starts", () => {
    const filled = fillMonths([{ ym: "2026-02", value: 5 }, { ym: "2026-04", value: 7 }], "2026-01", "2026-05");
    expect(filled.map((m) => m.value)).toEqual([0, 5, 0, 7, 0]);
    expect(trimLeadingZeros(filled).map((m) => m.ym)).toEqual(["2026-02", "2026-03", "2026-04", "2026-05"]);
  });
});

describe("forecastMonthly", () => {
  it("returns nothing without history", () => {
    expect(forecastMonthly([], 12).points).toEqual([]);
  });

  it("carries a steady series forward at the same level, month after month, with no gaps", () => {
    const fc = forecastMonthly(series("2024-01", 30, () => 1000), 14);
    expect(fc.points).toHaveLength(14);
    expect(fc.points[0].ym).toBe("2026-07");
    expect(fc.points[13].ym).toBe("2027-08");
    for (const p of fc.points) {
      expect(p.value).toBeCloseTo(1000, 0);
      expect(p.low).toBeLessThanOrEqual(p.value);
      expect(p.high).toBeGreaterThanOrEqual(p.value);
    }
    expect(Math.abs(fc.annualGrowth)).toBeLessThan(0.01);
  });

  it("picks up a time-of-year pattern once there are two years of history", () => {
    // January is double an ordinary month, July half.
    const shape = (month: number) => (month === 0 ? 2 : month === 6 ? 0.5 : 1);
    const history = series("2023-01", 36, (_i, month) => 1000 * shape(month));
    const fc = forecastMonthly(history, 12);
    expect(fc.method).toBe("seasonal");
    const at = (ym: string) => fc.points.find((p) => p.ym === ym)!.value;
    expect(at("2026-01")).toBeGreaterThan(at("2026-03") * 1.6);
    expect(at("2026-07")).toBeLessThan(at("2026-03") * 0.7);
    const factors = seasonalFactors(history.map((h) => h.value), 0)!;
    expect(factors[0]).toBeGreaterThan(factors[6]);
  });

  it("does not claim a yearly pattern from a short history", () => {
    expect(forecastMonthly(series("2026-01", 8, (i) => 100 + i * 10), 6).method).toBe("trend");
    expect(forecastMonthly(series("2026-01", 3, () => 100), 6).method).toBe("average");
  });

  it("applies a growth figure the admin sets", () => {
    const history = series("2024-01", 30, () => 1000);
    const up = forecastMonthly(history, 24, { annualGrowth: 0.2 });
    expect(up.annualGrowth).toBe(0.2);
    expect(up.points[11].value).toBeCloseTo(1200, -1);
    expect(up.points[23].value).toBeCloseTo(1440, -1);
    const down = forecastMonthly(history, 12, { annualGrowth: -0.1 });
    expect(down.points[11].value).toBeCloseTo(900, -1);
  });

  it("widens the likely range the further out it goes, and never forecasts below zero", () => {
    const fc = forecastMonthly(series("2024-01", 30, (i) => 500 + (i % 2 ? 120 : -120)), 24);
    const width = (i: number) => fc.points[i].high - fc.points[i].low;
    expect(width(23)).toBeGreaterThan(width(0));
    const falling = forecastMonthly(series("2025-01", 12, (i) => Math.max(0, 1000 - i * 90)), 36);
    for (const p of falling.points) expect(p.low).toBeGreaterThanOrEqual(0);
  });

  it("rounds head counts to whole numbers", () => {
    const fc = forecastMonthly(series("2025-01", 12, (i) => 100 + i * 3.3), 6, { integer: true });
    for (const p of fc.points) expect(Number.isInteger(p.value)).toBe(true);
  });
});

describe("backtest", () => {
  it("scores a steady series as an accurate forecast", () => {
    const test = backtest(series("2024-01", 30, () => 1000), 6)!;
    expect(test.months).toBe(6);
    expect(test.averageMissPct).toBeLessThan(1);
    expect(Math.abs(test.totalMissPct)).toBeLessThan(1);
  });

  it("declines when there is too little history to hide any of it", () => {
    expect(backtest(series("2026-01", 5, () => 100), 6)).toBeNull();
  });
});

describe("yearTotals", () => {
  const history = [{ ym: "2025-11", value: 10 }, { ym: "2025-12", value: 20 }, { ym: "2026-01", value: 30 }];
  const forecast = [{ ym: "2026-02", value: 40, low: 30, high: 50 }, { ym: "2027-01", value: 60, low: 40, high: 90 }];

  it("adds months up for money and visits", () => {
    const years = yearTotals(history, forecast, "sum");
    expect(years.map((y) => [y.year, y.actual, y.forecast, y.total])).toEqual([[2025, 30, 0, 30], [2026, 30, 40, 70], [2027, 0, 60, 60]]);
    expect(years[1].low).toBe(60);
    expect(years[1].high).toBe(80);
    expect(years[1].actualMonths).toBe(1);
    expect(years[1].forecastMonths).toBe(1);
  });

  it("takes the year-end figure for head counts", () => {
    const years = yearTotals(history, forecast, "last");
    expect(years.map((y) => [y.year, y.total])).toEqual([[2025, 20], [2026, 40], [2027, 60]]);
  });
});

describe("blendCurrentMonth", () => {
  const model = { ym: "2026-12", value: 60_000, low: 50_000, high: 72_000 };

  it("leaves the forecast alone in the first days of a month, apart from never going below what is in", () => {
    expect(blendCurrentMonth(model, { toDate: 900, progress: 0.03, mode: "sum", previous: 40_000 })).toEqual(model);
    const ahead = blendCurrentMonth(model, { toDate: 65_000, progress: 0.05, mode: "sum", previous: 40_000 });
    expect(ahead.value).toBe(65_000);
    expect(ahead.low).toBe(65_000);
    expect(ahead.high).toBe(72_000);
  });

  it("moves a running total toward the pace so far, more so as the month goes on", () => {
    // A third of the way in with 15,000 taken: the pace points at 45,000.
    const third = blendCurrentMonth(model, { toDate: 15_000, progress: 1 / 3, mode: "sum", previous: 40_000 });
    expect(third.value).toBeCloseTo(55_000, 0);
    const late = blendCurrentMonth(model, { toDate: 40_500, progress: 0.9, mode: "sum", previous: 40_000 });
    expect(late.value).toBeCloseTo(46_500, 0);
    expect(late.high - late.low).toBeLessThan(third.high - third.low);
    expect(late.low).toBeGreaterThanOrEqual(40_500);
  });

  it("carries a head count on at the rate it has changed so far this month", () => {
    const members = { ym: "2026-12", value: 686, low: 610, high: 772 };
    // 501 at the end of last month, 535 now, a third of the way in: heading for about 603.
    const p = blendCurrentMonth(members, { toDate: 535, progress: 1 / 3, mode: "last", previous: 501, integer: true });
    expect(p.value).toBe(658);
    expect(Number.isInteger(p.low) && Number.isInteger(p.high)).toBe(true);
    expect(p.low).toBeLessThan(p.value);
    expect(p.high).toBeGreaterThan(p.value);
  });

  it("settles on the actual figure when the month is over", () => {
    const done = blendCurrentMonth(model, { toDate: 51_234, progress: 1, mode: "sum", previous: 40_000 });
    expect(done).toEqual({ ym: "2026-12", value: 51_234, low: 51_234, high: 51_234 });
  });
});
