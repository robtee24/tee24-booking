// POST /api/signup/returning { formSlug, phone, phoneToken, staging? }
//
// Called by the sign-up form once the mobile number is verified. Tells the form
// whether this number belongs to a past member or visitor at this club, and which
// details we already hold, so it only asks for what's missing.
//
// The verified-phone token is the proof of identity: without it nothing is
// returned. Only the member's name, a masked email and the last four of a card
// on file are disclosed (the same text-message proof signs them in to their account).
//
// It also says whether a gift certificate is waiting for this number: the form then
// sets the membership from the gift and charges nothing.
import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/db";
import { SIGNUP_PHONE_AUDIENCE, verifyPhoneVerificationToken } from "@/lib/phone-verification";
import { findReturningMember, isMinorOn, maskEmail } from "@/services/signup-returning.service";
import { giftLookupForSignup } from "@/services/gift.service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { formSlug, phone, phoneToken, staging } = await req.json().catch(() => ({}));
    if (!formSlug || !phone || !phoneToken) return NextResponse.json({ error: "Missing details" }, { status: 400 });
    const verifiedPhone = await verifyPhoneVerificationToken(String(phoneToken), String(phone), SIGNUP_PHONE_AUDIENCE);
    if (!verifiedPhone) return NextResponse.json({ error: "Please verify your mobile number first." }, { status: 400 });

    const form = await getPrisma().signupForm.findUnique({ where: { slug: String(formSlug) }, select: { active: true, locationId: true, requiredDocumentIds: true, location: { select: { phone: true } } } });
    if (!form || (!form.active && staging !== true) || !form.locationId) return NextResponse.json({ error: "Form not found" }, { status: 404 });

    const [found, gifts] = await Promise.all([
      findReturningMember(form.locationId, verifiedPhone, (form.requiredDocumentIds as string[] | null) ?? []),
      giftLookupForSignup(form.locationId, verifiedPhone),
    ]);
    // Someone who already has a membership can't start the gift from this form; the form tells them to get in touch.
    const gift = { gift: gifts.gift, giftElsewhere: gifts.elsewhere, clubPhone: form.location?.phone ?? null };
    if (found.kind !== "returning") return NextResponse.json({ ok: true, status: found.kind, ...gift });
    return NextResponse.json({
      ok: true,
      status: "returning",
      ...gift,
      firstName: found.member.firstName,
      lastName: found.member.lastName,
      emailHint: maskEmail(found.member.email),
      onFile: found.onFile,
      signedDocumentIds: found.signedDocumentIds,
      minor: isMinorOn(found.member.dob),
      card: found.card ? { brand: found.card.brand, last4: found.card.last4 } : null,
    });
  } catch (err) {
    console.error("[signup/returning]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
