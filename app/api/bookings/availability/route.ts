// GET /api/bookings/availability?locationSlug=&date=YYYY-MM-DD&kind=SINGLE|GROUP&hand=RH|LH
//   → open start times for the website, on the member app's rules (30 minutes to
//     3 hours), with the free bays per slot in assignment order and, for groups,
//     the times when only single bays are left.
import { NextRequest, NextResponse } from "next/server";
import { getMobileAvailability } from "@/services/mobile-booking.service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const locationSlug = sp.get("locationSlug")?.trim();
  const date = sp.get("date")?.trim();
  const kind = sp.get("kind")?.toUpperCase();
  const hand = sp.get("hand")?.toUpperCase();
  if (!locationSlug || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "locationSlug and date required" }, { status: 400 });
  if (kind !== "SINGLE" && kind !== "GROUP") return NextResponse.json({ error: "kind must be SINGLE or GROUP" }, { status: 400 });
  try {
    const availability = await getMobileAvailability({ locationSlug, date, kind, hand: hand === "LH" ? "LH" : hand === "RH" ? "RH" : undefined });
    return NextResponse.json({ ok: true, availability });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Couldn't load times";
    return NextResponse.json({ error: message }, { status: /not found/i.test(message) ? 404 : 500 });
  }
}
