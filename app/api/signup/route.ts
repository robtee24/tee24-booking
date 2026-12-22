import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/db";
import { createMember } from "@/services/member.service";
import { applyAccessState, computeDesiredAccessState } from "@/lib/access-sync";
import { audit } from "@/lib/audit";
import { emitMemberEvent } from "@/lib/events";
import { isSquareConfigured } from "@/lib/square";
import { createInvoice, ensurePayToken, publicPayUrl, runCharge, vaultCard } from "@/services/billing.service";
import { computeDiscountCents, describeDiscount, redeemDiscountForMember, stackedDiscountCents, validateDiscount } from "@/services/discount.service";
import { recordReferral } from "@/services/referral.service";
import { requiredSignupInputKeys } from "@/lib/signup-form-config";
import { SIGNUP_PHONE_AUDIENCE, verifyPhoneVerificationToken } from "@/lib/phone-verification";
import { parseImageDataUrl, saveMemberPhoto, PhotoError } from "@/services/member-photo.service";
import { signDocument } from "@/services/document.service";
import { isRecurringCadence } from "@/services/recurring-billing.service";
import { addPeriods, familyAddonFor, guestCentsFor, guestLineLabel, maxGuestsFor, membershipDisplayName } from "@/lib/membership-pricing";
import { assertFamilyMemberUnique, assertFamilyPhoneVerified, createFamilyMemberRecord, FamilyAddonError, parseFamilyMemberInput, type FamilyMemberInput } from "@/services/family-addon.service";
import { parseUploadDataUrl, saveMemberUpload, UploadError } from "@/services/member-upload.service";
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import { previewBooking } from "@/services/booking.service";
import { BAY_PARTY_LIMIT, MEMBER_DURATIONS, createMemberBooking } from "@/services/mobile-booking.service";
import { keepAlive } from "@/lib/background";
import { applyOnFile, findReturningMember } from "@/services/signup-returning.service";
import { signupInvoiceDescription } from "@/lib/signup-invoice";
import { claimGift, findRedeemableGift, recordGiftRedemption, releaseGift } from "@/services/gift.service";
import { certificateNumber, giftMembershipEnd } from "@/lib/gift";
import { adminNotify } from "@/lib/admin-notify";

const GENDERS = new Set(["MALE", "FEMALE", "OTHER", "UNSPECIFIED"]);

function ageOn(dob: Date, on: Date): number {
  let age = on.getFullYear() - dob.getFullYear();
  const m = on.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && on.getDate() < dob.getDate())) age--;
  return age;
}

export const dynamic = "force-dynamic";

