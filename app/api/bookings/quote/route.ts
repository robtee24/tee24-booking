// POST /api/bookings/quote { phone, phoneToken, locationSlug, startLocal, endLocal, partyKind, handedness, bayNumber?, guests, additionalMembers }
//   → { ok, quote }: what this reservation costs and which bay it gets. Runs the
//     same checks as booking (bay still free, booking limits) and creates nothing.
import { NextRequest, NextResponse } from "next/server";
import { quoteWebBooking } from "@/services/web-booking.service";
import { bookingInput, failure, phoneNotVerified, verifiedPhone } from "../_shared";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const phone = await verifiedPhone(body);
    if (!phone) return phoneNotVerified();
    return NextResponse.json({ ok: true, quote: await quoteWebBooking(bookingInput(body, phone)) });
  } catch (err) {
    return failure(err, "quote");
  }
}
