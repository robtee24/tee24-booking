/**
 * Calendar and clock helpers for the reservation screens. Days are "YYYY-MM-DD"
 * and times "HH:mm" at the club, so nothing here depends on the visitor's own
 * time zone.
 */

export function ymdInTz(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function hhmmInTz(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(at);
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h === "24" ? "00" : h}:${m}`;
}

function asUtc(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = asUtc(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The last day reservations are open for: one calendar month ahead, the same
 * date next month (Dec 11 → Jan 11). When next month is shorter it is that
 * month's last day (Jan 31 → Feb 28).
 */
export function bookingWindowEndYmd(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const lastOfNextMonth = new Date(Date.UTC(y, (m ?? 1) + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m ?? 1, Math.min(d ?? 1, lastOfNextMonth))).toISOString().slice(0, 10);
}

/** Every day a reservation can be made for, today first. */
export function bookingDays(today: string): string[] {
  const last = bookingWindowEndYmd(today);
  const out: string[] = [];
  for (let d = today; d <= last && out.length < 40; d = addDaysYmd(d, 1)) out.push(d);
  return out;
}

export function ymdLabel(ymd: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }): string {
  return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }).format(asUtc(ymd));
}

/** "18:00" → "6:00 PM". */
export function hhmmLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const hour = ((h ?? 0) + 11) % 12 + 1;
  return `${hour}:${String(m ?? 0).padStart(2, "0")} ${(h ?? 0) < 12 ? "AM" : "PM"}`;
}

/** Adds minutes to a club time. `dayOffset` is 1 when it runs past midnight. */
export function addMinutes(hhmm: string, minutes: number): { time: string; dayOffset: number } {
  const [h, m] = hhmm.split(":").map(Number);
  const total = (h ?? 0) * 60 + (m ?? 0) + minutes;
  const dayOffset = Math.floor(total / 1440);
  const rest = ((total % 1440) + 1440) % 1440;
  return { time: `${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`, dayOffset };
}

/** Wall-clock start and end for a booking, as the API takes them ("2026-12-12T18:00:00"). */
export function bookingWindow(ymd: string, hhmm: string, minutes: number): { startLocal: string; endLocal: string } {
  const end = addMinutes(hhmm, minutes);
  return { startLocal: `${ymd}T${hhmm}:00`, endLocal: `${addDaysYmd(ymd, end.dayOffset)}T${end.time}:00` };
}

/** 30 → "30 min", 60 → "1 hr", 90 → "1.5 hrs". */
export function minutesLabel(mins: number): string {
  if (mins < 60) return `${mins} min`;
  const h = mins / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hr${h === 1 ? "" : "s"}`;
}

export function money(cents: number): string {
  const dollars = cents / 100;
  return `$${Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2)}`;
}
