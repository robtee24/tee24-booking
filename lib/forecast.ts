/**
 * Monthly forecasting for the organization overview. Pure: no database, safe on the server and in the browser.
 *
 * The method is the textbook one for a seasonal business (classical multiplicative decomposition):
 *
 *   1. Seasonality: how each calendar month usually compares with an average month. Each month is divided by
 *      the average of the 12 months around it, so growth during the year does not get mistaken for season.
 *   2. Level: the last three months with the season taken out. This is "where the business is now".
 *   3. Trend: the slope of the last 12 season-adjusted months. It fades out, so one good year is not
 *      extrapolated forever.
 *   4. Forecast = level, moved along the trend, multiplied by that month's seasonal factor.
 *
 * The likely range comes from how far the last year's months sat from their own trend line, and widens the
 * further out the forecast goes.
 *
 * Two things keep a new location from throwing this off:
 *
 *   - Opening months. A location takes about six months to reach normal trading. Those months say how fast it
 *     filled up, not what a normal month or a normal season looks like, so they are left out of the season,
 *     the level, the trend and the range (`rampUp`).
 *   - A short record. It takes two settled years to see a location's own season. Until then it follows the
 *     calendar of the locations that have one (`seasonal`): as it is with under a settled year, and mixed
 *     half and half with its own year once it has one.
 *
 * Several locations are forecast one by one and added up (`forecastParts`), so they always add up to the total.
 */

export type MonthValue = { ym: string; value: number };
export type ForecastPoint = { ym: string; value: number; low: number; high: number };
export type ForecastMethod = "seasonal" | "trend" | "average" | "none";

/** Where the time-of-year pattern came from. */
export type SeasonSource =
  /** The series' own history: two settled years or more. */
  | "own"
  /** Half its own last settled year, half the calendar it was given: a settled year, but not yet two. */
  | "blended"
  /** The calendar it was given, as it is: under a year of settled months. */
  | "borrowed"
  | "none";

export type Forecast = {
  method: ForecastMethod;
  seasonSource: SeasonSource;
  /** Months the level, trend and range were worked out from (history less the opening months). */
  settledMonths: number;
  points: ForecastPoint[];
  /** Where the series is now, season taken out. */
  level: number;
  /** Growth the forecast assumes over its first 12 months, as a fraction (0.08 = 8%). */
  annualGrowth: number;
  /** Seasonal factor per calendar month (1 = an average month). Index 0 is January. */
  seasonal: number[];
  /** Typical distance of a month from its trend, as a fraction. */
  noise: number;
  /** Months of history used. */
  months: number;
};

export type ForecastOptions = {
  /** Replace the fitted trend with a fixed yearly growth rate (0.1 = 10% a year, compounding). */
  annualGrowth?: number | null;
  /** Seasonal factors to use when the series is too short to work out its own (index 0 = January). */
  seasonal?: number[] | null;
  /** Months ("YYYY-MM") when the business, or a part of it, was still opening. Left out of everything that is fitted. */
  rampUp?: string[] | null;
  /** See `OWN_YEAR_WEIGHT`. */
  ownYearWeight?: number;
  /** Round values to whole numbers (head counts, visits). */
  integer?: boolean;
  /** Skip the self-test that widens the likely range (used by the self-test itself). */
  skipSelfTest?: boolean;
};

/** Months needed before a series can show its own seasonality: two full years. */
export const SEASONAL_MIN_MONTHS = 24;
/** How long a new location takes to reach normal trading. */
export const RAMP_UP_MONTHS = 6;
/**
 * How much a location's one settled year counts against the calendar it is given. One year is one look at
 * each month, good and bad luck included, so it gets half the say.
 */
export const OWN_YEAR_WEIGHT = 0.5;
const TREND_WINDOW = 12;
/** Each further month keeps this share of the trend, so growth fades instead of compounding forever. */
const TREND_DAMPING = 0.9;
/** Most a fitted trend may move the level in a year, either way. */
const MAX_FITTED_GROWTH = 0.6;
const MIN_NOISE = 0.03;
const MAX_NOISE = 0.4;
/** 80% of outcomes for a normal error sit within this many standard deviations. */
const RANGE_Z = 1.28;
const SELF_TEST_MONTHS = 6;

