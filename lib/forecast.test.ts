import { describe, expect, it } from "vitest";
import {
  addMonths, backtest, backtestParts, blendCurrentMonth, fillMonths, forecastMonthly, forecastParts, lastYearShape, monthLabel, pooledSeasonalFactors, rampUpMonths,
  seasonalFactors, trimLeadingZeros, yearTotals, ymOf, type MonthValue,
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

/* ── Opening months, short records, several locations ─────────────────────── */

/** Winter is busy, autumn quiet: the calendar of an established location. */
const CALENDAR = [1.5, 1.4, 1.1, 0.9, 0.9, 0.9, 0.8, 0.8, 0.7, 0.7, 1.0, 1.3];
const calendar = (month: number) => CALENDAR[month];

describe("rampUpMonths", () => {
  const history = series("2025-04", 20, (i) => 100 + i);

  it("is everything before the opening month and the six months from it", () => {
    // Opened May 2025: April's pre-sales, then May to October.
    expect(rampUpMonths(history, "2025-05")).toEqual(["2025-04", "2025-05", "2025-06", "2025-07", "2025-08", "2025-09", "2025-10"]);
  });

  it("counts from the first month with anything in it when no opening date is recorded", () => {
    expect(rampUpMonths(history, null)).toEqual(["2025-04", "2025-05", "2025-06", "2025-07", "2025-08", "2025-09"]);
    expect(rampUpMonths([{ ym: "2025-03", value: 0 }, ...history], undefined)[0]).toBe("2025-03");
    expect(rampUpMonths([], "2025-05")).toEqual([]);
  });

  it("is over once the location has been open six months", () => {
    expect(rampUpMonths(series("2026-01", 11, () => 100), "2020-01")).toEqual([]);
  });
});

describe("a location's opening months", () => {
  // Opens in May 2025, fills up over six months, then trades at 1,000 a month times the calendar.
  const opening = [50, 200, 400, 600, 750, 850, 950];
  const history = series("2025-04", 20, (i, month) => Math.round((i < 7 ? opening[i] : 1000) * calendar(month)));
  const rampUp = rampUpMonths(history, "2025-05");

  it("are not read as growth", () => {
    const naive = forecastMonthly(history, 12);
    const fc = forecastMonthly(history, 12, { rampUp, seasonal: CALENDAR });
    expect(fc.settledMonths).toBe(13);
    expect(Math.abs(fc.annualGrowth)).toBeLessThan(0.03);
    expect(fc.level).toBeGreaterThan(950);
    expect(fc.level).toBeLessThan(1050);
    // Left to itself, the short record has no season, and reads the quiet months after its first winter as a decline.
    expect(naive.method).toBe("trend");
    expect(naive.annualGrowth).toBeLessThan(-0.1);
  });

  it("do not stop the forecast following the time of year", () => {
    const fc = forecastMonthly(history, 13, { rampUp, seasonal: CALENDAR });
    expect(fc.method).toBe("seasonal");
    const at = (ym: string) => fc.points.find((p) => p.ym === ym)!.value;
    expect(at("2027-01")).toBeGreaterThan(at("2027-09") * 1.8);
    expect(at("2027-01")).toBeCloseTo(1500, -2);
    expect(at("2027-09")).toBeCloseTo(700, -2);
  });

  it("are left out of the season a long record works out for itself", () => {
    // Three years; the first six months are a climb from nothing.
    const long = series("2023-01", 42, (i, month) => Math.round((i < 6 ? 150 * (i + 1) : 1000) * calendar(month)));
    const clean = seasonalFactors(long.map((h) => h.value), 0, long.map((_h, i) => i < 6))!;
    CALENDAR.forEach((f, i) => expect(clean[i]).toBeCloseTo(f / 1.0, 1));
    const fc = forecastMonthly(long, 12, { rampUp: rampUpMonths(long, "2023-01") });
    expect(fc.seasonSource).toBe("own");
    expect(Math.abs(fc.annualGrowth)).toBeLessThan(0.02);
  });

  it("are all there is to go on while the location is still opening", () => {
    const young = history.slice(0, 5);
    const fc = forecastMonthly(young, 6, { rampUp: rampUpMonths(young, "2025-05"), seasonal: CALENDAR });
    expect(fc.settledMonths).toBe(0);
    expect(fc.points).toHaveLength(6);
    for (const p of fc.points) expect(p.value).toBeGreaterThan(0);
  });
});

describe("a location with a short record", () => {
  it("follows the calendar it is given as it is, with under a settled year", () => {
    const history = series("2026-01", 9, (_i, month) => 1000 * calendar(month));
    const fc = forecastMonthly(history, 6, { seasonal: CALENDAR });
    expect(fc.seasonSource).toBe("borrowed");
    expect(fc.seasonal).toEqual(CALENDAR);
  });

  it("mixes its own settled year half and half with the calendar it is given", () => {
    // Its own year has a busy June, which the calendar knows nothing about.
    const own = (month: number) => (month === 5 ? 1.6 : 1) * calendar(month);
    const history = series("2025-12", 12, (_i, month) => 1000 * own(month));
    const fc = forecastMonthly(history, 12, { seasonal: CALENDAR });
    expect(fc.seasonSource).toBe("blended");
    const june = fc.seasonal[5] / fc.seasonal[4];
    // Between what the calendar says (June = May) and what its own year says (June = 1.6 × May).
    expect(june).toBeGreaterThan(1.15);
    expect(june).toBeLessThan(1.45);
    expect(fc.seasonal.reduce((s, f) => s + f, 0) / 12).toBeCloseTo(1, 6);
    // All its own year, or none of it, on request.
    expect(forecastMonthly(history, 12, { seasonal: CALENDAR, ownYearWeight: 0 }).seasonal[5] / CALENDAR[5]).toBeCloseTo(1, 1);
  });

  it("is less sure the further its own year sits from the calendar it is given", () => {
    const like = series("2025-12", 12, (_i, month) => 1000 * calendar(month));
    const unlike = series("2025-12", 12, (_i, month) => 1000 * calendar(month) * (month % 2 ? 1.3 : 0.75));
    const width = (h: MonthValue[]) => {
      const p = forecastMonthly(h, 6, { seasonal: CALENDAR }).points[5];
      return (p.high - p.low) / p.value;
    };
    expect(width(unlike)).toBeGreaterThan(width(like) * 2);
  });

  it("uses its own pattern alone once it has two settled years", () => {
    const history = series("2023-01", 36, (_i, month) => 1000 * calendar(month));
    const fc = forecastMonthly(history, 12, { seasonal: new Array(12).fill(1) });
    expect(fc.seasonSource).toBe("own");
    expect(fc.seasonal[0]).toBeGreaterThan(1.3);
  });

  it("reads one year's shape month by month", () => {
    const shape = lastYearShape(series("2025-11", 13, (_i, month) => 100 * calendar(month)).map((h) => h.value), 10)!;
    CALENDAR.forEach((f, i) => expect(shape[i]).toBeCloseTo(f, 1));
    expect(lastYearShape([1, 2, 3], 0)).toBeNull();
  });
});

describe("pooledSeasonalFactors", () => {
  it("is the pattern of the locations that have settled months to show, and nothing until every month has been seen", () => {
    const old = series("2023-01", 40, (_i, month) => 2000 * calendar(month));
    const young = series("2025-04", 20, (i, month) => (i < 7 ? 100 * (i + 1) : 900) * calendar(month));
    const pooled = pooledSeasonalFactors([{ history: old }, { history: young, rampUp: rampUpMonths(young, "2025-05") }])!;
    CALENDAR.forEach((f, i) => expect(pooled[i]).toBeCloseTo(f, 1));
    expect(pooledSeasonalFactors([{ history: young, rampUp: rampUpMonths(young, "2025-05") }])).toBeNull();
    expect(pooledSeasonalFactors([])).toBeNull();
  });
});

describe("forecastParts", () => {
  const old = { label: "Old", history: series("2023-01", 47, (_i, month) => Math.round(2000 * calendar(month))), toDate: 900 };
  const youngHistory = series("2025-04", 20, (i, month) => Math.round((i < 7 ? 120 * (i + 1) : 900) * calendar(month)));
  const young = { label: "Young", history: youngHistory, rampUp: rampUpMonths(youngHistory, "2025-05"), toDate: 500 };

  it("is one location's own forecast when there is only one", () => {
    const one = forecastParts([old], "2027-12");
    const direct = forecastMonthly(old.history, 13);
    expect(one.points).toEqual(direct.points);
    expect(one.parts).toHaveLength(1);
  });

  it("forecasts each location on its own and adds them up, range and all", () => {
    const all = forecastParts([old, young], "2028-12", { integer: true });
    expect(all.parts.map((f) => f.seasonSource)).toEqual(["own", "blended"]);
    expect(all.points[0].ym).toBe("2026-12");
    expect(all.points.at(-1)!.ym).toBe("2028-12");
    all.points.forEach((p, i) => {
      expect(p.value).toBe(all.parts[0].points[i].value + all.parts[1].points[i].value);
      expect(p.low).toBe(all.parts[0].points[i].low + all.parts[1].points[i].low);
      expect(p.high).toBe(all.parts[0].points[i].high + all.parts[1].points[i].high);
    });
    expect(all.level).toBeCloseTo(all.parts[0].level + all.parts[1].level, 6);
    // The new location's winter comes from the old one's calendar and its own year.
    const at = (ym: string) => all.parts[1].points.find((p) => p.ym === ym)!.value;
    expect(at("2027-01")).toBeGreaterThan(at("2027-09") * 1.7);
  });

  it("gives the same figure for a location whether it is looked at alone or as part of the total", () => {
    const all = forecastParts([old, young], "2027-12");
    const alone = forecastParts([young], "2027-12", { seasonal: pooledSeasonalFactors([old, young]) });
    expect(alone.points).toEqual(all.parts[1].points);
  });

  it("leans the month in progress on each location's pace, and never goes below what is already in", () => {
    const current = { ym: "2026-12", progress: 0.9, mode: "sum" as const };
    const all = forecastParts([{ ...old, toDate: 9000 }, { ...young, toDate: 4000 }], "2027-03", { current });
    expect(all.points[0].value).toBeGreaterThanOrEqual(13000);
    expect(all.points[0].value).toBeCloseTo(all.parts[0].points[0].value + all.parts[1].points[0].value, 6);
    // Later months are not touched.
    expect(all.points[1].value).toBeCloseTo(forecastParts([old, young], "2027-03").points[1].value, 6);
  });

  it("applies a growth assumption to every location", () => {
    const all = forecastParts([old, young], "2027-12", { annualGrowth: 0.1 });
    expect(all.annualGrowth).toBeCloseTo(0.1, 6);
    expect(forecastParts([], "2027-12").points).toEqual([]);
  });
});

describe("backtestParts", () => {
  const old = { history: series("2023-01", 47, (_i, month) => Math.round(2000 * calendar(month))) };
  const youngHistory = series("2025-04", 20, (i, month) => Math.round((i < 7 ? 120 * (i + 1) : 900) * calendar(month)));
  const young = { history: youngHistory, rampUp: rampUpMonths(youngHistory, "2025-05") };

  it("hides the last six months of every location and compares the totals", () => {
    const t = backtestParts([old, young], 6)!;
    expect(t.rows.map((r) => r.ym)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(t.rows[0].actual).toBe(old.history.at(-6)!.value);
    expect(t.averageMissPct).toBeLessThan(10);
    // Two locations with records long enough to be tested the way they are forecast.
    const both = backtestParts([old, { history: old.history.map((h) => ({ ym: h.ym, value: h.value / 2 })) }], 6)!;
    expect(both).toMatchObject({ tested: 2, of: 2 });
    expect(both.rows[0].actual).toBe(old.history.at(-6)!.value * 1.5);
  });

  it("says how many locations it could test", () => {
    // The young location is forecast from its own year now, which the months before the hidden six cannot do.
    expect(backtestParts([old, young], 6)).toMatchObject({ tested: 1, of: 2 });
    expect(backtestParts([young], 6, { seasonal: CALENDAR })).toBeNull();
  });

  it("leaves out a location with too few settled months to be tested fairly", () => {
    const newer = { history: youngHistory.slice(0, 15), rampUp: young.rampUp };
    // 15 months, 7 of them opening months: only two settled months are left once six are hidden.
    expect(backtestParts([newer], 6, { seasonal: CALENDAR })).toBeNull();
    const t = backtestParts([old, newer], 6)!;
    expect(t.rows.at(-1)!.actual).toBe(old.history.at(-1)!.value);
  });
});
