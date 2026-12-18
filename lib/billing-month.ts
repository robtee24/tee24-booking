/**
 * Pure pieces of the billing "Month" page: which calendar month is being looked
 * at, and what its membership dues have brought in, day by day. No database
 * or server imports, so all of it can be unit tested.
 *
 * Membership dues are recurring revenue: renewals, each on the day it was due,
 * and the first payment on a new membership on the day it started (a new
 * member, or one coming back: a member from that day, renewing from the next month on). A first payment only counts
 * once it is in hand, since nobody knows a sign-up is coming. A day pass or a
 * guest fee is not dues, so those only show in what was taken that day.
 *
 * Expected is money that can be counted on: what has been collected and kept,
 * plus renewals that have not been charged yet. A renewal that is past due (the
 * payment failed), was written off or was refunded is never part of it. Those are
 * shown on their own as not collected.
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

/** A membership invoice: a renewal, or a new member's first payment. */
export type RenewalInvoice = {
  /** The day it was due, YYYY-MM-DD. */
  dueDay: string;
  /** The first payment on a new membership (a new or returning member), not a renewal. Counted only for what was paid and kept. */
  first?: boolean;
  status: string;
  totalCents: number;
  /** Payments taken on it so far. */
  paidCents: number;
  /** Refunds sent back on it so far. */
  refundedCents: number;
};

export type MonthFigures = {
  /** Membership payments due: renewals (invoiced, and still to be billed) and new members' first payments. */
  due: number;
  /** What all of them add up to, collected or not. The base for the collection rate, not what is expected. */
  dueCents: number;
  /** What can be counted on: collected and kept, plus not charged yet. Past due, written off and refunded renewals are left out. */
  expectedCents: number;
  /** The money that came in on these payments and was kept. */
  collectedCents: number;
  /** First payments on new memberships, paid and kept. Already part of due, expected and collected. */
  firstPayments: number;
  firstPaymentCents: number;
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
  due: 0, dueCents: 0, expectedCents: 0, collectedCents: 0, firstPayments: 0, firstPaymentCents: 0, owed: 0, owedCents: 0, failed: 0, failedCents: 0, writtenOff: 0, writtenOffCents: 0, refundedCents: 0, toBill: 0, toBillCents: 0, takenCents: 0,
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
 * - `invoices`: the month's membership invoices (renewals and first payments), each on the day it was due.
 * - `toBill`: renewals with no invoice yet, on the day they are due.
 * - `money`: every payment (positive) and refund (negative) in the month, on the day it happened.
 *
 * Collected is counted against the day the renewal was due, however late it was paid, so a
 * day's line always answers "of the renewals due that day, how much do we have".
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
    // What was paid and kept. A payment taken twice and sent back once still leaves the invoice paid.
    const collected = Math.max(0, Math.min(inv.totalCents, inv.paidCents - Math.max(0, inv.refundedCents)));
    if (inv.first) {
      // A sign-up that was never paid, or was refunded in full, is not a member's dues: it is left out altogether.
      if (collected <= 0) continue;
      line.due += 1;
      line.dueCents += collected;
      line.collectedCents += collected;
      line.expectedCents += collected;
      line.firstPayments += 1;
      line.firstPaymentCents += collected;
      continue;
    }
    const rest = inv.totalCents - collected;
    line.due += 1;
    line.dueCents += inv.totalCents;
    line.collectedCents += collected;
    line.expectedCents += collected;
    if (rest <= 0) continue;
    if (UNPAID.has(inv.status)) {
      line.owed += 1;
      line.owedCents += rest;
      if (PAYMENT_FAILED.has(inv.status)) {
        // Past due: not money to count on.
        line.failed += 1;
        line.failedCents += rest;
      } else {
        // Raised and waiting to be charged.
        line.expectedCents += rest;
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
    line.dueCents += r.cents;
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

type Outcome = Pick<MonthFigures, "collectedCents" | "failedCents" | "writtenOffCents" | "refundedCents"> & Partial<Pick<MonthFigures, "firstPaymentCents">>;

/** Charged, or tried, and not in hand: past due, written off, or refunded. Never part of expected. */
export const notCollectedCents = (f: Omit<Outcome, "collectedCents">): number => f.failedCents + f.writtenOffCents + f.refundedCents;

/** Not charged yet: renewals still to be billed, and invoices raised and waiting. Expected is collected plus this. */
export const toComeCents = (f: Pick<MonthFigures, "toBillCents" | "owedCents" | "failedCents">): number => f.toBillCents + (f.owedCents - f.failedCents);

/**
 * Of the renewals that have been charged or tried, the share collected, 0–100. Null when none has been.
 * New members' first payments are left out: they are paid on the spot, so they say nothing about how renewals go.
 */
export const collectionRate = (f: Outcome): number | null => {
  const renewals = f.collectedCents - (f.firstPaymentCents ?? 0);
  const tried = renewals + notCollectedCents(f);
  return tried > 0 ? (renewals / tried) * 100 : null;
};
