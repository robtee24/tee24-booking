// lib/bay-extension.ts
//
// Adding time to a reservation from the bay kiosk (kiosk 1.5.7+).
//
// With five minutes left the kiosk asks whether the group would like to keep
// playing. They can add time in 15 minute steps: up to three hours more, or up
// to the next reservation on the bay, whichever comes first. The location's
// longest-reservation rule is not applied here on purpose: the bay is free and
// they are already on it.
//
// Kept free of database and network code so the rules can be tested directly.

/** The steps the kiosk's time selector moves in. */
export const EXTEND_STEP_MINUTES = 15;
/** The most that can be added in one go. */
export const EXTEND_MAX_MINUTES = 180;
/** How long before the end the kiosk asks. */
export const EXTEND_PROMPT_MINUTES = 5;
/** The offer is sent to the kiosk this long before it is due, so the question comes up on time between polls. */
export const EXTEND_LEAD_MINUTES = 2;
/** A request that left the kiosk just before the end may arrive just after it. */
export const EXTEND_GRACE_MS = 60_000;

export type ExtensionOption = { minutes: number; end: string };

const MIN = 60_000;

/**
 * The minutes that can be added to a reservation ending at `end`.
 *
 * `limits` are the things it cannot run into: the next reservation on the bay,
 * and the holder's own next reservation on another bay (one person, one bay at
 * a time). When the room before the nearest of them is not a whole number of
 * steps, the last choice runs right up to it. Nothing is offered when there is
 * less than one step of room.
 */
export function extensionMinutes(end: Date, limits: Array<Date | null | undefined>): number[] {
  let cap = EXTEND_MAX_MINUTES;
  for (const limit of limits) {
    if (!limit) continue;
    cap = Math.min(cap, Math.floor((limit.getTime() - end.getTime()) / MIN));
  }
  if (cap < EXTEND_STEP_MINUTES) return [];
  const out: number[] = [];
  for (let m = EXTEND_STEP_MINUTES; m <= cap; m += EXTEND_STEP_MINUTES) out.push(m);
  if (cap % EXTEND_STEP_MINUTES !== 0) out.push(cap);
  return out;
}

export function extensionOptions(end: Date, limits: Array<Date | null | undefined>): ExtensionOption[] {
  return extensionMinutes(end, limits).map((minutes) => ({ minutes, end: new Date(end.getTime() + minutes * MIN).toISOString() }));
}

/** When the kiosk asks: five minutes before the end. */
export function extensionPromptAt(end: Date): Date {
  return new Date(end.getTime() - EXTEND_PROMPT_MINUTES * MIN);
}

/** Is it time to send the offer to the kiosk? From shortly before the question is due until the reservation ends. */
export function extensionOfferDue(booking: { start: Date; end: Date }, now: Date): boolean {
  const t = now.getTime();
  if (t < booking.start.getTime() || t >= booking.end.getTime()) return false;
  return t >= booking.end.getTime() - (EXTEND_PROMPT_MINUTES + EXTEND_LEAD_MINUTES) * MIN;
}

/** Can a reservation still be extended? While it is running, and for a moment after it ends. */
export function extensionStillOpen(booking: { start: Date; end: Date }, now: Date): boolean {
  const t = now.getTime();
  return t >= booking.start.getTime() && t < booking.end.getTime() + EXTEND_GRACE_MS;
}