/* ── Month arithmetic on "YYYY-MM" keys ───────────────────────────────────── */

export function monthIndex(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return y * 12 + (m - 1);
}

export function ymFromIndex(index: number): string {
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function addMonths(ym: string, n: number): string {
  return ymFromIndex(monthIndex(ym) + n);
}

export function ymOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" → "Mar 26". */
export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return `${MONTH_NAMES[m - 1]} '${String(y).slice(-2)}`;
}

/** Every month from `from` to `to` inclusive, with 0 where a month has no row. */
export function fillMonths(rows: MonthValue[], from: string, to: string): MonthValue[] {
  const byYm = new Map(rows.map((r) => [r.ym, r.value]));
  const out: MonthValue[] = [];
  for (let i = monthIndex(from); i <= monthIndex(to); i++) {
    const ym = ymFromIndex(i);
    out.push({ ym, value: byYm.get(ym) ?? 0 });
  }
  return out;
}

/** Drop the empty months before a series starts (a location that opened later). */
export function trimLeadingZeros(rows: MonthValue[]): MonthValue[] {
  const first = rows.findIndex((r) => r.value > 0);
  return first <= 0 ? rows : rows.slice(first);
}

/* ── Pieces ───────────────────────────────────────────────────────────────── */

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/**
 * The months a series was still opening: anything before the opening month (pre-sales), and the first
 * `months` from it. `openedYm` is the month the doors opened; without it, the first month with anything in it.
 */
export function rampUpMonths(history: MonthValue[], openedYm?: string | null, months = RAMP_UP_MONTHS): string[] {
  const first = history.find((h) => h.value > 0)?.ym;
  if (!first || months <= 0) return [];
  const settledFrom = addMonths(openedYm && /^\d{4}-\d{2}$/.test(openedYm) ? openedYm : first, months);
  return history.filter((h) => h.ym < settledFrom).map((h) => h.ym);
}

/**
 * Each month as a share of the 12 months centred on it. A month is left out when any of those 13 months is
 * marked in `skip` (an opening month), so a location filling up is not mistaken for a season.
 */
function seasonalRatios(values: number[], skip?: boolean[]): { t: number; ratio: number }[] {
  const n = values.length;
  const out: { t: number; ratio: number }[] = [];
  for (let t = 6; t <= n - 7; t++) {
    if (skip) {
      let touched = false;
      for (let k = t - 6; k <= t + 6 && !touched; k++) touched = skip[k] === true;
      if (touched) continue;
    }
    // Average of the 12 months centred on t (half weight on the two ends, so it is centred on a month).
    let total = 0.5 * values[t - 6] + 0.5 * values[t + 6];
    for (let k = t - 5; k <= t + 5; k++) total += values[k];
    const around = total / 12;
    if (around > 0) out.push({ t, ratio: values[t] / around });
  }
  return out;
}

/** Twelve factors that average 1, each kept within sensible bounds. Null when a calendar month has nothing to go on. */
function factorsFrom(sums: number[], weights: number[]): number[] | null {
  if (weights.some((w) => w === 0)) return null;
  const raw = sums.map((s, i) => s / weights[i]);
  const avg = mean(raw);
  if (avg <= 0) return null;
  return raw.map((r) => Math.min(3, Math.max(0.3, r / avg)));
}

/**
 * Seasonal factor for each calendar month, or null when there is not enough history.
 * `firstMonth` is the calendar month (0–11) of values[0]; `skip` marks opening months to leave out.
 */
export function seasonalFactors(values: number[], firstMonth: number, skip?: boolean[]): number[] | null {
  const n = values.length;
  if (n < SEASONAL_MIN_MONTHS) return null;
  const sums = new Array<number>(12).fill(0);
  const weights = new Array<number>(12).fill(0);
  for (const { t, ratio } of seasonalRatios(values, skip)) {
    const month = (firstMonth + t) % 12;
    const weight = 1 + t / n; // recent years count for more
    sums[month] += weight * ratio;
    weights[month] += weight;
  }
  return factorsFrom(sums, weights);
}

