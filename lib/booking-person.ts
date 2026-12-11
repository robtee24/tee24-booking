/**
 * Who a reservation belongs to, for the per-person booking rules (one bay at a
 * time, three reservations held at once).
 *
 * A reservation is the same person's when it carries their member record, their
 * email address or their phone number. Phone numbers are stored however they
 * were typed ("(502) 555-0101", "+15025550101", "5025550101"), so they are
 * compared on the last ten digits.
 */

export type BookingPerson = { memberId?: string | null; email?: string | null; phone?: string | null };

/** Which contact details identify a guest (Location.activeBookingIdentifyBy). The member record always does. */
export type IdentifyBy = "EMAIL" | "PHONE" | "EMAIL_OR_PHONE";

export function last10(phone: string | null | undefined): string {
  return (phone ?? "").replace(/\D/g, "").slice(-10);
}

export function identifyByFrom(setting: string | null | undefined): IdentifyBy {
  const s = (setting ?? "either").trim().toUpperCase();
  return s === "EMAIL" ? "EMAIL" : s === "PHONE" ? "PHONE" : "EMAIL_OR_PHONE";
}

/** The ways a ten-digit number is written in our records that do not simply end in the ten digits. */
export function phoneSpellings(digits: string): string[] {
  if (digits.length !== 10) return [];
  const a = digits.slice(0, 3);
  const b = digits.slice(3, 6);
  const c = digits.slice(6);
  const base = [`(${a}) ${b}-${c}`, `(${a})${b}-${c}`, `${a}-${b}-${c}`, `${a}.${b}.${c}`, `${a} ${b} ${c}`, `(${a}) ${b}${c}`];
  return [...base, ...base.map((s) => `+1 ${s}`), ...base.map((s) => `1 ${s}`), ...base.map((s) => `1-${s}`)];
}

type Where = Record<string, unknown>;

/**
 * Prisma `where` conditions (to be OR-ed) that pick out this person's reservations,
 * or null when there is nothing to identify them by.
 */
export function personConditions(person: BookingPerson, identifyBy: IdentifyBy = "EMAIL_OR_PHONE"): Where[] | null {
  const or: Where[] = [];
  if (person.memberId) or.push({ memberId: person.memberId });
  const email = (person.email ?? "").trim().toLowerCase();
  if (email && identifyBy !== "PHONE") or.push({ email: { equals: email, mode: "insensitive" } });
  const digits = last10(person.phone);
  if (digits.length === 10 && identifyBy !== "EMAIL") {
    or.push({ phone: { endsWith: digits } });
    or.push({ phone: { in: phoneSpellings(digits) } });
  }
  return or.length ? or : null;
}

/** The same test in plain code, for rows already loaded. */
export function isSamePerson(person: BookingPerson, row: { memberId?: string | null; email?: string | null; phone?: string | null }, identifyBy: IdentifyBy = "EMAIL_OR_PHONE"): boolean {
  if (person.memberId && row.memberId === person.memberId) return true;
  const email = (person.email ?? "").trim().toLowerCase();
  if (email && identifyBy !== "PHONE" && (row.email ?? "").trim().toLowerCase() === email) return true;
  const digits = last10(person.phone);
  return digits.length === 10 && identifyBy !== "EMAIL" && last10(row.phone) === digits;
}

export type HeldBooking = { start: Date; end: Date; locationId: string };

export type LimitBreach =
  | { rule: "ACTIVE"; count: number; max: number }
  | { rule: "SIMULTANEOUS" }
  | { rule: "CONSECUTIVE"; chain: number; max: number };

/** Reservations that touch within this long count as back-to-back. */
const BACK_TO_BACK_MS = 5 * 60_000;

/**
 * Would one more reservation break a per-person rule? `held` is every
 * reservation the person has that is not cancelled, at any club.
 *
 *  - ACTIVE: they already hold `maxActive` reservations that have not finished.
 *  - SIMULTANEOUS: it overlaps `maxSimultaneous` of their reservations (one
 *    person, one bay at a time, whichever club the other reservation is at).
 *  - CONSECUTIVE: it would make more than `maxConsecutive` in a row at this club.
 *
 * A limit of 0 or null switches that rule off.
 */
export function checkBookingLimits(input: {
  held: HeldBooking[];
  start: Date;
  end: Date;
  locationId: string;
  now: Date;
  maxActive?: number | null;
  maxSimultaneous?: number | null;
  maxConsecutive?: number | null;
}): LimitBreach | null {
  const { held, start, end, locationId, now } = input;

  if (input.maxActive && input.maxActive > 0) {
    const count = held.filter((b) => b.end.getTime() > now.getTime()).length;
    if (count >= input.maxActive) return { rule: "ACTIVE", count, max: input.maxActive };
  }

  if (input.maxSimultaneous && input.maxSimultaneous > 0) {
    const overlapping = held.filter((b) => b.start.getTime() < end.getTime() && b.end.getTime() > start.getTime()).length;
    if (overlapping >= input.maxSimultaneous) return { rule: "SIMULTANEOUS" };
  }

  if (input.maxConsecutive && input.maxConsecutive > 0) {
    const here = held.filter((b) => b.locationId === locationId).sort((a, b) => a.start.getTime() - b.start.getTime());
    let chain = 1;
    let edge = start.getTime();
    for (let i = here.length - 1; i >= 0; i--) {
      if (here[i].start.getTime() >= start.getTime()) continue;
      if (Math.abs(edge - here[i].end.getTime()) > BACK_TO_BACK_MS) break;
      chain++;
      edge = here[i].start.getTime();
    }
    edge = end.getTime();
    for (const b of here) {
      if (b.start.getTime() < start.getTime()) continue;
      if (Math.abs(b.start.getTime() - edge) > BACK_TO_BACK_MS) break;
      chain++;
      edge = b.end.getTime();
    }
    if (chain > input.maxConsecutive) return { rule: "CONSECUTIVE", chain, max: input.maxConsecutive };
  }

  return null;
}
