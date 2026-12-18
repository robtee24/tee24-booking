// POST /api/signup/redeem-gift { formSlug, phone, phoneToken, giftId, staging? }
//
// "Redeem a gift" on the sign-up form, for someone who is already a member. Their
// mobile number has been verified by a texted code (the same proof that signs them
// in to their account), the form has shown them the gift waiting for that number,
// and they have chosen to add it to their membership. Nothing is charged and no
// details are asked for: the gift's value goes on their account and comes off their
// upcoming membership payments.
//
// Anyone who is not yet a member redeems through the normal sign-up (POST /api/signup
// with `giftId`), which starts the gifted membership or pass.
import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/db";
import { clientIp, ipWindowAllowed } from "@/lib/otp-throttle";
import { SIGNUP_PHONE_AUDIENCE, verifyPhoneVerificationToken } from "@/lib/phone-verification";
import { GiftError, redeemGiftToAccount } from "@/services/gift.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (!ipWindowAllowed("gift-redeem", clientIp(req.headers), 20, 10 * 60_000).ok) {
      return NextResponse.json({ error: "Too many tries. Please wait a few minutes and try again." }, { status: 429 });
    }
    const { formSlug, phone, phoneToken, giftId, staging } = await req.json().catch(() => ({}));
    if (!formSlug || !phone || !phoneToken || !giftId) return NextResponse.json({ error: "Missing details" }, { status: 400 });
    const verifiedPhone = await verifyPhoneVerificationToken(String(phoneToken), String(phone), SIGNUP_PHONE_AUDIENCE);
    if (!verifiedPhone) return NextResponse.json({ error: "Please verify your mobile number first." }, { status: 400 });

    const form = await getPrisma().signupForm.findUnique({ where: { slug: String(formSlug) }, select: { active: true, locationId: true } });
    if (!form || (!form.active && staging !== true) || !form.locationId) return NextResponse.json({ error: "Form not found" }, { status: 404 });

    const done = await redeemGiftToAccount(form.locationId, verifiedPhone, String(giftId));
    return NextResponse.json({ ok: true, redeemed: done });
  } catch (err) {
    if (err instanceof GiftError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[signup/redeem-gift]", err);
    return NextResponse.json({ error: "Something went wrong on our side. Your gift has not been used. Please try again." }, { status: 500 });
  }
}