/**
 * One calendar for a group of series (the locations of a business), from every settled month any of them has.
 * This is what a location with a short record follows. Null until every calendar month has been seen settled.
 */
export function pooledSeasonalFactors(series: Array<{ history: MonthValue[]; rampUp?: string[] | null }>): number[] | null {
  const usable = series.filter((s) => s.history.length > 0);
  if (usable.length === 0) return null;
  const earliest = Math.min(...usable.map((s) => monthIndex(s.history[0].ym)));
  const latest = Math.max(...usable.map((s) => monthIndex(s.history[s.history.length - 1].ym)));
  const sums = new Array<number>(12).fill(0);
  const weights = new Array<number>(12).fill(0);
  for (const s of usable) {
    const ramp = new Set(s.rampUp ?? []);
    const start = monthIndex(s.history[0].ym);
    const ratios = seasonalRatios(s.history.map((h) => Math.max(0, h.value)), s.history.map((h) => ramp.has(h.ym)));
    for (const { t, ratio } of ratios) {
      const weight = 1 + (start + t - earliest) / (latest - earliest + 1); // recent years count for more
      sums[(start + t) % 12] += weight * ratio;
      weights[(start + t) % 12] += weight;
    }
  }
  return factorsFrom(sums, weights);
}

/**
 * The shape of one settled year: each of the last 12 months over their average (index 0 = January).
 * `month` is the calendar month (0–11) of values[0]. Null with under a year to go on.
 */
export function lastYearShape(values: number[], month: number): number[] | null {
  const n = values.length;
  if (n < 12) return null;
  const year = values.slice(-12);
  const avg = mean(year);
  if (avg <= 0) return null;
  const shape = new Array<number>(12).fill(1);
  year.forEach((v, i) => {
    shape[(month + n - 12 + i) % 12] = Math.min(3, Math.max(0.3, v / avg));
  });
  return shape;
}

/** Two calendars mixed, `weight` of the first (in proportions, so 2× and ½× meet at 1×), averaging 1. */
function blendSeasons(a: number[], b: number[], weight: number): number[] {
  const raw = a.map((f, i) => Math.exp(weight * Math.log(Math.max(0.01, f)) + (1 - weight) * Math.log(Math.max(0.01, b[i]))));
  const avg = mean(raw);
  return raw.map((r) => r / avg);
}

/** Least-squares line through y[0..n-1] against 0..n-1. */
function fitLine(y: number[]): { intercept: number; slope: number } {
  const n = y.length;
  if (n < 2) return { intercept: y[0] ?? 0, slope: 0 };
  const xBar = (n - 1) / 2;
  const yBar = mean(y);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xBar) * (y[i] - yBar);
    den += (i - xBar) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  return { intercept: yBar - slope * xBar, slope };
}

/** Sum of damping^1 … damping^h: how many months of trend have built up after h months. */
function dampedMonths(h: number): number {
  return (TREND_DAMPING * (1 - TREND_DAMPING ** h)) / (1 - TREND_DAMPING);
}

/* ── Forecast ─────────────────────────────────────────────────────────────── */

/**
 * Forecast the months after `history`.
 * `history` must be complete months, oldest first, with no gaps (see `fillMonths`). Leave the current,
 * unfinished month out.
 */
