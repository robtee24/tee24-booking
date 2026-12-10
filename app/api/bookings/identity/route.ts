// POST /api/bookings/identity { phone, phoneToken, locationSlug, staging? }
//   → { ok, identity }: member or guest, guest allowance and pricing, card on file,
//     saved handedness. Requires the token from /api/bookings/otp/verify.
import { NextRequest, NextResponse } from "next/server";
import { lookupBookingIdentity } from "@/services/web-booking.service";
import { failure, phoneNotVerified, verifiedPhone } from "../_shared";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const phone = await verifiedPhone(body);
    if (!phone) return phoneNotVerified();
    const identity = await lookupBookingIdentity(phone, String(body.locationSlug ?? "").trim(), { staging: body.staging === true });
    return NextResponse.json({ ok: true, identity });
  } catch (err) {
    return failure(err, "identity");
  }
}
