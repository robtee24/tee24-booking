// POST /api/bookings — make a website reservation.
//   { phone, phoneToken, locationSlug, startLocal, endLocal, partyKind, handedness,
//     memberHandedness?, bayNumber?, guests, additionalMembers,
//     acknowledged?, sourceId?, verificationToken? }
//
// The reservation is always for the mobile number the caller just verified
// (`phoneToken` from /api/bookings/otp/verify); who that is — member or guest —
// and what it costs are worked out on the server.
//
//   200 { ok, booking }
//   401 PHONE_NOT_VERIFIED
//   409 SIGNUP_REQUIRED   no account for this number: complete the signup form
//   402 CARD_REQUIRED     a day pass is needed and there is no card on file
//   402 CARD_DECLINED     the card failed: ask for a new one (`usedCardOnFile`)
//   409 PAID_NO_BAY       paid, but the bay went in the meantime: pick another time, no second charge
//   400 BAY_TAKEN / NO_BAY_AVAILABLE / BOOKING_LIMIT / TOO_MANY_GUESTS / PARTY_TOO_LARGE / ACK_REQUIRED
import { NextRequest, NextResponse } from "next/server";
import { createWebBooking } from "@/services/web-booking.service";
import { bookingInput, failure, phoneNotVerified, verifiedPhone } from "./_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const phone = await verifiedPhone(body);
    if (!phone) return phoneNotVerified();
    const booking = await createWebBooking(bookingInput(body, phone), {
      acknowledged: body.acknowledged === true,
      sourceId: typeof body.sourceId === "string" && body.sourceId ? body.sourceId : null,
      verificationToken: typeof body.verificationToken === "string" && body.verificationToken ? body.verificationToken : null,
    });
    return NextResponse.json({ ok: true, booking });
  } catch (err) {
    return failure(err, "create");
  }
}
