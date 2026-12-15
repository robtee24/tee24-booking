/**
 * The sums behind the headline cards on the organization overview (Summary tab).
 * No database or server imports, so all of it can be unit tested.
 *
 * Each figure is worked out the same way as the tab it links to, so the Summary never
 * disagrees with the detail: the month's renewals as on Billing → Month, the year as on
 * the Forecast tab, visits per member as on Visits and bays, lifetime value as on Financial.
 */
import type { MonthFigures } from "@/lib/billing-month";
import { addMonths, blendCurrentMonth, forecastMonthly, monthIndex, yearTotals, type MonthValue } from "@/lib/forecast";

/* ── This calendar month's recurring payments ───────────────────────────── */

export type RecurringMonth = {
  /** Renewals due in the month: already billed and still to come. */
  due: number;
  /** What those renewals add up to for the whole month. */
  expectedCents: number;
  /** The part of it that fell due on or before today. */
  dueSoFarCents: number;
  /** Money taken on this month's renewals and kept. */
  collectedCents: number;
  /** Renewals due this month whose payment did not go through and that are still unpaid. */
  failed: number;
  failedCents: number;
  /** Not charged yet: renewals later in the month, and today's before the billing run. */
  toComeCents: number;
  /** Given up on (the membership ended unpaid). */
  writtenOffCents: number;
  /** Paid, then sent back. */
  refundedCents: number;
};

/** Adds up the locations' months. Only renewals due in the month count, so a balance left over from an earlier month never does. */
export function recurringThisMonth(months: Array<{ toDate: MonthFigures; month: MonthFigures }>): RecurringMonth {
  const t: RecurringMonth = { due: 0, expectedCents: 0, dueSoFarCents: 0, collectedCents: 0, failed: 0, failedCents: 0, toComeCents: 0, writtenOffCents: 0, refundedCents: 0 };
  for (const { toDate, month } of months) {
    t.due += month.due;
    t.expectedCents += month.expectedCents;
    t.dueSoFarCents += toDate.expectedCents;
    t.collectedCents += month.collectedCents;
    t.failed += month.failed;
    t.failedCents += month.failedCents;
    // Owed but not failed is an invoice raised and waiting to be charged.
    t.toComeCents += month.toBillCents + (month.owedCents - month.failedCents);
    t.writtenOffCents += month.writtenOffCents;
    t.refundedCents += month.refundedCents;
  }
  return t;
}

/* ── The year, from the forecast ────────────────────────────────────────── */

export type YearOutlook = {
  year: number;
  /** The year in all: finished months, plus the forecast for this month and the months left. */
  expected: number;
  low: number;
  high: number;
  /** The finished months of the year. */
  finished: number;
  finishedMonths: number;
  /** This month and the months still to come, as forecast (this month can never be below what is already in). */
  forecast: number;
  forecastMonths: number;
};

/**
 * What the calendar year is expected to come to, exactly as the Forecast tab works it out for
 * all locations with growth taken from history ("<year> in all").
 *
 * `history` is finished months, oldest first, no gaps; `toDate` is the current month so far.
 * Null when there is no finished month to forecast from.
 */
export function yearOutlook(input: { history: MonthValue[]; currentYm: string; toDate: number; progress: number }): YearOutlook | null {
  const { history, currentYm } = input;
  if (history.length === 0) return null;
  const year = Number(currentYm.slice(0, 4));
  const last = history[history.length - 1];
  const horizon = monthIndex(`${year}-12`) - monthIndex(last.ym);
  if (horizon <= 0) return null;
  const points = forecastMonthly(history, horizon).points.map((p) => ({ ...p }));
  if (points[0]?.ym === currentYm) {
    points[0] = blendCurrentMonth(points[0], { toDate: input.toDate, progress: input.progress, mode: "sum", previous: last.value });
  }
  const row = yearTotals(history, points, "sum").find((y) => y.year === year);
  if (!row) return null;
  return { year, expected: row.total, low: row.low, high: row.high, finished: row.actual, finishedMonths: row.actualMonths, forecast: row.forecast, forecastMonths: row.forecastMonths };
}

/* ── Visits per member ──────────────────────────────────────────────────── */

export type VisitsPerMember = {
  /** Check-ins so far this month over the members there are now; null with no members. */
  soFar: number | null;
  /** Where the month is heading at this rate; null in the first tenth of a month, when a pace means very little. */
  pace: number | null;
};

export function visitsPerMember(input: { visits: number; members: number; progress: number }): VisitsPerMember {
  if (input.members <= 0) return { soFar: null, pace: null };
  const soFar = input.visits / input.members;
  const p = Math.min(1, Math.max(0, input.progress));
  return { soFar, pace: p >= 0.1 ? soFar / p : null };
}

/* ── Lifetime value ─────────────────────────────────────────────────────── */

export type LifetimeValue = {
  /** The last finished month. */
  ym: string;
  /** Members at the end of that month. */
  members: number;
  /** That month's revenue over those members. */
  perMemberCents: number;
  /** How long an average member stays, from the share leaving a month over the last six finished months. */
  lifetimeMonths: number | null;
  /** What an average member pays a month, for as long as an average member stays. */
  valueCents: number | null;
};

export function memberLifetimeValue(input: {
  /** Member counts and the share that left, one row a month, oldest first. */
  months: Array<{ ym: string; active: number; churnPct: number | null }>;
  /** Revenue (payments less refunds) by month, in cents. */
  net: MonthValue[];
  currentYm: string;
}): LifetimeValue {
  const ym = addMonths(input.currentYm, -1);
  const revenue = input.net.find((m) => m.ym === ym)?.value ?? 0;
  const members = input.months.find((m) => m.ym === ym)?.active ?? 0;
  const perMemberCents = members > 0 ? revenue / members : 0;
  const recent = input.months.filter((m) => m.ym < input.currentYm).slice(-6);
  const churn = recent.length ? recent.reduce((s, m) => s + (m.churnPct ?? 0), 0) / recent.length : 0;
  const lifetimeMonths = churn > 0 ? 100 / churn : null;
  return { ym, members, perMemberCents, lifetimeMonths, valueCents: lifetimeMonths != null && perMemberCents > 0 ? perMemberCents * lifetimeMonths : null };
}