export function forecastMonthly(history: MonthValue[], horizon: number, opts: ForecastOptions = {}): Forecast {
  const n = history.length;
  const flat = new Array<number>(12).fill(1);
  if (n === 0 || horizon <= 0) return { method: "none", seasonSource: "none", settledMonths: 0, points: [], level: 0, annualGrowth: 0, seasonal: flat, noise: 0, months: n };

  const values = history.map((h) => Math.max(0, h.value));
  const firstMonth = monthIndex(history[0].ym) % 12;

  // Opening months are left out of everything that is fitted. What is left to fit on is the stretch after the
  // last of them, as long as there are three months of it; a location still opening has only its opening to go on.
  const ramp = new Set(opts.rampUp ?? []);
  const isRamp = history.map((h) => ramp.has(h.ym));
  const afterRamp = isRamp.lastIndexOf(true) + 1;
  const settled = n - afterRamp;
  const from = settled >= 3 ? afterRamp : 0;
  const m = n - from;

  const own = seasonalFactors(values, firstMonth, isRamp);
  const given = !own && opts.seasonal?.length === 12 ? opts.seasonal : null;
  // A short record follows the calendar it is given, mixed with its own year once it has a settled one.
  const ownYear = given && settled >= 12 ? lastYearShape(values.slice(from), (firstMonth + from) % 12) : null;
  const seasonal = own ?? (given ? (ownYear ? blendSeasons(ownYear, given, opts.ownYearWeight ?? OWN_YEAR_WEIGHT) : given) : flat);
  const seasonSource: SeasonSource = own ? "own" : given ? (ownYear ? "blended" : "borrowed") : "none";
  const method: ForecastMethod = own || given ? "seasonal" : m >= 6 ? "trend" : "average";

  const adjusted = values.map((v, t) => v / seasonal[(firstMonth + t) % 12]).slice(from);
  const window = adjusted.slice(-Math.min(TREND_WINDOW, m));
  const level = mean(adjusted.slice(-Math.min(3, m)));

  // Trend per month, as a share of the level. Under six months is too little to call a direction.
  let monthlyGrowth = 0;
  if (window.length >= 6 && level > 0) {
    const cap = MAX_FITTED_GROWTH / 12;
    monthlyGrowth = Math.min(cap, Math.max(-cap, fitLine(window).slope / level));
  }

  // How far the season-adjusted months sat from their own trend line. Where the season is half the series'
  // own year, that year would fit itself, so the months are measured against the calendar it was given alone:
  // how far the two disagree is how unsure the season is.
  const measured = ownYear && given ? values.map((v, t) => v / given[(firstMonth + t) % 12]).slice(from).slice(-window.length) : window;
  let noise = MIN_NOISE;
  if (measured.length >= 4) {
    const line = fitLine(measured);
    const errors = measured
      .map((v, i) => {
        const fitted = line.intercept + line.slope * i;
        return v > 0 && fitted > 0 ? Math.log(v / fitted) : null;
      })
      .filter((e): e is number => e != null);
    if (errors.length >= 3) {
      const variance = errors.reduce((s, e) => s + e * e, 0) / (errors.length - 2 || 1);
      noise = Math.min(MAX_NOISE, Math.max(MIN_NOISE, Math.sqrt(variance)));
    }
  }

  // Self-test: forecast the last six months from the months before them. If the method missed by more than
  // the trend line suggests, the range is widened to match what actually happened. It only counts when the
  // months before are enough to work the same way (the same source for the season): a test of a cruder
  // method says nothing about this one.
  if (!opts.skipSelfTest && (own ? n - SELF_TEST_MONTHS >= SEASONAL_MIN_MONTHS : m - SELF_TEST_MONTHS >= 6)) {
    const past = forecastMonthly(history.slice(0, n - SELF_TEST_MONTHS), SELF_TEST_MONTHS, { seasonal: opts.seasonal, rampUp: opts.rampUp, ownYearWeight: opts.ownYearWeight, skipSelfTest: true });
    const misses = (past.seasonSource === seasonSource ? past.points : [])
      .map((p, i) => {
        const actual = values[n - SELF_TEST_MONTHS + i];
        return actual > 0 && p.value > 0 ? Math.log(p.value / actual) : null;
      })
      .filter((e): e is number => e != null);
    if (misses.length >= 3) {
      const rms = Math.sqrt(misses.reduce((s, e) => s + e * e, 0) / misses.length);
      // The misses average a horizon of about three and a half months; scale back to one month.
      noise = Math.min(MAX_NOISE, Math.max(noise, rms / Math.sqrt(1 + (SELF_TEST_MONTHS + 1) / 8)));
    }
  }

  const fixed = opts.annualGrowth;
  const levelAt = (h: number) =>
    fixed != null ? level * (1 + fixed) ** (h / 12) : level * Math.max(0, 1 + monthlyGrowth * dampedMonths(h));
  const round = (v: number) => (opts.integer ? Math.round(v) : Math.round(v * 100) / 100);

  const lastIndex = monthIndex(history[n - 1].ym);
  const points: ForecastPoint[] = [];
  for (let h = 1; h <= horizon; h++) {
    const index = lastIndex + h;
    const value = Math.max(0, levelAt(h) * seasonal[index % 12]);
    const spread = RANGE_Z * noise * Math.sqrt(1 + h / 4);
    points.push({ ym: ymFromIndex(index), value: round(value), low: round(value * Math.exp(-spread)), high: round(value * Math.exp(spread)) });
  }

  return {
    method,
    seasonSource,
    settledMonths: settled,
    points,
    level,
    annualGrowth: fixed != null ? fixed : level > 0 ? levelAt(12) / level - 1 : 0,
    seasonal,
    noise,
    months: n,
  };
}

