/**
 * Pure pieces of the billing "Month" page: which calendar month is being looked
 * at, and what was expected against what was collected, day by day. No database
 * or server imports, so all of it can be unit tested.
 *
 * Expected is membership renewals: money the club knew was coming on a given
 * day. A new membership, a day pass or a guest fee is never expected, so those
 * only show in what was taken that day.
 */
import { fromZonedTime } from "date-fns-tz";
import { addDaysYmd, ymdInTz } from "@/lib/booking-time";
import { safeTz } from "@/lib/billing-day";

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

export type ResolvedMonth = {
  /** YYYY-MM being shown. */
  month: string;
  thisMonth: string;
  /** Today at the club, YYYY-MM-DD. */
  today: string;
  isCurrent: boolean;
  prev: string;
  /** Null on the current month: nothing has been billed in the next one yet. */
  next: string | null;
  /** Every day of the month, in order. */
  days: string[];
};

const shiftMonth = (ym: string, by: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};

/** The days of a month, "2026-12-01" … "2026-12-31". */
export function daysOfMonth(month: string): string[] {
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

/** The month to show. Defaults to this month at the club; a month that is missing, malformed or still to come falls back to it. */
export function resolveMonth(raw: string | null | undefined, now: Date, timeZone: string): ResolvedMonth {
  const today = ymdInTz(now, safeTz(timeZone));
  const thisMonth = today.slice(0, 7);
  const month = raw && YM.test(raw) && raw <= thisMonth ? raw : thisMonth;
  return { month, thisMonth, today, isCurrent: month === thisMonth, prev: shiftMonth(month, -1), next: month < thisMonth ? shiftMonth(month, 1) : null, days: daysOfMonth(month) };
}

/** The instants a calendar month starts and ends at the club (`end` is the start of the next month). */
export function monthWindow(month: string, timeZone: string): { start: Date; end: Date } {
  const tz = safeTz(timeZone);
  const days = daysOfMonth(month);
  return { start: fromZonedTime(`${days[0]}T00:00:00`, tz), end: fromZonedTime(`${addDaysYmd(days[days.length - 1], 1)}T00:00:00`, tz) };
}

/** "December 2026" */
export function monthLongLabel(month: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-15T12:00:00Z`));
}

/** "Sat, Dec 13" */
export function dayShortLabel(day: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

/* ── Expected against collected ─────────────────────────────────────────── */

const UNPAID = new Set(["SCHEDULED", "PAST_DUE", "FAILED"]);
/** Unpaid because the payment did not go through, rather than not having been charged yet. */
const PAYMENT_FAILED = new Set(["PAST_DUE", "FAILED"]);

/** A renewal that has been invoiced. */
export type RenewalInvoice = {
  /** The day it was due, YYYY-MM-DD. */
  dueDay: string;
  status: string;
  totalCents: number;
  /** Payments taken on it so far. */
  paidCents: number;
  /** Refunds sent back on it so far. */
  refundedCents: number;
};

export type MonthFigures = {
  /** Renewals due: invoiced ones and ones still to be billed. */
  due: number;
  expectedCents: number;
  /** Of what was expected, the money that came in and was kept. */
  collectedCents: number;
  /** Invoiced and still unpaid. */
  owed: number;
  owedCents: number;
  /** The part of `owed` where a payment was tried and did not go through (past due), not just waiting to be charged. */
  failed: number;
  failedCents: number;
  /** Given up on: the invoice was written off, usually when the membership ended unpaid. */
  writtenOff: number;
  writtenOffCents: number;
  /** Paid, then sent back. */
  refundedCents: number;
  /** Due but not invoiced yet (today's renewals before the billing run, and the days still to come). */
  toBill: number;
  toBillCents: number;
  /** Everything paid that day less refunds sent back that day, whatever it was for. */
  takenCents: number;
};

export const NO_MONTH_FIGURES: MonthFigures = {
  due: 0, expectedCents: 0, collectedCents: 0, owed: 0, owedCents: 0, failed: 0, failedCents: 0, writtenOff: 0, writtenOffCents: 0, refundedCents: 0, toBill: 0, toBillCents: 0, takenCents: 0,
};

export type MonthDayLine = MonthFigures & { day: string; future: boolean; isToday: boolean };

export type MonthSummary = {
  days: MonthDayLine[];
  /** The 1st through today (the whole month for a month that is over). */
  toDate: MonthFigures;
  /** The whole month, the days still to come included. */
  month: MonthFigures;
};

/**
 * Lays a month out day by day.
 *
 * - `invoices`: the month's renewal invoices, each on the day it was due.
 * - `toBill`: renewals with no invoice yet, on the day they are due.
 * - `money`: every payment (positive) and refund (negative) in the month, on the day it happened.
 *
 * Collected is counted against the day the renewal was due, however late it was paid, so a
 * day's line always answers "of what we expected that day, how much do we have".
 */
export function summarizeMonth(input: {
  days: string[];
  today: string;
  invoices: RenewalInvoice[];
  toBill: Array<{ day: string; cents: number }>;
  money: Array<{ day: string; cents: number }>;
}): MonthSummary {
  const lines = new Map<string, MonthDayLine>(input.days.map((day) => [day, { ...NO_MONTH_FIGURES, day, future: day > input.today, isToday: day === input.today }]));

  for (const inv of input.invoices) {
    const line = lines.get(inv.dueDay);
    if (!line || inv.totalCents <= 0) continue;
    const collected = Math.max(0, Math.min(inv.totalCents, inv.paidCents) - Math.max(0, inv.refundedCents));
    const rest = inv.totalCents - collected;
    line.due += 1;
    line.expectedCents += inv.totalCents;
    line.collectedCents += collected;
    if (rest <= 0) continue;
    if (UNPAID.has(inv.status)) {
      line.owed += 1;
      line.owedCents += rest;
      if (PAYMENT_FAILED.has(inv.status)) {
        line.failed += 1;
        line.failedCents += rest;
      }
    } else if (inv.status === "CANCELLED") {
      line.writtenOff += 1;
      line.writtenOffCents += rest;
    } else {
      line.refundedCents += rest;
    }
  }
  for (const r of input.toBill) {
    const line = lines.get(r.day);
    if (!line || r.cents <= 0) continue;
    line.due += 1;
    line.expectedCents += r.cents;
    line.toBill += 1;
    line.toBillCents += r.cents;
  }
  for (const m of input.money) {
    const line = lines.get(m.day);
    if (line) line.takenCents += m.cents;
  }

  const days = input.days.map((d) => lines.get(d)!);
  const add = (rows: MonthDayLine[]): MonthFigures => {
    const t: MonthFigures = { ...NO_MONTH_FIGURES };
    for (const r of rows) for (const k of Object.keys(t) as Array<keyof MonthFigures>) t[k] += r[k];
    return t;
  };
  return { days, toDate: add(days.filter((d) => !d.future)), month: add(days) };
}

/** Collected as a share of expected, 0–100, or null when nothing was expected. */
export const collectionRate = (f: Pick<MonthFigures, "expectedCents" | "collectedCents">): number | null => (f.expectedCents > 0 ? (f.collectedCents / f.expectedCents) * 100 : null);
