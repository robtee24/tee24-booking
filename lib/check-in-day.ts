/**
 * A check-in is one visit by one member to one club on one calendar day.
 *
 * Opening a door (with the Tee24 app or a Kisi credential) and signing in at a
 * bay kiosk are both check-ins. However many of those happen between midnight
 * and midnight at the club, they are the same check-in: the first one creates
 * the Visit row and the rest are folded into it.
 */
import { fromZonedTime } from "date-fns-tz";
import { addDaysYmd, ymdInTz } from "@/lib/booking-time";

/** Visit sources that are check-ins: a door opened by Kisi, a door opened from the Tee24 app, a bay kiosk sign-in. */
export const CHECK_IN_SOURCES = ["KISI", "MOBILE_APP", "BAY_APP"];

const DEFAULT_TZ = "America/New_York";

/** The club's calendar day an instant falls on, and that day's midnight-to-midnight window. */
export function checkInDay(at: Date, tz: string | null | undefined): { day: string; start: Date; end: Date } {
  const zone = tz || DEFAULT_TZ;
  const day = ymdInTz(at, zone);
  return { day, start: fromZonedTime(`${day}T00:00:00`, zone), end: fromZonedTime(`${addDaysYmd(day, 1)}T00:00:00`, zone) };
}