/* ── Several locations ────────────────────────────────────────────────────── */

/** One location's months, to be forecast on its own. */
export type ForecastPart = {
  label?: string;
  /** Finished months, oldest first, no gaps. Every part ends on the same month. */
  history: MonthValue[];
  /** Its opening months (see `rampUpMonths`). */
  rampUp?: string[] | null;
  /** The current month so far (a running total) or the figure as of now (a head count). */
  toDate?: number | null;
};

export type PartsOptions = {
  annualGrowth?: number | null;
  integer?: boolean;
  /**
   * The calendar a part with a short record follows. Left out, it is worked out from the parts themselves;
   * pass it when the parts are not the whole business (one location's own page).
   */
  seasonal?: number[] | null;
  /** The month in progress: its figure leans on the pace so far (see `blendCurrentMonth`). */
  current?: { ym: string; progress: number; mode: "sum" | "last" } | null;
};

export type PartsForecast = Forecast & { parts: Forecast[] };

/**
 * Forecast each part on its own, up to and including `endYm`, and add them up, so the locations always add
 * up to the total. With one part this is that part's forecast.
 */
export function forecastParts(parts: ForecastPart[], endYm: string, opts: PartsOptions = {}): PartsForecast {
  const usable = parts.filter((p) => p.history.length > 0);
  const flat = new Array<number>(12).fill(1);
  const none: PartsForecast = { method: "none", seasonSource: "none", settledMonths: 0, points: [], level: 0, annualGrowth: 0, seasonal: flat, noise: 0, months: 0, parts: [] };
  if (usable.length === 0) return none;
  const calendar = opts.seasonal !== undefined ? opts.seasonal : pooledSeasonalFactors(usable);

  const each = usable.map((part) => {
    const last = part.history[part.history.length - 1];
    const fc = forecastMonthly(part.history, monthIndex(endYm) - monthIndex(last.ym), { seasonal: calendar, rampUp: part.rampUp, annualGrowth: opts.annualGrowth, integer: opts.integer });
    const points = fc.points.map((p) => ({ ...p }));
    if (opts.current && part.toDate != null && points[0]?.ym === opts.current.ym) {
      points[0] = blendCurrentMonth(points[0], { toDate: part.toDate, progress: opts.current.progress, mode: opts.current.mode, previous: last.value, integer: opts.integer });
    }
    return { ...fc, points };
  });
  if (each.length === 1) return { ...each[0], parts: each };

  // Month by month, the parts added up. The range adds up too: locations in the same market have good and bad months together.
  const byMonth = new Map<string, ForecastPoint>();
  for (const fc of each) {
    for (const p of fc.points) {
      const t = byMonth.get(p.ym);
      if (t) {
        t.value += p.value;
        t.low += p.low;
        t.high += p.high;
      } else byMonth.set(p.ym, { ...p });
    }
  }
  const points = [...byMonth.values()].sort((a, b) => a.ym.localeCompare(b.ym));
  if (points.length === 0) return none;

  const level = each.reduce((s, f) => s + f.level, 0);
  const weighted = (pick: (f: Forecast) => number) => (level > 0 ? each.reduce((s, f) => s + f.level * pick(f), 0) / level : mean(each.map(pick)));
  const sources = new Set(each.map((f) => f.seasonSource));
  return {
    method: each.some((f) => f.method === "seasonal") ? "seasonal" : each.some((f) => f.method === "trend") ? "trend" : "average",
    seasonSource: sources.size === 1 ? each[0].seasonSource : each.some((f) => f.method === "seasonal") ? "blended" : "none",
    settledMonths: Math.max(...each.map((f) => f.settledMonths)),
    points,
    level,
    annualGrowth: weighted((f) => f.annualGrowth),
    seasonal: flat.map((_, i) => weighted((f) => f.seasonal[i])),
    noise: weighted((f) => f.noise),
    months: Math.max(...each.map((f) => f.months)),
    parts: each,
  };
}

