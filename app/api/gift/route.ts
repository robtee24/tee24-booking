// POST /api/gift — buy a gift certificate (public gift page).
//
// Body: { attemptId, locationSlug, planId, guestCount, months, recipientName, recipientPhone,
//         message?, buyerName, buyerEmail, buyerPhone?, sourceId, verificationToken? }
//
// The price is worked out here from the club's own prices; nothing the browser sends
// about money is trusted. `attemptId` names this checkout attempt, so a double click or
// a retry after a dropped connection can never charge the card twice.
import { NextRequest, NextResponse } from "next/server";
import { clientIp, ipWindowAllowed } from "@/lib/otp-throttle";
import { memberUrl } from "@/lib/public-url";
import { GiftError, purchaseGift } from "@/services/gift.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const gate = ipWindowAllowed("gift-purchase", clientIp(req.headers), 12, 10 * 60_000);
  if (!gate.ok) return NextResponse.json({ error: "Too many attempts. Please wait a few minutes and try again." }, { status: 429 });
  try {
    const body = await req.json().catch(() => null);
    const { token, number } = await purchaseGift(body);
    return NextResponse.json({ ok: true, token, number, url: memberUrl(`/gift/${encodeURIComponent(token)}`) });
  } catch (e) {
    if (e instanceof GiftError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[gift] purchase failed", e);
    return NextResponse.json({ error: "Something went wrong on our side. If your card was charged, don't pay again: contact us and we'll sort it out." }, { status: 500 });
  }
}
