/**
 * The sums behind the headline cards on the organization overview (Summary tab).
 * No database or server imports, so all of it can be unit tested.
 *
 * Each figure is worked out the same way as the tab it links to, so the Summary never
 * disagrees with the detail: the month's renewals as on Billing → Month, the year as on
 * the Forecast tab, visits per member as on Visits and bays, lifetime value as on Financial.
 */
import { toComeCents, type MonthFigures } from "@/lib/billing-month";
import { addMonths, forecastParts, monthIndex, yearTotals, type ForecastPart, type MonthValue } from "@/lib/forecast";

/* ── This calendar month's recurring payments ───────────────────────────── */

export type RecurringMonth = {
  /** Membership payments due in the month: renewals (billed and still to come) and new members' first payments. */
  due: number;
  /** What can be counted on for the month: collected, plus not charged yet. Past due, written off and refunded renewals are not in it. */
  expectedCents: number;
  /** Money taken on this month's renewals and new members' first payments, and kept. */
  collectedCents: number;
  /** First payments on new memberships, paid and kept. Already part of due, expected and collected. */
  firstPayments: number;
  firstPaymentCents: number;
  /** Renewals due this month whose payment did not go through and that are still unpaid (past due). Not part of expected. */
  failed: number;
  failedCents: number;
  /** Not charged yet: renewals later in the month, and today's before the billing run. */
  toComeCents: number;
  /** Given up on (the membership ended unpaid). Not part of expected. */
  writtenOffCents: number;
  /** Paid, then sent back. Not part of expected. */
  refundedCents: number;
};

/** Adds up the locations' months. Only dues that fell in the month count, so a balance left over from an earlier month never does. */
export function recurringThisMonth(months: Array<{ month: MonthFigures }>): RecurringMonth {
  const t: RecurringMonth = { due: 0, expectedCents: 0, collectedCents: 0, firstPayments: 0, firstPaymentCents: 0, failed: 0, failedCents: 0, toComeCents: 0, writtenOffCents: 0, refundedCents: 0 };
  for (const { month } of months) {
    t.due += month.due;
    t.expectedCents += month.expectedCents;
    t.collectedCents += month.collectedCents;
    t.firstPayments += month.firstPayments;
    t.firstPaymentCents += month.firstPaymentCents;
    t.failed += month.failed;
    t.failedCents += month.failedCents;
    t.toComeCents += toComeCents(month);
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
export function yearOutlook(input: {
  history: MonthValue[];
  currentYm: string;
  toDate: number;
  progress: number;
  /** The locations behind `history`, each forecast on its own and added up, as on the Forecast tab. Left out, `history` is forecast as one. */
  parts?: ForecastPart[];
  /** The time-of-year pattern a location with a short record follows (see `forecastParts`). */
  seasonal?: number[] | null;
}): YearOutlook | null {
  const { history, currentYm } = input;
  if (history.length === 0) return null;
  const year = Number(currentYm.slice(0, 4));
  const last = history[history.length - 1];
  const horizon = monthIndex(`${year}-12`) - monthIndex(last.ym);
  if (horizon <= 0) return null;
  const parts = input.parts ?? [{ history, toDate: input.toDate }];
  const points = forecastParts(parts, `${year}-12`, { seasonal: input.seasonal, current: { ym: currentYm, progress: input.progress, mode: "sum" } }).points;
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