/**
 * `backtest` for several parts: hide the last `holdout` months of each, forecast them from what came before
 * (the calendar included, unless one is given), add the parts up and compare. A part is left out of both
 * sides when it cannot be tested fairly: under six settled months before the hidden ones, or too few to
 * work the way its forecast does now (a location forecast from its own year cannot be tested on months
 * from before it had one). Null when none can.
 */
export function backtestParts(parts: ForecastPart[], holdout = 6, opts: { seasonal?: number[] | null; integer?: boolean } = {}): Backtest | null {
  const of = parts.filter((p) => p.history.length > 0).length;
  const trains = parts.filter((p) => p.history.length > holdout).map((p) => ({ part: p, train: { history: p.history.slice(0, p.history.length - holdout), rampUp: p.rampUp } }));
  if (trains.length === 0) return null;
  const calendar = opts.seasonal !== undefined ? opts.seasonal : pooledSeasonalFactors(trains.map((t) => t.train));
  const rows = new Map<string, { ym: string; actual: number; forecast: number }>();
  let tested = 0;
  for (const { part, train } of trains) {
    const fc = forecastMonthly(train.history, holdout, { seasonal: calendar, rampUp: train.rampUp, integer: opts.integer });
    // Fair only with six settled months to go on, and the same way of working as the forecast in use.
    const inUse = forecastMonthly(part.history, 1, { seasonal: calendar, rampUp: part.rampUp, skipSelfTest: true });
    if (fc.settledMonths < 6 || fc.seasonSource !== inUse.seasonSource) continue;
    tested++;
    part.history.slice(-holdout).forEach((a, i) => {
      const row = rows.get(a.ym) ?? { ym: a.ym, actual: 0, forecast: 0 };
      row.actual += a.value;
      row.forecast += fc.points[i]?.value ?? 0;
      rows.set(a.ym, row);
    });
  }
  if (tested === 0) return null;
  const list = [...rows.values()].sort((a, b) => a.ym.localeCompare(b.ym));
  const usable = list.filter((r) => r.actual > 0);
  if (!usable.length) return null;
  const actualTotal = usable.reduce((s, r) => s + r.actual, 0);
  const forecastTotal = usable.reduce((s, r) => s + r.forecast, 0);
  return {
    months: holdout,
    averageMissPct: (usable.reduce((s, r) => s + Math.abs(r.forecast - r.actual) / r.actual, 0) / usable.length) * 100,
    totalMissPct: ((forecastTotal - actualTotal) / actualTotal) * 100,
    rows: list,
    tested,
    of,
  };
}

/* ── Checks and roll-ups ──────────────────────────────────────────────────── */

/**
 * The month in progress. Early in the month the forecast is all there is to go on; by the end, what has
 * actually happened says more. So the two are mixed by how much of the month has gone: the model's figure
 * and the figure the month is heading for at its pace so far.
 *
 * "sum" (revenue, visits): pace is the running total stretched to a full month, and the month can never
 * finish below what is already in. "last" (members): pace carries the change since the last month end on
 * at the same rate. Nothing is changed in the first tenth of a month, when a pace means very little.
 */
