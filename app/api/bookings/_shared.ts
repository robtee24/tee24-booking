// Shared plumbing for the website reservation endpoints.
import { NextResponse } from "next/server";
import { BOOKING_PHONE_AUDIENCE, verifyPhoneVerificationToken } from "@/lib/phone-verification";
import { WebBookingError, type WebBookingInput } from "@/services/web-booking.service";

/**
 * Every website reservation call carries the mobile number and the short-lived
 * token issued when that number was verified by text (/api/bookings/otp/verify).
 * The number is the visitor's identity; nothing else they send is trusted.
 */
export async function verifiedPhone(body: Record<string, unknown>): Promise<string | null> {
  return verifyPhoneVerificationToken(typeof body.phoneToken === "string" ? body.phoneToken : null, String(body.phone ?? ""), BOOKING_PHONE_AUDIENCE);
}

export function phoneNotVerified() {
  return NextResponse.json({ ok: false, error: "Please verify your mobile number to continue.", code: "PHONE_NOT_VERIFIED" }, { status: 401 });
}

export function bookingInput(body: Record<string, unknown>, phone: string): WebBookingInput {
  const hand = (v: unknown) => (v === "LH" ? "LH" : v === "RH" ? "RH" : null);
  const bay = body.bayNumber == null || body.bayNumber === "" ? null : Number(body.bayNumber);
  return {
    phone,
    locationSlug: String(body.locationSlug ?? "").trim(),
    startLocal: String(body.startLocal ?? body.startISO ?? ""),
    endLocal: String(body.endLocal ?? body.endISO ?? ""),
    partyKind: body.partyKind === "SINGLE" ? "SINGLE" : "GROUP",
    handedness: hand(body.handedness) ?? "RH",
    memberHandedness: hand(body.memberHandedness),
    bayNumber: bay != null && Number.isFinite(bay) ? bay : null,
    guests: Number(body.guests ?? 0) || 0,
    additionalMembers: Number(body.additionalMembers ?? 0) || 0,
  };
}

export function failure(err: unknown, label: string) {
  if (err instanceof WebBookingError) {
    return NextResponse.json({ ok: false, error: err.message, code: err.code, ...(err.extra ?? {}) }, { status: err.status });
  }
  console.error(`[bookings] ${label} failed`, err);
  return NextResponse.json({ ok: false, error: "Something went wrong. Please try again.", code: "SERVER_ERROR" }, { status: 500 });
}
