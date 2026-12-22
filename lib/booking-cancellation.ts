// lib/booking-cancellation.ts
//
// Who cancelled a reservation, and what the person who held it is told.
// Kept free of database and network code so the rules can be tested directly.

/** How a reservation was cancelled. Stored on Booking.canceledVia. */
export type CancelVia =
  | "MANAGE_LINK" // the link in the confirmation or reminder message
  | "MEMBER_APP" // the Tee24 app
  | "ADMIN" // a staff member, from the admin schedule
  | "KIOSK_TIMEOUT" // the bay kiosk: nobody checked in before the unlock window closed
  | "KIOSK_SIGN_IN"; // the bay kiosk: a sign-in that made the reservation was undone

/** Who made a reservation, when that changes how it is treated. Stored on Booking.createdVia; null for every other. */
export type CreatedVia = "ADMIN"; // a staff member, on the admin schedule

/**
 * Whether the bay kiosk may cancel a reservation because nobody checked in
 * before the unlock window closed. One that staff made on the admin schedule
 * is held for its whole time, checked in or not: staff booked the bay on
 * purpose, often for someone who will not sign in at the kiosk.
 */
export function cancelsOnNoShow(booking: { createdVia: string | null | undefined }): boolean {
  return booking.createdVia !== ("ADMIN" satisfies CreatedVia);
}

/** The text sent when a location has not written its own. */
export const DEFAULT_CANCELLATION_TEXT = "Your Tee24 Golf reservation has been cancelled for {{date}} at {{startTime}}.";

/**
 * The text sent when the bay kiosk cancels a reservation because nobody
 * checked in. {{minutes}} is how long the bay was held (the location's unlock
 * window).
 */
export const NO_SHOW_CANCELLATION_TEXT =
  "Your Tee24 Golf reservation for {{date}} at {{startTime}} was cancelled because no one checked in within {{minutes}} minutes of the start time.";

/**
 * A cancellation is confirmed with the location's cancellation text when a
 * person cancelled it (the holder from their link or the app, or staff on
 * their behalf) and the reservation had not already ended.
 *
 * The kiosk's cancellations do not use that text. A reservation nobody checked
 * in for gets its own (NO_SHOW_CANCELLATION_TEXT, sent by the kiosk's timeout
 * route); a kiosk sign-in that was undone a moment after it was made says
 * nothing.
 */
export function shouldSendCancellationText(input: { via: CancelVia; end: Date; now: Date }): boolean {
  if (input.via === "KIOSK_TIMEOUT" || input.via === "KIOSK_SIGN_IN") return false;
  return input.end.getTime() > input.now.getTime();
}

/**
 * The location's cancellation text setting. A location that has never saved
 * one gets the default, switched on.
 */
export function cancellationTextSetting(row: { enabled: boolean; template: string } | null | undefined): { enabled: boolean; template: string } {
  if (!row) return { enabled: true, template: DEFAULT_CANCELLATION_TEXT };
  return { enabled: row.enabled, template: row.template };
}

/** How a cancellation reads in a member's activity log. */
export function cancellationActivity(via: string | null | undefined, adminName?: string | null): { title: string; detail: string | null } {
  switch (via) {
    case "MANAGE_LINK":
      return { title: "Cancelled a reservation", detail: "From the link in their confirmation or reminder message" };
    case "MEMBER_APP":
      return { title: "Cancelled a reservation", detail: "In the Tee24 app" };
    case "ADMIN":
      return { title: "Reservation cancelled by staff", detail: adminName?.trim() ? `By ${adminName.trim()}` : null };
    case "KIOSK_TIMEOUT":
      return { title: "Reservation cancelled by the bay kiosk", detail: "Not checked in on time" };
    case "KIOSK_SIGN_IN":
      return { title: "Reservation cancelled by the bay kiosk", detail: "Already signed in on another bay" };
    default:
      // Cancelled before this was recorded: we do not know who did it.
      return { title: "Reservation cancelled", detail: null };
  }
}