export function blendCurrentMonth(
  point: ForecastPoint,
  opts: { toDate: number; progress: number; mode: "sum" | "last"; previous: number; integer?: boolean },
): ForecastPoint {
  const p = Math.min(1, Math.max(0, opts.progress));
  const round = (v: number) => (opts.integer ? Math.round(v) : v);
  const floor = opts.mode === "sum" ? Math.max(0, opts.toDate) : 0;
  let { value, low, high } = point;
  if (p >= 0.1) {
    const pace = opts.mode === "sum" ? opts.toDate / p : opts.toDate + ((opts.toDate - opts.previous) * (1 - p)) / p;
    const blended = Math.max(0, (1 - p) * point.value + p * pace);
    // The range closes in as the month runs out.
    low = blended - (point.value - point.low) * (1 - p);
    high = blended + (point.high - point.value) * (1 - p);
    value = blended;
  }
  value = Math.max(value, floor);
  low = Math.max(Math.min(low, value), floor);
  high = Math.max(high, value);
  return { ym: point.ym, value: round(value), low: round(low), high: round(high) };
}

export type Backtest = {
  months: number;
  averageMissPct: number;
  totalMissPct: number;
  rows: { ym: string; actual: number; forecast: number }[];
  /** With several locations: how many could be tested, and how many there are. */
  tested?: number;
  of?: number;
};

/**
 * Hide the last `holdout` months, forecast them from what came before, and compare.
 * Null when there is too little history to make a fair test.
 */
export function backtest(history: MonthValue[], holdout = 6, opts: ForecastOptions = {}): Backtest | null {
  if (history.length - holdout < SEASONAL_MIN_MONTHS && !opts.seasonal) return null;
  if (history.length - holdout < 6) return null;
  const train = history.slice(0, history.length - holdout);
  const actual = history.slice(-holdout);
  const fc = forecastMonthly(train, holdout, opts);
  const rows = actual.map((a, i) => ({ ym: a.ym, actual: a.value, forecast: fc.points[i]?.value ?? 0 }));
  const usable = rows.filter((r) => r.actual > 0);
  if (!usable.length) return null;
  const actualTotal = usable.reduce((s, r) => s + r.actual, 0);
  const forecastTotal = usable.reduce((s, r) => s + r.forecast, 0);
  return {
    months: holdout,
    averageMissPct: (usable.reduce((s, r) => s + Math.abs(r.forecast - r.actual) / r.actual, 0) / usable.length) * 100,
    totalMissPct: ((forecastTotal - actualTotal) / actualTotal) * 100,
    rows,
  };
}

export type YearTotal = {
  year: number;
  /** Total from finished months. */
  actual: number;
  /** Total from forecast months. */
  forecast: number;
  low: number;
  high: number;
  total: number;
  actualMonths: number;
  forecastMonths: number;
};

/**
 * Roll months up by calendar year.
 * "sum" adds the months (revenue, visits). "last" takes the final month of the year (members at year end).
 */
export function yearTotals(history: MonthValue[], forecast: ForecastPoint[], mode: "sum" | "last" = "sum"): YearTotal[] {
  const years = new Map<number, YearTotal>();
  const slot = (ym: string) => {
    const year = Number(ym.slice(0, 4));
    let y = years.get(year);
    if (!y) years.set(year, (y = { year, actual: 0, forecast: 0, low: 0, high: 0, total: 0, actualMonths: 0, forecastMonths: 0 }));
    return y;
  };
  for (const h of history) {
    const y = slot(h.ym);
    y.actualMonths++;
    if (mode === "sum") {
      y.actual += h.value;
      y.low += h.value;
      y.high += h.value;
    } else {
      y.actual = h.value;
      y.low = h.value;
      y.high = h.value;
    }
  }
  for (const f of forecast) {
    const y = slot(f.ym);
    y.forecastMonths++;
    if (mode === "sum") {
      y.forecast += f.value;
      y.low += f.low;
      y.high += f.high;
    } else {
      y.forecast = f.value;
      y.low = f.low;
      y.high = f.high;
    }
  }
  for (const y of years.values()) y.total = mode === "sum" ? y.actual + y.forecast : y.forecastMonths ? y.forecast : y.actual;
  return [...years.values()].sort((a, b) => a.year - b.year);
}
