import { describe, expect, it } from "vitest";
import { cancellationActivity, cancellationTextSetting, cancelsOnNoShow, DEFAULT_CANCELLATION_TEXT, NO_SHOW_CANCELLATION_TEXT, shouldSendCancellationText } from "./booking-cancellation";
import { renderTemplate } from "./template";
import { buildTemplateVars } from "./template-vars";

const NOW = new Date("2026-12-14T16:57:00Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

describe("shouldSendCancellationText", () => {
  it("confirms a cancellation a person made: the holder's link, the app, or staff", () => {
    for (const via of ["MANAGE_LINK", "MEMBER_APP", "ADMIN"] as const) {
      expect(shouldSendCancellationText({ via, end: later(60), now: NOW })).toBe(true);
    }
  });
  it("still confirms one cancelled while the reservation is running", () => {
    // Started two hours ago, an hour left: this is the cancellation the holder most needs to hear about.
    expect(shouldSendCancellationText({ via: "MANAGE_LINK", end: later(60), now: NOW })).toBe(true);
  });
  it("says nothing about a reservation that had already ended", () => {
    expect(shouldSendCancellationText({ via: "ADMIN", end: later(-1), now: NOW })).toBe(false);
    expect(shouldSendCancellationText({ via: "MANAGE_LINK", end: NOW, now: NOW })).toBe(false);
  });
  it("leaves the kiosk's cancellations to their own text (no check-in) or to none (a sign-in undone)", () => {
    expect(shouldSendCancellationText({ via: "KIOSK_TIMEOUT", end: later(60), now: NOW })).toBe(false);
    expect(shouldSendCancellationText({ via: "KIOSK_SIGN_IN", end: later(60), now: NOW })).toBe(false);
  });
});

describe("cancelsOnNoShow", () => {
  it("never lets the kiosk cancel a reservation staff made on the admin schedule", () => {
    expect(cancelsOnNoShow({ createdVia: "ADMIN" })).toBe(false);
  });
  it("still cancels every other reservation, including ones made before this was recorded", () => {
    expect(cancelsOnNoShow({ createdVia: null })).toBe(true);
    expect(cancelsOnNoShow({ createdVia: undefined })).toBe(true);
  });
});

describe("cancellationTextSetting", () => {
  it("is on with the default wording for a location that never saved one", () => {
    expect(cancellationTextSetting(null)).toEqual({ enabled: true, template: DEFAULT_CANCELLATION_TEXT });
    expect(cancellationTextSetting(undefined)).toEqual({ enabled: true, template: DEFAULT_CANCELLATION_TEXT });
  });
  it("uses what the location saved, including switched off", () => {
    expect(cancellationTextSetting({ enabled: false, template: "Cancelled." })).toEqual({ enabled: false, template: "Cancelled." });
  });
});

describe("the default cancellation text", () => {
  it("gives the date and time of the reservation in the club's time", () => {
    const vars = buildTemplateVars({
      bookingId: "b1", managementToken: "t", startISO: "2026-12-14T15:00:00Z", endISO: "2026-12-14T18:00:00Z",
      firstName: "Pat", lastName: "Lee", email: "pat@example.com", phone: "+15025551234", bayNumber: 10,
      locationName: "Tee24 Louisville", locationSlug: "louisville",
    });
    expect(renderTemplate(DEFAULT_CANCELLATION_TEXT, vars)).toBe("Your Tee24 Golf reservation has been cancelled for Dec 14, 2026 at 10:00 AM.");
  });
});

describe("the no check-in cancellation text", () => {
  it("says which reservation was cancelled and why", () => {
    const vars = buildTemplateVars({
      bookingId: "b1", managementToken: "t", startISO: "2026-12-14T15:00:00Z", endISO: "2026-12-14T18:00:00Z",
      firstName: "Pat", lastName: "Lee", email: "pat@example.com", phone: "+15025551234", bayNumber: 10,
      locationName: "Tee24 Louisville", locationSlug: "louisville",
    });
    expect(renderTemplate(NO_SHOW_CANCELLATION_TEXT, { ...vars, minutes: 10 })).toBe(
      "Your Tee24 Golf reservation for Dec 14, 2026 at 10:00 AM was cancelled because no one checked in within 10 minutes of the start time.",
    );
  });
});

describe("cancellationActivity", () => {
  it("says who cancelled", () => {
    expect(cancellationActivity("MANAGE_LINK")).toEqual({ title: "Cancelled a reservation", detail: "From the link in their confirmation or reminder message" });
    expect(cancellationActivity("MEMBER_APP")).toEqual({ title: "Cancelled a reservation", detail: "In the Tee24 app" });
    expect(cancellationActivity("ADMIN", "Colin P")).toEqual({ title: "Reservation cancelled by staff", detail: "By Colin P" });
    expect(cancellationActivity("KIOSK_TIMEOUT")).toEqual({ title: "Reservation cancelled by the bay kiosk", detail: "Not checked in on time" });
    expect(cancellationActivity("KIOSK_SIGN_IN").title).toBe("Reservation cancelled by the bay kiosk");
  });
  it("names no one when the staff member is unknown", () => {
    expect(cancellationActivity("ADMIN", null)).toEqual({ title: "Reservation cancelled by staff", detail: null });
    expect(cancellationActivity("ADMIN", "  ")).toEqual({ title: "Reservation cancelled by staff", detail: null });
  });
  it("does not blame the member for a cancellation made before this was recorded", () => {
    expect(cancellationActivity(null)).toEqual({ title: "Reservation cancelled", detail: null });
    expect(cancellationActivity(undefined)).toEqual({ title: "Reservation cancelled", detail: null });
  });
});