/**
 * Public signup endpoint (3-step form: plan → details → payment).
 *
 * Requires a `phoneToken` from /api/signup/phone/verify that matches `phone` —
 * the verified mobile number is the member's login. Waivers configured on the
 * form are signed inline (`signatures[]`, plus a parent/guardian co-signature
 * when the member is under 18) and the profile photo (`photoDataUrl`) is stored.
 *
 * Always: creates Member (PENDING) + MembershipSubscription (PENDING) + Visitor
 * (funnel) + the first Invoice (signup fee + first period, discount, tax).
 *
 * When Square is configured and the client sent a card token (`sourceId`):
 * vault the card → charge the first invoice → on success the subscription is
 * ACTIVE with paidThroughDate/nextInvoiceDate set (via onInvoicePaid), and
 * `membership.activated` fires. On decline we return 402 with the hosted pay
 * link so the member can retry with another card.
 *
 * When Square is NOT configured the member/subscription stay PENDING (today's
 * behaviour) and the invoice is SCHEDULED for the front desk to collect.
 *
 * Signing up while reserving a bay (website booking, new guest): the body carries
 * `booking: { locationSlug, startLocal, endLocal, partyKind, handedness,
 * memberHandedness?, bayNumber?, guests, additionalMembers }`. The bay is checked
 * before the account is created, a day pass is dated for the day of the
 * reservation, and once the payment clears the reservation is made and returned
 * as `booking`. If the bay was taken in the meantime the response carries
 * `bookingError` instead and the pass stays valid for that day.
 *
 * Redeeming a gift certificate: the body carries `giftId` (from /api/signup/returning,
 * which finds the gift bought for the verified mobile number). The plan and guests then
 * come from the gift, never from the form; no discount, family add-on or card applies
 * (a gift bought at a discounted rate that needs an ID asks for it here, as `giftIdDataUrl`,
 * and it is saved for the team to check like any promotion ID);
 * nothing is charged. A gifted membership is a prepaid block: it starts today, never
 * renews and ends by itself after the months that were bought.
 *
 * GET /api/signup?formSlug=&planId=&guestCount=&code=     → discount code preview
 * GET /api/signup?formSlug=&planId=&guestCount=&promoId=  → signup promotion preview
 * The discount is computed on the plan price including any guest add-on.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const formSlug = sp.get("formSlug") ?? "";
  const code = sp.get("code") ?? "";
  const promoId = sp.get("promoId") ?? "";
  const planId = sp.get("planId");
  const guestCount = Math.max(0, Math.floor(Number(sp.get("guestCount") ?? 0)) || 0);
  const prisma = getPrisma();
  const form = await prisma.signupForm.findUnique({ where: { slug: formSlug }, include: { location: { select: { id: true, organizationId: true } } } });
  // /signup-staging previews unpublished forms; the staging flag lets those previews price out too.
  const staging = sp.get("staging") === "1";
  if (!form || (!form.active && !staging)) return NextResponse.json({ ok: false, reason: "Form not found" }, { status: 404 });
  let lookupCode = code;
  if (promoId) {
    const promo = await prisma.discount.findUnique({ where: { id: promoId }, select: { code: true, showOnSignup: true, active: true } });
    if (!promo || !promo.active || !promo.showOnSignup) return NextResponse.json({ ok: false, reason: "That promotion isn't available" });
    lookupCode = promo.code;
  } else if (!form.allowDiscountCode) {
    return NextResponse.json({ ok: false, reason: "Discount codes aren't accepted on this form" });
  }
  const r = await validateDiscount(lookupCode, { planId, signupFormId: form.id, organizationId: form.location?.organizationId ?? null });
  if (!r.ok) return NextResponse.json({ ok: false, reason: r.reason });
  const plan = planId ? await prisma.membershipPlan.findUnique({ where: { id: planId } }) : null;
  const override = plan && form.location ? await prisma.membershipPricingOverride.findUnique({ where: { planId_locationId: { planId: plan.id, locationId: form.location.id } } }) : null;
  const subtotal = plan ? (override?.priceCents ?? plan.priceCents) + guestCentsFor(plan, guestCount) : null;
  return NextResponse.json({
    ok: true,
    code: r.discount.code,
    id: r.discount.id,
    scope: r.discount.scope,
    description: describeDiscount(r.discount),
    amountCents: subtotal != null ? computeDiscountCents(r.discount, subtotal) : null,
  });
}

export async function POST(req: NextRequest) {
  // A gift certificate taken for this signup, and whether the membership it pays for has started.
  let claimedGift: { id: string; number: number; locationId: string; organizationId: string | null } | null = null;
  let giftRedeemed = false;
  try {
    const body = await req.json();
    const prisma = getPrisma();
    if (!body.formSlug || !body.planId || !body.phone) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    // The mobile number must have been verified by SMS in this session.
    const verifiedPhone = await verifyPhoneVerificationToken(body.phoneToken, String(body.phone), SIGNUP_PHONE_AUDIENCE);
    if (!verifiedPhone) return NextResponse.json({ error: "Please verify your mobile number before continuing." }, { status: 400 });

    const form = await prisma.signupForm.findUnique({
      where: { slug: String(body.formSlug) },
      include: { location: true },
    });
    // Submissions from /signup-staging may target forms that are not yet published.
    if (!form || (!form.active && body.staging !== true) || !form.location) {
      return NextResponse.json({ error: "Form not found or inactive" }, { status: 404 });
    }
    const location = form.location;
    const requiredDocIds = (form.requiredDocumentIds as string[] | null) ?? [];

    // Who does this number belong to? Someone with a membership signs in instead. A past
    // member or visitor signs up again on their own record, and what we already hold
    // (name, email, birthdate, address, photo, signed waiver) isn't asked for twice.
    const lookup = await findReturningMember(location.id, verifiedPhone, requiredDocIds);
    if (lookup.kind === "current") {
      return NextResponse.json({ error: "This mobile number already belongs to a member here. Sign in to the member portal instead." }, { status: 409 });
    }
    const returning = lookup.kind === "returning" ? lookup : null;
    if (returning) applyOnFile(body, returning);

    // A gift certificate bought for this number decides the plan and guests, and is paid in full.
    // It is looked up again here by the verified number, so the id from the form can't pick someone else's.
    const gift = body.giftId ? await findRedeemableGift(location.id, verifiedPhone) : null;
    if (body.giftId && (!gift || gift.id !== String(body.giftId))) {
      return NextResponse.json({ error: "That gift certificate is no longer available. Refresh the page and verify your number again." }, { status: 409 });
    }
    if (gift) {
      body.planId = gift.planId;
      body.guestCount = gift.guestCount;
      body.discountCode = null;
      body.discountCodes = [];
      body.promoDiscountId = null;
      body.promoDiscountIds = [];
      body.familyMembers = [];
      body.sourceId = null;
      body.useCardOnFile = false;
    }
    // The buyer chose a discounted rate the recipient has to qualify for (first responder, senior…):
    // the ID that backs it is uploaded now, and checked by the team like any promotion ID.
    let giftIdUpload: string | null = null;
    if (gift?.discountIdRequired) {
      const upload = body.giftIdDataUrl;
      if (typeof upload !== "string" || !upload) {
        return NextResponse.json({ error: `Your gift was bought at a discounted rate (${gift.discountName ?? "ID required"}). Upload your qualifying ID to redeem it.` }, { status: 400 });
      }
      try {
        parseUploadDataUrl(upload);
      } catch (e) {
        return NextResponse.json({ error: e instanceof UploadError ? e.message : "Invalid ID upload" }, { status: 400 });
      }
      giftIdUpload = upload;
    }
    const cardOnFile = body.useCardOnFile === true ? returning?.card ?? null : null;
    if (body.useCardOnFile === true && !cardOnFile) {
      return NextResponse.json({ error: "We couldn't find a card on file for you. Enter a card to continue." }, { status: 400 });
    }

    const {
      formSlug, planId, firstName, lastName, email, phone, phoneToken,
      dob, gender, addressLine1, addressLine2, city, state, zip,
      photoDataUrl, signatures, guardian, emergencyContact,
      smsConsent, emailConsent, utm, referralCode,
      discountCode, sourceId, verificationToken, customFields,
      guestCount: guestCountRaw, promoDiscountId, promoIdDataUrl, promoAcknowledged,
      promoDiscountIds, discountCodes, familyMembers,
      booking: bookingRaw,
    } = body;

    if (!formSlug || !planId || !firstName || !lastName || !email || !phone || !phoneToken) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    if (gender !== undefined && gender !== null && gender !== "" && !GENDERS.has(String(gender))) {
      return NextResponse.json({ error: "Invalid sex value" }, { status: 400 });
    }
    const dobDate = dob ? new Date(dob) : null;
    if (dobDate && Number.isNaN(dobDate.getTime())) return NextResponse.json({ error: "Invalid date of birth" }, { status: 400 });
    const isMinor = dobDate ? ageOn(dobDate, new Date()) < 18 : false;
    const guardianInput = guardian && typeof guardian === "object" && typeof guardian.name === "string" && typeof guardian.signatureSvg === "string" && guardian.name.trim() && guardian.signatureSvg
      ? { name: String(guardian.name).trim().slice(0, 120), signatureSvg: String(guardian.signatureSvg) }
      : null;
    if (photoDataUrl && typeof photoDataUrl !== "string") return NextResponse.json({ error: "Invalid photo" }, { status: 400 });

    // Required-field overrides configured on the form
    const requiredFields = requiredSignupInputKeys(form.requiredFields, { photoRequired: form.photoRequired });
    const ec = emergencyContact && typeof emergencyContact === "object"
      ? { name: String(emergencyContact.name ?? "").trim().slice(0, 120), phone: String(emergencyContact.phone ?? "").trim().slice(0, 40), relationship: String(emergencyContact.relationship ?? "").trim().slice(0, 60) }
      : null;
    const provided: Record<string, unknown> = {
      dob,
      gender: gender || returning?.onFile.gender,
      addressLine1, city, state, zip,
      photo: photoDataUrl || returning?.onFile.photo,
      emergencyContact: (ec?.name && ec?.phone ? ec : null) || returning?.onFile.emergencyContact,
    };
    const labels: Record<string, string> = { dob: "Date of birth", gender: "Sex", addressLine1: "Address", city: "City", state: "State", zip: "ZIP", photo: "Profile photo", emergencyContact: "Emergency contact" };
    for (const key of requiredFields) {
      if (key in provided && !provided[key]) return NextResponse.json({ error: `${labels[key] ?? key} is required` }, { status: 400 });
    }
    if (photoDataUrl) {
      try {
        parseImageDataUrl(photoDataUrl); // validate before we create anything
      } catch (e) {
        return NextResponse.json({ error: e instanceof PhotoError ? e.message : "Invalid photo" }, { status: 400 });
      }
    }

    // Reservation notices and bay-availability updates go out by text, so agreeing to them is part of signing up.
    if (smsConsent !== true) return NextResponse.json({ error: "Please agree to text notifications to continue." }, { status: 400 });

    const plan = await prisma.membershipPlan.findUnique({ where: { id: planId } });
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    // A gift is honoured for the plan it was bought for, even if the form has stopped selling that plan since.
    if (!gift && plan.cancelOfferOnly) return NextResponse.json({ error: "Plan not available on this form" }, { status: 400 });
    const allowed = (form.allowedPlanIds as string[] | null) ?? null;
    if (!gift && allowed && allowed.length && !allowed.includes(plan.id)) return NextResponse.json({ error: "Plan not available on this form" }, { status: 400 });

    // Waivers configured on the form must be signed inline, unless a returning member's signed copy is already on file.
    const requiredDocs = requiredDocIds.length ? await prisma.document.findMany({ where: { id: { in: requiredDocIds }, active: true } }) : [];
    const docsToSign = requiredDocs.filter((d) => !returning?.signedDocumentIds.includes(d.id));
    const sigByDoc = new Map<string, string>();
    if (Array.isArray(signatures)) {
      for (const sg of signatures) {
        if (sg && typeof sg.documentId === "string" && typeof sg.signatureSvg === "string" && sg.signatureSvg.startsWith("data:image/")) sigByDoc.set(sg.documentId, sg.signatureSvg);
      }
    }
    const unsigned = docsToSign.find((d) => !sigByDoc.has(d.id));
    if (unsigned) return NextResponse.json({ error: `Please sign the ${unsigned.name} to continue.` }, { status: 400 });
    if (isMinor && !guardianInput && (!returning || docsToSign.length)) return NextResponse.json({ error: "A parent or guardian must sign for members under 18." }, { status: 400 });

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await prisma.member.findUnique({ where: { locationId_email: { locationId: location.id, email: normalizedEmail } }, select: { id: true } });
    if (existing && existing.id !== returning?.member.id) {
      return NextResponse.json({ error: "An account with this email already exists. Sign in to the member portal with your mobile number instead." }, { status: 409 });
    }
    const phoneDigits = verifiedPhone.replace(/\D/g, "").slice(-10);

    // Location pricing override
    const override = await prisma.membershipPricingOverride.findUnique({ where: { planId_locationId: { planId: plan.id, locationId: location.id } } });
    const basePriceCents = override?.priceCents ?? plan.priceCents;
    const signupFeeCents = gift ? 0 : override?.signupFeeCents ?? plan.signupFeeCents;

    // Guests: "+ Guest" add-on on memberships, tiered guest pricing on day passes
    const guestCount = Math.max(0, Math.floor(Number(guestCountRaw ?? 0)) || 0);
    if (!gift && guestCount > maxGuestsFor(plan)) return NextResponse.json({ error: `${plan.name} allows up to ${maxGuestsFor(plan)} guest${maxGuestsFor(plan) === 1 ? "" : "s"}` }, { status: 400 });
    const guestCents = guestCentsFor(plan, guestCount);
    const priceCents = basePriceCents + guestCents;
    const displayName = membershipDisplayName(plan.name, guestCount, plan.productType);

    // Discounts stack: any number of signup promotions + discount codes (+ the form's
    // auto-apply discount). Each is computed on the membership subtotal; the total is
    // capped at the subtotal. Legacy singular fields are still accepted.
    type Validated = Extract<Awaited<ReturnType<typeof validateDiscount>>, { ok: true }>;
    const applied: Array<{ discount: Validated["discount"]; promo: NonNullable<Awaited<ReturnType<typeof prisma.discount.findUnique>>> | null }> = [];
    const seenDiscountIds = new Set<string>();
    const promoIds = [
      ...(Array.isArray(promoDiscountIds) ? promoDiscountIds : []),
      ...(promoDiscountId ? [promoDiscountId] : []),
    ].map(String).filter((v, i, a) => v && a.indexOf(v) === i);
    const promoIdUploads: Record<string, string> = body.promoIdDataUrls && typeof body.promoIdDataUrls === "object" ? body.promoIdDataUrls : {};
    for (const pid of promoIds) {
      const promo = await prisma.discount.findUnique({ where: { id: pid } });
      if (!promo || !promo.active || !promo.showOnSignup) return NextResponse.json({ error: "That promotion isn't available" }, { status: 400 });
      const v = await validateDiscount(promo.code, { planId: plan.id, signupFormId: form.id, organizationId: location.organizationId });
      if (!v.ok) return NextResponse.json({ error: v.reason }, { status: 400 });
      if (promo.requiresIdUpload) {
        const upload = promoIdUploads[pid] ?? (promoIds.length === 1 ? promoIdDataUrl : null);
        if (typeof upload !== "string" || !upload) return NextResponse.json({ error: `${promo.idUploadLabel ?? "An ID upload"} is required for ${promo.signupTitle ?? promo.name}.` }, { status: 400 });
        try {
          parseUploadDataUrl(upload);
        } catch (e) {
          return NextResponse.json({ error: e instanceof UploadError ? e.message : "Invalid ID upload" }, { status: 400 });
        }
        promoIdUploads[pid] = upload;
      }
      if (promo.commitmentMonths && promo.commitmentAcknowledgement && promoAcknowledged !== true) {
        return NextResponse.json({ error: "Please confirm you understand the promotion terms." }, { status: 400 });
      }
      if (seenDiscountIds.has(v.discount.id)) continue;
      seenDiscountIds.add(v.discount.id);
      applied.push({ discount: v.discount, promo });
    }
    const codes = [
      ...(Array.isArray(discountCodes) ? discountCodes : []),
      ...(discountCode ? [discountCode] : []),
    ].map((c) => String(c).trim()).filter((v, i, a) => v && a.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i);
    if (codes.length && form.allowDiscountCode) {
      for (const code of codes) {
        const v = await validateDiscount(code, { planId: plan.id, signupFormId: form.id, organizationId: location.organizationId });
        if (!v.ok) return NextResponse.json({ error: v.reason }, { status: 400 });
        if (seenDiscountIds.has(v.discount.id)) continue;
        seenDiscountIds.add(v.discount.id);
        applied.push({ discount: v.discount, promo: null });
      }
    }
    if (!gift && form.autoApplyDiscountId && !seenDiscountIds.has(form.autoApplyDiscountId)) {
      const auto = await prisma.discount.findUnique({ where: { id: form.autoApplyDiscountId } });
      if (auto?.active) {
        const v = await validateDiscount(auto.code, { planId: plan.id, signupFormId: form.id, organizationId: location.organizationId });
        if (v.ok) {
          seenDiscountIds.add(v.discount.id);
          applied.push({ discount: v.discount, promo: null });
        }
      }
    }
    // A one-per-member code stays one per member when someone cancels and comes back.
    if (returning) {
      for (const { discount: d } of applied) {
        if (d.perMemberLimit == null) continue;
        const used = await prisma.discountApplication.count({ where: { discountId: d.id, memberId: returning.member.id } });
        if (used >= d.perMemberLimit) return NextResponse.json({ error: `You've already used ${d.code}.` }, { status: 400 });
      }
    }
    const discountCents = stackedDiscountCents(applied.map((a) => a.discount), priceCents);
    const promos = applied.filter((a) => a.promo).map((a) => a.promo!);
    const promo = promos[0] ?? null; // kept on the subscription for the admin "promo" tag
    // A gifted membership is prepaid for a set number of months, so it is not billed like a recurring one.
    const giftedMonths = gift && isRecurringCadence(plan.billingCadence) && plan.productType === "RECURRING" ? Math.max(1, gift.months ?? 1) : null;
    const isRecurringPlan = !giftedMonths && isRecurringCadence(plan.billingCadence) && plan.productType === "RECURRING";
    const commitmentMonths = isRecurringPlan ? promos.reduce<number | null>((m, p) => (p.commitmentMonths && p.commitmentMonths > (m ?? 0) ? p.commitmentMonths : m), null) : null;
    const earlyCancelFeeCents = commitmentMonths
      ? Math.min(discountCents, promos.filter((p) => p.commitmentMonths && p.earlyCancelPolicy !== "NONE").reduce((sum, p) => sum + computeDiscountCents(p, priceCents), 0))
      : null;

    // Family add-on: extra members at a % off the plan's base price, billed to this account.
    const familyAddon = familyAddonFor(plan);
    const familyRaw: unknown[] = Array.isArray(familyMembers) ? familyMembers : [];
    if (familyRaw.length && !familyAddon) return NextResponse.json({ error: `${plan.name} doesn't include a family add-on` }, { status: 400 });
    if (familyRaw.length && isMinor) return NextResponse.json({ error: "The account holder must be 18 or older to add family members." }, { status: 400 });
    if (familyAddon && familyRaw.length > familyAddon.maxAdditional) return NextResponse.json({ error: `${plan.name} allows up to ${familyAddon.maxAdditional} family members` }, { status: 400 });
    const familyInputs: FamilyMemberInput[] = [];
    try {
      const seen = { emails: new Set<string>([normalizedEmail]), phones: new Set<string>([phoneDigits]) };
      for (let i = 0; i < familyRaw.length; i++) {
        const fi = parseFamilyMemberInput(familyRaw[i], {
          requiredFields,
          requiredDocs,
          index: i,
          // The account holder signs for their minors unless the form collected a separate guardian.
          defaultGuardian: guardianInput ?? { name: `${String(firstName).trim()} ${String(lastName).trim()}`, signatureSvg: sigByDoc.values().next().value ?? "" },
        });
        await assertFamilyPhoneVerified(fi);
        await assertFamilyMemberUnique(location.id, fi, seen);
        familyInputs.push(fi);
      }
    } catch (e) {
      if (e instanceof FamilyAddonError) return NextResponse.json({ error: e.message }, { status: e.status });
      throw e;
    }

    // Reserving a bay as part of signup: make sure the bay is there before anything is created or charged.
    const hand = (v: unknown) => (v === "LH" ? ("LH" as const) : v === "RH" ? ("RH" as const) : null);
    let bookingReq: {
      args: Parameters<typeof createMemberBooking>[1];
      startUTC: Date;
      dayStart: Date;
    } | null = null;
    if (bookingRaw && typeof bookingRaw === "object") {
      const b = bookingRaw as Record<string, unknown>;
      const tz = location.timezone || "America/New_York";
      const clean = (v: unknown) => String(v ?? "").replace(/Z$/i, "").replace(/\.\d+$/, "");
      const startUTC = fromZonedTime(clean(b.startLocal), tz);
      if (String(b.locationSlug ?? "") !== location.slug || Number.isNaN(startUTC.getTime())) {
        return NextResponse.json({ error: "That reservation isn't valid. Go back and pick a time again." }, { status: 400 });
      }
      const bay = b.bayNumber == null || b.bayNumber === "" ? null : Number(b.bayNumber);
      const partyGuests = plan.productType === "DAY_PASS" ? guestCount : Math.max(0, Math.round(Number(b.guests ?? 0)) || 0);
      const additionalMembers = Math.max(0, Math.round(Number(b.additionalMembers ?? 0)) || 0);
      if (1 + additionalMembers + partyGuests > BAY_PARTY_LIMIT) return NextResponse.json({ error: `A bay holds ${BAY_PARTY_LIMIT} people, including you.` }, { status: 400 });
      const args = {
        locationSlug: location.slug!,
        startLocal: clean(b.startLocal),
        endLocal: clean(b.endLocal),
        partyKind: b.partyKind === "SINGLE" ? ("SINGLE" as const) : ("GROUP" as const),
        handedness: hand(b.handedness) ?? ("RH" as const),
        memberHandedness: hand(b.memberHandedness),
        bayNumber: bay != null && Number.isFinite(bay) ? bay : null,
        guests: partyGuests,
        additionalMembers,
      };
      try {
        await previewBooking({ ...args, firstName, lastName, email: normalizedEmail, phone: verifiedPhone, source: "PUBLIC", durationBounds: { min: MEMBER_DURATIONS[0], max: MEMBER_DURATIONS[MEMBER_DURATIONS.length - 1] } });
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "That time is no longer available.", code: "BOOKING_UNAVAILABLE" }, { status: 409 });
      }
      bookingReq = { args, startUTC, dayStart: fromZonedTime(`${formatInTimeZone(startUTC, tz, "yyyy-MM-dd")}T00:00:00`, tz) };
    }
    /** Make the reservation once the member has paid. Never throws: a paid signup must still succeed. */
    const reserve = async (memberId: string) => {
      if (!bookingReq) return {};
      try {
        const made = await createMemberBooking(memberId, bookingReq.args);
        return { booking: { id: made.id, locationName: made.locationName, bayNumber: made.bayNumber, start: made.start.toISOString(), end: made.end.toISOString(), firstName: made.firstName, manageUrl: made.manageUrl, guestCount: made.guestCount, guestFeeCents: made.guestFeeCents } };
      } catch (e) {
        console.error("[signup] reservation after payment failed", e);
        return { bookingError: e instanceof Error ? e.message : "We couldn't hold that bay." };
      }
    };

    // Everything has been checked: take the gift, so two signups can never spend the same one.
    if (gift) {
      if (!(await claimGift(gift.id))) return NextResponse.json({ error: "This gift certificate has already been redeemed." }, { status: 409 });
      claimedGift = { id: gift.id, number: gift.number, locationId: location.id, organizationId: location.organizationId };
    }

    // Optional referrer lookup
    const referrer = referralCode
      ? await prisma.member.findUnique({ where: { referralCode: String(referralCode) } })
      : null;

    // A returning member keeps their record (history, cards, documents); only blanks are filled in.
    const member = returning
      ? await prisma.member.update({
          where: { id: returning.member.id },
          data: {
            firstName: String(firstName).trim(),
            lastName: String(lastName).trim(),
            fullName: `${String(firstName).trim()} ${String(lastName).trim()}`.trim(),
            email: normalizedEmail,
            dob: dobDate ?? undefined,
            status: "PENDING",
            membershipType: displayName,
            optInEmailMarketing: !!emailConsent,
            optInSmsMarketing: !!smsConsent,
          },
        })
      : await createMember({
          organizationId: location.organizationId,
          locationId: location.id,
          firstName,
          lastName,
          email: normalizedEmail,
          phone: verifiedPhone,
          dob: dobDate,
          status: "PENDING",
          source: utm?.source ?? "signup_form",
          optInEmailMarketing: !!emailConsent,
          optInSmsMarketing: !!smsConsent,
          membershipType: displayName,
        });
    if (returning) {
      void audit({
        organizationId: location.organizationId,
        action: "member.status-change",
        entityType: "Member",
        entityId: member.id,
        before: { status: returning.member.status },
        after: { status: "PENDING" },
        metadata: { rejoin: true, signupFormId: form.id, via: "signup_form", onFile: returning.onFile, waiverOnFile: returning.signedDocumentIds.length > 0 },
      });
    }
    // On a returning member's record a blank answer leaves what's there alone.
    const blank = returning ? undefined : null;

    // Set address & referrer link
    await prisma.member.update({
      where: { id: member.id },
      data: {
        gender: gender ? String(gender) : blank,
        addressLine1: addressLine1 || blank,
        addressLine2: addressLine2 || blank,
        city: city || blank,
        state: state || blank,
        zip: zip || blank,
        referredById: returning ? undefined : referrer?.id ?? null,
        smsConsentSource: smsConsent ? "signup_form" : undefined,
        smsConsentAt: smsConsent ? new Date() : undefined,
        guardianName: guardianInput?.name ?? undefined,
      },
    });

    if (ec?.name && !returning?.onFile.emergencyContact) {
      await prisma.emergencyContact.create({ data: { memberId: member.id, name: ec.name, phone: ec.phone || null, relationship: ec.relationship || null, isEmergency: true, isPrimary: true } }).catch((e) => console.warn("[signup] emergency contact failed", e));
    }

    // Profile photo
    if (photoDataUrl) {
      try {
        await saveMemberPhoto(member.id, photoDataUrl);
      } catch (e) {
        console.warn("[signup] photo save failed", e);
      }
    }

    // Promotion ID (military / first responder / student / senior …) for staff review
    for (const p of promos) {
      const upload = promoIdUploads[p.id];
      if (p.requiresIdUpload && upload) {
        await saveMemberUpload({ memberId: member.id, kind: "PROMO_ID", label: p.idUploadLabel ?? p.signupTitle ?? p.name, discountId: p.id, dataUrl: upload });
      }
    }
    if (gift && giftIdUpload) {
      await saveMemberUpload({ memberId: member.id, kind: "PROMO_ID", label: `Gift certificate ${certificateNumber(gift.number)}: ${gift.discountName ?? "discounted rate"}`.slice(0, 240), discountId: gift.discountId, dataUrl: giftIdUpload });
    }

    // Waivers: assign + sign in one go (signatures were collected on the form)
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
    const ua = req.headers.get("user-agent");
    for (const d of docsToSign) {
      const assignment = await prisma.documentAssignment.create({
        data: { documentId: d.id, memberId: member.id, versionAtAssign: d.version, signingToken: crypto.randomUUID(), status: "SENT" },
      });
      await signDocument({ signingToken: assignment.signingToken!, signatureSvg: sigByDoc.get(d.id)!, ipAddress: ip, userAgent: ua, guardian: guardianInput });
    }

    // Custom field values configured on the form
    const customFieldIds = (form.customFieldIds as string[] | null) ?? [];
    if (customFieldIds.length && customFields && typeof customFields === "object") {
      const defs = await prisma.customFieldDefinition.findMany({ where: { id: { in: customFieldIds } } });
      for (const def of defs) {
        const raw = (customFields as Record<string, unknown>)[def.id];
        if (raw === undefined || raw === null || raw === "") {
          if (def.required) return NextResponse.json({ error: `${def.name} is required` }, { status: 400 });
          continue;
        }
        const data: { valueText?: string; valueNumber?: number; valueDate?: Date; valueJson?: unknown } = {};
        if (def.type === "NUMBER") data.valueNumber = Number(raw);
        else if (def.type === "DATE") data.valueDate = new Date(String(raw));
        else if (def.type === "BOOLEAN") data.valueJson = Boolean(raw);
        else if (def.type === "MULTI_SELECT") data.valueJson = Array.isArray(raw) ? raw : [raw];
        else data.valueText = String(raw);
        await prisma.customFieldValue.create({ data: { fieldId: def.id, memberId: member.id, ...(data as Record<string, never>) } }).catch(() => {});
      }
    }

    // Subscription (PENDING until the first invoice is paid). A day pass bought while
    // reserving starts on the day of the reservation and runs 24 hours from the tee time.
    const passForBooking = bookingReq && plan.productType === "DAY_PASS" ? bookingReq : null;
    const startDate = passForBooking ? passForBooking.dayStart : new Date();
    const periodStart = passForBooking ? passForBooking.startUTC : startDate;
    const sub = await prisma.membershipSubscription.create({
      data: {
        memberId: member.id,
        planId: plan.id,
        locationId: location.id,
        status: "PENDING",
        startDate,
        // A gifted membership was paid for by someone else, up front: this member pays nothing per month,
        // so nothing is recorded as their recurring price (it would count as monthly revenue that never arrives).
        priceCents: giftedMonths ? 0 : priceCents,
        signupFeeCents,
        billingCadence: giftedMonths ? "ONE_OFF" : plan.billingCadence,
        autoRenew: isRecurringPlan,
        ...(giftedMonths ? { paidThroughDate: giftMembershipEnd(periodStart, giftedMonths), endDate: giftMembershipEnd(periodStart, giftedMonths), nextInvoiceDate: null } : {}),
        guestCount,
        guestCents: giftedMonths ? 0 : guestCents,
        promoDiscountId: promo?.id ?? null,
        commitmentMonths,
        commitmentEndsAt: commitmentMonths ? addPeriods(startDate, plan.billingCadence, commitmentMonths) : null,
        earlyCancelFeeCents: earlyCancelFeeCents && earlyCancelFeeCents > 0 ? earlyCancelFeeCents : null,
      },
    });

    // Family members: full member records, each with a subscription billed to this account.
    const familyCreated: Awaited<ReturnType<typeof createFamilyMemberRecord>>[] = [];
    const primaryForFamily = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });
    for (const fi of familyInputs) {
      familyCreated.push(await createFamilyMemberRecord({
        primary: primaryForFamily,
        primarySub: sub,
        plan,
        basePriceCents,
        input: fi,
        requiredDocs,
        status: "PENDING",
        startDate,
        ip,
        userAgent: ua,
        source: utm?.source ?? "signup_form",
      }));
      primaryForFamily.familyAccountId = primaryForFamily.familyAccountId ?? (await prisma.member.findUnique({ where: { id: member.id }, select: { familyAccountId: true } }))?.familyAccountId ?? null;
    }
    // One-off plans (passes, prepaid blocks) are good for plan.durationDays, not a billing period.
    const oneOffPaidThrough = giftedMonths
      ? giftMembershipEnd(periodStart, giftedMonths)
      : !isRecurringCadence(plan.billingCadence) || plan.productType !== "RECURRING"
        ? new Date(periodStart.getTime() + Math.max(1, plan.durationDays ?? 30) * 86_400_000)
        : null;
    const fixOneOffDates = async () => {
      if (!oneOffPaidThrough) return;
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { paidThroughDate: oneOffPaidThrough, endDate: oneOffPaidThrough, nextInvoiceDate: null, autoRenew: false } });
    };

    // First invoice: first period + signup fee (− discount, + tax, + surcharge when paying by card)
    const squareReady = await isSquareConfigured(location.id);
    const payingByCard = squareReady && (Boolean(sourceId) || Boolean(cardOnFile));
    // A gift was paid for when it was bought (it is under Sales), so this invoice is for nothing:
    // one line saying what was redeemed, at no charge, rather than a price with a discount against it.
    const lines = gift
      ? [{ description: `${displayName}${giftedMonths ? ` — ${giftedMonths} month${giftedMonths === 1 ? "" : "s"}` : ""}, gift certificate ${certificateNumber(gift.number)} from ${gift.buyerName}`, unitCents: 0 }]
      : [{ description: oneOffPaidThrough ? plan.name : `${plan.name} — first ${plan.billingCadence === "YEARLY" ? "year" : plan.billingCadence === "WEEKLY" ? "week" : "month"}`, unitCents: basePriceCents }];
    if (!gift && guestCents > 0) lines.push({ description: `Guest add-on — ${guestLineLabel(guestCount, plan.productType)}`, unitCents: guestCents });
    for (const fc of familyCreated) lines.push({ description: fc.lineLabel, unitCents: fc.priceCents });
    if (signupFeeCents > 0) lines.push({ description: "Signup fee", unitCents: signupFeeCents });
    const invoice = await createInvoice({
      organizationId: location.organizationId,
      locationId: location.id,
      memberId: member.id,
      subscriptionId: sub.id,
      // This name is what marks the invoice as a signup: paying it sends the welcome email and text.
      description: signupInvoiceDescription(`${displayName}${familyCreated.length ? ` + ${familyCreated.length} family` : ""}`),
      dueDate: periodStart,
      scheduledFor: periodStart,
      discountCents,
      // The club's sales tax applies to every first purchase (Louisville 6%); it isn't a per-form choice.
      taxRateBps: location.taxRateBps,
      surchargeBps: location.cardSurchargeBps,
      applySurcharge: payingByCard,
      lines,
    });
    let discountAppliedId: string | null = null;
    let remainingDiscount = discountCents;
    for (const { discount: d } of applied) {
      const cents = Math.min(remainingDiscount, computeDiscountCents(d, priceCents));
      if (cents <= 0) continue;
      remainingDiscount -= cents;
      const app = await prisma.discountApplication.create({ data: { discountId: d.id, memberId: member.id, invoiceId: invoice.id, amountCents: cents } });
      discountAppliedId ??= app.id;
      if (d.scope !== "ONE_TIME") await redeemDiscountForMember(d.id, member.id);
      else await prisma.discount.update({ where: { id: d.id }, data: { totalRedemptions: { increment: 1 } } });
    }

    // Visitor record for funnel
    await prisma.visitor.upsert({
      where: { convertedToMemberId: member.id },
      create: {
        organizationId: location.organizationId,
        locationId: location.id,
        stage: "CONVERTED",
        source: utm?.source ?? null,
        utmSource: utm?.source ?? null,
        utmMedium: utm?.medium ?? null,
        utmCampaign: utm?.campaign ?? null,
        utmTerm: utm?.term ?? null,
        utmContent: utm?.content ?? null,
        firstName, lastName, email: normalizedEmail, phone: verifiedPhone,
        convertedToMemberId: member.id,
      },
      update: { stage: "CONVERTED" },
    });

    // Auto-tags from form config
    const autoTagIds = (form.autoTagIds as string[] | null) ?? null;
    if (autoTagIds && autoTagIds.length > 0) {
      await Promise.all(autoTagIds.map((tagId) =>
        prisma.memberTag.create({ data: { memberId: member.id, tagId } }).catch(() => {})
      ));
    }

    // Referral attribution (reward kind/amount is configured via REFERRAL_REWARD_CENTS; 0 = attribution only)
    if (referrer && referrer.id !== member.id && !returning) {
      const earnedCents = Math.max(0, Math.floor(Number(process.env.REFERRAL_REWARD_CENTS ?? 0)) || 0);
      await recordReferral({ referrerId: referrer.id, referredMemberId: member.id, signupFormId: form.id, earnedCents, earnedKind: "CREDIT", discountAppliedId }).catch((e) => console.warn("[signup] recordReferral failed", e));
    }

    void audit({
      organizationId: location.organizationId,
      action: "membership.create",
      entityType: "MembershipSubscription",
      entityId: sub.id,
      after: { memberId: member.id, planId: plan.id, status: "PENDING", invoiceId: invoice.id },
      metadata: { signupFormId: form.id, utm, referralCode, giftCertificateId: gift?.id ?? null, discountCodes: applied.map((a) => a.discount.code), promoDiscountIds: promos.map((p) => p.id), guestCount, familyMemberIds: familyCreated.map((f) => f.member.id), commitmentMonths, payingByCard, returningMember: Boolean(returning), cardOnFile: Boolean(cardOnFile) },
    });

    await emitMemberEvent("member.signup", {
      memberId: member.id,
      locationId: location.id,
      organizationId: location.organizationId,
      refs: { subscriptionId: sub.id, invoiceId: invoice.id },
      vars: { planName: displayName, amount: (invoice.totalCents / 100).toFixed(2), firstName, signupFormId: form.id },
    });
    // The welcome email and text are not sent here. They go out once, when this invoice is
    // paid (onInvoicePaid), so they confirm a purchase that went through and the email can
    // carry the receipt. That also covers a declined card that is retried and family members.

    const payToken = await ensurePayToken(invoice.id);
    const payUrl = publicPayUrl(payToken);
    const redirectUrl = form.confirmationUrl ?? `/portal/welcome?memberId=${member.id}`;

    // Payment step
    if (payingByCard) {
      try {
        // A returning member may pay with the card we already hold instead of entering one.
        // collectOpenInvoices: false — saving a default card normally charges what the member owes in the
        // background, which would charge this signup invoice a second time alongside the charge just below.
        const pm = cardOnFile ?? (await vaultCard({ memberId: member.id, sourceId: String(sourceId), verificationToken: verificationToken ?? null, setDefault: true, source: "signup", collectOpenInvoices: false }));
        if (invoice.totalCents > 0) await runCharge({ invoiceId: invoice.id, paymentMethodId: pm.id, note: `Signup — ${displayName}` });
        else {
          const { onInvoicePaid } = await import("@/services/billing.service");
          await onInvoicePaid(invoice.id, { paidCents: 0, method: "COMP", receipt: false });
        }
        await fixOneOffDates();
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : "Payment failed";
        const desired = await computeDesiredAccessState(member.id);
        void applyAccessState(member.id, desired);
        for (const fc of familyCreated) void keepAlive(computeDesiredAccessState(fc.member.id).then((d) => applyAccessState(fc.member.id, d)).catch(() => {}));
        return NextResponse.json(
          { error: `We couldn't process your card: ${message}`, memberId: member.id, subscriptionId: sub.id, invoiceId: invoice.id, payToken, payUrl, paid: false, redirectUrl },
          { status: 402 },
        );
      }
      return NextResponse.json({ ok: true, memberId: member.id, subscriptionId: sub.id, invoiceId: invoice.id, paid: true, payUrl, redirectUrl, familyMemberIds: familyCreated.map((f) => f.member.id), ...(await reserve(member.id)) });
    }

    // Nothing to pay (free pass / 100% discount): activate right away.
    if (invoice.totalCents <= 0) {
      const { onInvoicePaid } = await import("@/services/billing.service");
      await onInvoicePaid(invoice.id, { paidCents: 0, method: "COMP", receipt: false });
      // The membership is live from here, so the gift is spent whatever happens next.
      if (gift) giftRedeemed = true;
      await fixOneOffDates();
      if (gift) await recordGiftRedemption(gift.id, { memberId: member.id, subscriptionId: sub.id, endsAt: oneOffPaidThrough }).catch((e) => console.error("[signup] gift redemption record failed", gift.id, e));
      return NextResponse.json({ ok: true, memberId: member.id, subscriptionId: sub.id, invoiceId: invoice.id, paid: true, payUrl, redirectUrl, familyMemberIds: familyCreated.map((f) => f.member.id), ...(await reserve(member.id)) });
    }

    // Not paying online: PENDING, access computed (disabled until payment + docs)
    const desired = await computeDesiredAccessState(member.id);
    void applyAccessState(member.id, desired);
    for (const fc of familyCreated) void keepAlive(computeDesiredAccessState(fc.member.id).then((d) => applyAccessState(fc.member.id, d)).catch(() => {}));

    return NextResponse.json({
      ok: true,
      memberId: member.id,
      subscriptionId: sub.id,
      invoiceId: invoice.id,
      paid: false,
      payUrl,
      redirectUrl,
    });
  } catch (e: unknown) {
    console.error("[signup] error", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Server error" }, { status: 500 });
  } finally {
    // The signup stopped before the gifted membership started: the certificate goes back to being
    // unused, and the team is told, because an account may have been left half set up.
    if (claimedGift && !giftRedeemed) {
      await releaseGift(claimedGift.id);
      void adminNotify({
        organizationId: claimedGift.organizationId,
        locationId: claimedGift.locationId,
        kind: "integration.alert",
        severity: "WARN",
        title: `Gift certificate ${certificateNumber(claimedGift.number)} could not be redeemed`,
        body: "Someone tried to redeem it on the signup form and the signup did not finish. The certificate is still unused. Check for a half-finished account under their number and help them complete it.",
        data: { giftCertificateId: claimedGift.id },
      });
    }
  }
}
