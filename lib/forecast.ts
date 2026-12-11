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
 */

export type MonthValue = { ym: string; value: number };
export type ForecastPoint = { ym: string; value: number; low: number; high: number };
export type ForecastMethod = "seasonal" | "trend" | "average" | "none";

export type Forecast = {
  method: ForecastMethod;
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
  /** Round values to whole numbers (head counts, visits). */
  integer?: boolean;
  /** Skip the self-test that widens the likely range (used by the self-test itself). */
  skipSelfTest?: boolean;
};

/** Months needed before a series can show its own seasonality: two full years. */
export const SEASONAL_MIN_MONTHS = 24;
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
 * Seasonal factor for each calendar month, or null when there is not enough history.
 * `firstMonth` is the calendar month (0–11) of values[0].
 */
export function seasonalFactors(values: number[], firstMonth: number): number[] | null {
  const n = values.length;
  if (n < SEASONAL_MIN_MONTHS) return null;
  const sums = new Array<number>(12).fill(0);
  const weights = new Array<number>(12).fill(0);
  for (let t = 6; t <= n - 7; t++) {
    // Average of the 12 months centred on t (half weight on the two ends, so it is centred on a month).
    let total = 0.5 * values[t - 6] + 0.5 * values[t + 6];
    for (let k = t - 5; k <= t + 5; k++) total += values[k];
    const around = total / 12;
    if (around <= 0) continue;
    const month = (firstMonth + t) % 12;
    const weight = 1 + t / n; // recent years count for more
    sums[month] += weight * (values[t] / around);
    weights[month] += weight;
  }
  if (weights.some((w) => w === 0)) return null;
  const raw = sums.map((s, i) => s / weights[i]);
  const avg = mean(raw);
  if (avg <= 0) return null;
  return raw.map((r) => Math.min(3, Math.max(0.3, r / avg)));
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
  if (n === 0 || horizon <= 0) return { method: "none", points: [], level: 0, annualGrowth: 0, seasonal: flat, noise: 0, months: n };

  const values = history.map((h) => Math.max(0, h.value));
  const firstMonth = monthIndex(history[0].ym) % 12;
  const own = seasonalFactors(values, firstMonth);
  const borrowed = !own && opts.seasonal?.length === 12 ? opts.seasonal : null;
  const seasonal = own ?? borrowed ?? flat;
  const method: ForecastMethod = own || borrowed ? "seasonal" : n >= 6 ? "trend" : "average";

  const adjusted = values.map((v, t) => v / seasonal[(firstMonth + t) % 12]);
  const window = adjusted.slice(-Math.min(TREND_WINDOW, n));
  const level = mean(adjusted.slice(-Math.min(3, n)));

  // Trend per month, as a share of the level.
  let monthlyGrowth = 0;
  if (method !== "average" && level > 0) {
    const cap = MAX_FITTED_GROWTH / 12;
    monthlyGrowth = Math.min(cap, Math.max(-cap, fitLine(window).slope / level));
  }

  // How far the season-adjusted months sat from their own trend line.
  let noise = MIN_NOISE;
  if (window.length >= 4) {
    const line = fitLine(window);
    const errors = window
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
  // the trend line suggests, the range is widened to match what actually happened.
  if (!opts.skipSelfTest && n - SELF_TEST_MONTHS >= (own ? SEASONAL_MIN_MONTHS : 6)) {
    const past = forecastMonthly(history.slice(0, n - SELF_TEST_MONTHS), SELF_TEST_MONTHS, { seasonal: opts.seasonal, skipSelfTest: true });
    const misses = past.points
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
    points,
    level,
    annualGrowth: fixed != null ? fixed : level > 0 ? levelAt(12) / level - 1 : 0,
    seasonal,
    noise,
    months: n,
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

export type Backtest = { months: number; averageMissPct: number; totalMissPct: number; rows: { ym: string; actual: number; forecast: number }[] };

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
