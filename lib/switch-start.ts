/**
 * When a membership switch made by a team member takes effect.
 *
 *  - "auto": the standing rule. A higher price starts today for the prorated
 *    difference; a lower price starts at the next renewal.
 *  - "now": today, whichever way the price goes.
 *  - "period": backdated to the first day of the billing period the member is in,
 *    so they pay the difference for the whole period (as if they had been on the
 *    new plan since it began).
 *  - "date": backdated to a day inside that period.
 *
 * Members switching for themselves always get "auto".
 */
import { fromZonedTime } from "date-fns-tz";

export type SwitchStart = { when: "auto" } | { when: "now" } | { when: "period" } | { when: "date"; date: string };

export class SwitchStartError extends Error {
  status = 400;
}

/** Read the choice sent by the admin switch dialog. Anything missing is "auto". */
export function parseSwitchStart(when: unknown, date: unknown): SwitchStart {
  if (when == null || when === "" || when === "auto") return { when: "auto" };
  if (when === "now" || when === "period") return { when };
  if (when === "date") {
    const day = typeof date === "string" ? date.trim() : "";
    // A real calendar day: "2026-02-31" is refused rather than quietly read as March 3.
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw new SwitchStartError("Pick the date the switch counts from");
    return { when: "date", date: day };
  }
  throw new SwitchStartError("Choose when the switch starts");
}

function localDay(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function fmtDay(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" }).format(d);
}

/**
 * The moment a backdated switch counts from. `day` is a calendar day at the club and has to
 * fall inside the billing period the member is in: from the day it began up to today.
 */
export function backdatedStart(period: { start: Date; end: Date }, day: string, now: Date, tz: string): Date {
  if (day === localDay(period.start, tz)) return period.start;
  if (day < localDay(period.start, tz)) throw new SwitchStartError(`The switch can go back as far as ${fmtDay(period.start, tz)}, when the current billing period started`);
  if (day > localDay(now, tz)) throw new SwitchStartError("The switch can't start in the future here. A lower price can wait for the next renewal instead.");
  if (day === localDay(now, tz)) return now;
  return fromZonedTime(`${day}T00:00:00`, tz);
}
