/**
 * When the daily billing run happens, on the club's clock. Pure: no database or
 * server imports, so all of it can be unit tested.
 *
 * Vercel Cron only knows UTC, and 6:00 AM Eastern is 11:00 UTC in winter and
 * 10:00 UTC in summer. So the cron fires at both hours (see vercel.json) and the
 * job runs only on the one that is 6 o'clock at the club. Automatic retries of
 * failed payments wait for the same hour, so nobody is charged, or texted about
 * a failed payment, in the middle of the night.
 */

/** The hour, 0 to 23 on the club's clock, that renewals are billed. */
export const BILLING_HOUR = 6;
/** Every club is on Eastern time today. A club elsewhere would need its own cron hours. */
export const BILLING_TIME_ZONE = "America/New_York";
/** How the billing time is written on admin pages. */
export const BILLING_TIME_LABEL = "6:00 AM Eastern";

/** The hour of the day (0 to 23) at `timeZone`. A time zone that is not recognised falls back to the billing one. */
export function localHour(now: Date, timeZone: string | null | undefined): number {
  const hourIn = (tz: string) => Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(now));
  try {
    return hourIn(timeZone || BILLING_TIME_ZONE);
  } catch {
    return hourIn(BILLING_TIME_ZONE);
  }
}

/** True during the hour the daily billing run belongs to. */
export function isBillingHour(now: Date, timeZone: string | null | undefined = BILLING_TIME_ZONE): boolean {
  return localHour(now, timeZone) === BILLING_HOUR;
}

/** True from midnight until the billing hour: too early to charge a card automatically. */
export function beforeBillingHour(now: Date, timeZone: string | null | undefined = BILLING_TIME_ZONE): boolean {
  return localHour(now, timeZone) < BILLING_HOUR;
}

/** "this morning", "this afternoon" or "this evening" at the club, for messages about something that just happened. */
export function timeOfDayPhrase(now: Date, timeZone: string | null | undefined = BILLING_TIME_ZONE): string {
  const hour = localHour(now, timeZone);
  if (hour < 12) return "this morning";
  return hour < 17 ? "this afternoon" : "this evening";
}
