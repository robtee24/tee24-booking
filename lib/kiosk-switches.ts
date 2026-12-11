/**
 * Which bay kiosks the location's kiosk switches apply to.
 *
 * Sign in at Play, the reservation locks, the player-count check and auto-cancel
 * (Admin -> location -> Settings -> Bay app -> Kiosk behavior) are switched on for
 * every location, and take effect on a bay once its kiosk is on 1.5.1 or later.
 * A kiosk on an older version is treated as if every one of them were off, so:
 *
 *  - a bay that has not updated yet keeps working the way it did, and
 *  - putting a bay back on 1.5.0 turns all of it off for that bay.
 *
 * The version is the one the kiosk reports on its status poll (`v=`), which is
 * also stored on its registration for the routes that do not receive it.
 *
 * To turn everything off without touching a bay: switch it off for the location
 * in the admin, or set KIOSK_SWITCHES_MIN_VERSION to a version no kiosk has.
 */
export const KIOSK_SWITCHES_MIN_VERSION = (process.env.KIOSK_SWITCHES_MIN_VERSION ?? "").trim() || "1.5.1";

type KioskSwitches = {
  bayAppEnabled: boolean;
  bayAppWalkInBooking: boolean;
  bayAppGuestEnforcement: boolean;
  bayAppAutoCancelOnTimeout: boolean;
};

const SWITCHES: (keyof KioskSwitches)[] = ["bayAppEnabled", "bayAppWalkInBooking", "bayAppGuestEnforcement", "bayAppAutoCancelOnTimeout"];

/** "1.5.1" -> [1, 5, 1]. null when it does not start with a number. */
function parseVersion(version: string | null | undefined): [number, number, number] | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec((version ?? "").trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

/** Is `version` the same as or newer than `min`? An unknown version never is. */
export function kioskVersionAtLeast(version: string | null | undefined, min: string = KIOSK_SWITCHES_MIN_VERSION): boolean {
  const v = parseVersion(version);
  const m = parseVersion(min);
  if (!v || !m) return false;
  for (let i = 0; i < 3; i++) {
    if (v[i] !== m[i]) return v[i] > m[i];
  }
  return true;
}

/**
 * The location's kiosk switches as they apply to a kiosk on `appVersion`:
 * unchanged for 1.5.1 and later, all off for anything older or unknown.
 * Everything else on the location is passed through.
 */
export function kioskSwitches<T extends Partial<KioskSwitches>>(location: T, appVersion: string | null | undefined, min: string = KIOSK_SWITCHES_MIN_VERSION): T {
  if (kioskVersionAtLeast(appVersion, min)) return location;
  const out = { ...location };
  for (const k of SWITCHES) {
    if (k in out) (out as Partial<KioskSwitches>)[k] = false;
  }
  return out;
}
