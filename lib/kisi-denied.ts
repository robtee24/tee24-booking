/**
 * Kisi reports a refused unlock with a short code and a sentence
 * ("… failed to unlock lock X because they were too far away."). This turns
 * either into one of our own reason codes, so the admin shows the same wording
 * for refusals from the Kisi app and from the Tee24 app.
 *
 * Pure and client-safe.
 */
const BY_CODE: Record<string, string> = {
  a3995f: "OUT_OF_RANGE",
  bb4faa: "NOT_AT_READER",
  "34bd8f": "NOT_PRIMARY_DEVICE",
  fac003: "DOOR_UNAVAILABLE",
  fac004: "DOOR_UNAVAILABLE",
  fcd8ef: "NO_KISI_ACCESS",
  bb4bff: "BLUETOOTH_OFF",
  bb4fff: "BLUETOOTH_OFF",
  a7793f: "LOCATION_REQUIRED",
  a3793f: "LOCATION_REQUIRED",
  a3799f: "LOCATION_UNKNOWN",
  bbb99f: "LOCATION_UNKNOWN",
};

/** Fallback when Kisi sends a code we have not seen: read the sentence. Order matters. */
const BY_TEXT: Array<[RegExp, string]> = [
  [/too far away/i, "OUT_OF_RANGE"],
  [/tapping a nearby/i, "NOT_AT_READER"],
  [/not the primary/i, "NOT_PRIMARY_DEVICE"],
  [/device was unavailable|offline/i, "DOOR_UNAVAILABLE"],
  [/shared access|no access|not allowed|restricted/i, "NO_KISI_ACCESS"],
  [/bluetooth/i, "BLUETOOTH_OFF"],
  [/gps (unauthorized|disabled)/i, "LOCATION_REQUIRED"],
  [/location could not be determined/i, "LOCATION_UNKNOWN"],
];

export function kisiDeniedReason(event: { error_code?: string | null; code?: string | null; error_message?: string | null; message?: string | null }): string {
  const code = (event.error_code ?? event.code ?? "").toLowerCase();
  if (BY_CODE[code]) return BY_CODE[code];
  const text = event.error_message ?? event.message ?? "";
  for (const [re, reason] of BY_TEXT) if (re.test(text)) return reason;
  return "KISI_REFUSED";
}

/**
 * Refusals that are about the member's phone (distance, Bluetooth, location
 * permission) rather than about their membership or our hardware.
 */
export const PHONE_SIDE_REASONS = new Set(["OUT_OF_RANGE", "NOT_AT_READER", "NOT_PRIMARY_DEVICE", "BLUETOOTH_OFF", "LOCATION_REQUIRED", "LOCATION_UNKNOWN", "LOCATION_INACCURATE"]);
