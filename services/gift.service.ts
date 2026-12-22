/**
 * Gift certificates (public gift page → certificate → redeemed on the signup form).
 *
 *  - Buying: the buyer picks a club, a membership (for 1–12 months) or a day pass,
 *    guests, and says who it is for (name + mobile number). If the recipient qualifies
 *    for a standing discount the signup form offers (first responder, senior, military,
 *    student…), the buyer can choose it: it comes off every month, as it would if the
 *    recipient signed up themselves, and the recipient uploads the ID that backs it
 *    when they redeem the gift (the team checks it, as for any signup). The card is charged
 *    through the club's Square account and recorded the way a counter sale is: a
 *    Charge and a Sale, so it shows under Sales, in the day's takings, and can be
 *    refunded from there. The buyer gets the certificate as a PDF.
 *  - Redeeming: the recipient signs up on the club's signup form with that mobile
 *    number (verified by a texted code). The form finds the gift, sets the plan and
 *    guests from it and charges nothing; no card is asked for. A gifted membership
 *    is a prepaid block: it never renews and ends by itself on its last day.
 *  - Redeeming as a member: someone who already has a renewing membership doesn't need a
 *    second one. The same form recognises them, and with one tap the gift's value goes on
 *    their account and comes off their upcoming payments (services/gift-credit.service.ts).
 *
 * The rules that don't need the database (what can be given, prices, wording) are
 * in lib/gift.ts.
 */
import type { GiftCertificate, MembershipPlan } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { adminNotify } from "@/lib/admin-notify";
import { keepAlive } from "@/lib/background";
import { toE164 } from "@/lib/phone";
import { memberUrl } from "@/lib/public-url";
import { getSquareCreds, publicConfigFromCreds, squareCreatePayment, squareSupportsCardEntry, SquareApiError, type SquarePublicConfig } from "@/lib/square";
import { guestTotalsCents, isRecurringMembership, maxGuestsFor, membershipDisplayName, type SignupPromo } from "@/lib/membership-pricing";
import { GIFT_MONTH_OPTIONS, giftCoverageLabel, giftCreditCoverage, certificateNumber, formatUsPhone, giftExpiry, giftKindOf, giftMembershipEnd, giftProductName, giftRedeemable, giftSummary, giftTotals, isGiftDiscount, isGiftablePlan, validGiftMonths, type GiftKind } from "@/lib/gift";
import { LIVE_SUBSCRIPTION_STATUSES, findReturningMember, memberIdsForPhone } from "@/services/signup-returning.service";
import { findRecurringDiscountsForMember, listSignupPromos, stackedDiscountCents } from "@/services/discount.service";

/** A problem the buyer can fix. The message is shown as written. */
export class GiftError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "GiftError";
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const last10 = (phone: string) => phone.replace(/\D/g, "").slice(-10);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

export type GiftCatalogPlan = {
  id: string;
  name: string;
  description: string | null;
  kind: GiftKind;
  /** One month, or one pass, at this club. */
  priceCents: number;
  visitsPerPeriod: number | null;
  maxGuests: number;
  /** Total added for 1, 2, 3… guests (each month for a membership, once for a pass). */
  guestTotalsCents: number[];
};

/** A discount the buyer can choose when the person they are giving to qualifies for it. */
export type GiftCatalogDiscount = {
  id: string;
  /** "25% off for Active Military, Veterans, First Responders, Students & Seniors (55+)" */
  title: string;
  type: string;
  value: number;
  /** The recipient uploads an ID when they redeem the gift. */
  requiresIdUpload: boolean;
  /** The plans it applies to; empty means all of them. */
  planIds: string[];
};

export type GiftCatalogLocation = {
  slug: string;
  name: string;
  city: string | null;
  taxRateBps: number;
  cardSurchargeBps: number;
  currency: string;
  /** The signup form the recipient redeems on. */
  formSlug: string;
  plans: GiftCatalogPlan[];
  discounts: GiftCatalogDiscount[];
  square: SquarePublicConfig;
};

export type GiftCatalog = { locations: GiftCatalogLocation[]; monthOptions: number[] };

type LocationRow = { id: string; organizationId: string | null; name: string; slug: string; city: string | null; taxRateBps: number; cardSurchargeBps: number; currency: string };

/** The club's signup form and the plans on it that can be given, priced for that club. */
async function giftablePlansAt(location: { id: string }): Promise<{ formId: string; formSlug: string; plans: Array<{ plan: MembershipPlan; priceCents: number }> } | null> {
  const prisma = getPrisma();
  const form = await prisma.signupForm.findFirst({ where: { locationId: location.id, active: true }, orderBy: { createdAt: "asc" }, select: { id: true, slug: true, allowedPlanIds: true } });
  if (!form) return null;
  const allowed = (form.allowedPlanIds as string[] | null) ?? [];
  const [plans, overrides] = await Promise.all([
    prisma.membershipPlan.findMany({
      where: { archived: false, cancelOfferOnly: false, ...(allowed.length ? { id: { in: allowed } } : {}) },
      orderBy: [{ sortOrder: "asc" }, { priceCents: "asc" }],
    }),
    prisma.membershipPricingOverride.findMany({ where: { locationId: location.id } }),
  ]);
  const override = new Map(overrides.map((o) => [o.planId, o.priceCents]));
  return {
    formId: form.id,
    formSlug: form.slug,
    // Memberships first, then day passes, each in the order the signup form lists them.
    plans: plans
      .filter((p) => isGiftablePlan(p))
      .sort((a, b) => Number(a.productType === "DAY_PASS") - Number(b.productType === "DAY_PASS"))
      .map((plan) => ({ plan, priceCents: override.get(plan.id) ?? plan.priceCents })),
  };
}

/**
 * The discounts a gift can carry at this club: the ones its signup form offers that are a standing
 * rate (see isGiftDiscount). Each says which plans it applies to, exactly as on the signup form.
 */
async function giftDiscountsAt(location: { organizationId: string | null }, formId: string): Promise<SignupPromo[]> {
  const promos = await listSignupPromos({ organizationId: location.organizationId, signupFormId: formId });
  return promos.filter((p) => isGiftDiscount(p));
}

const discountFitsPlan = (d: { planIds: string[] }, planId: string) => d.planIds.length === 0 || d.planIds.includes(planId);

/** Everything the gift page needs: each club that can sell a gift online, and what it sells. */
export async function getGiftCatalog(): Promise<GiftCatalog> {
  const prisma = getPrisma();
  const locations: LocationRow[] = await prisma.location.findMany({
    where: { disabled: false },
    orderBy: { name: "asc" },
    select: { id: true, organizationId: true, name: true, slug: true, city: true, taxRateBps: true, cardSurchargeBps: true, currency: true },
  });
  const out: GiftCatalogLocation[] = [];
  for (const loc of locations) {
    const [offer, creds] = await Promise.all([giftablePlansAt(loc), getSquareCreds(loc.id)]);
    if (!offer || !offer.plans.length || !creds || !squareSupportsCardEntry(creds)) continue;
    const discounts = await giftDiscountsAt(loc, offer.formId);
    out.push({
      slug: loc.slug,
      name: loc.name,
      city: loc.city,
      taxRateBps: loc.taxRateBps,
      cardSurchargeBps: loc.cardSurchargeBps,
      currency: loc.currency,
      formSlug: offer.formSlug,
      square: publicConfigFromCreds(creds),
      plans: offer.plans.map(({ plan, priceCents }) => ({
        id: plan.id,
        name: plan.name,
        description: plan.description,
        kind: giftKindOf(plan)!,
        priceCents,
        visitsPerPeriod: plan.visitsPerPeriod,
        maxGuests: maxGuestsFor(plan),
        guestTotalsCents: guestTotalsCents(plan),
      })),
      discounts: discounts
        .filter((d) => offer.plans.some(({ plan }) => discountFitsPlan(d, plan.id)))
        .map((d) => ({ id: d.id, title: d.title, type: d.type, value: d.value, requiresIdUpload: d.requiresIdUpload, planIds: d.planIds })),
    });
  }
  return { locations: out, monthOptions: [...GIFT_MONTH_OPTIONS] };
}

export type GiftPurchaseInput = {
  attemptId: string;
  locationSlug: string;
  planId: string;
  guestCount: number;
  months: number | null;
  /** A discount the recipient qualifies for, chosen by the buyer. */
  discountId: string | null;
  recipientName: string;
  recipientPhone: string;
  message: string | null;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string | null;
  sourceId: string;
  verificationToken: string | null;
};

/** Check and tidy what the gift page sent. Throws GiftError with a message for the buyer. */
/** What to tell the buyer when the card doesn't go through, without the processor's codes. Nothing was charged in any of these cases. */
export function declineMessage(reason: string): string {
  const r = reason.toUpperCase();
  const said = (...codes: string[]) => codes.some((c) => r.includes(c));
  const why = said("INSUFFICIENT_FUNDS")
    ? "Your bank said there isn't enough money available on that card."
    : said("CVV_FAILURE", "INVALID_CVV", "BAD_CVV")
      ? "The security code (CVV) doesn't match that card."
      : said("ADDRESS_VERIFICATION_FAILURE", "INVALID_POSTAL_CODE")
        ? "The ZIP code doesn't match the one your bank has for that card."
        : said("INVALID_EXPIRATION", "EXPIRED", "BAD_EXPIRATION")
          ? "That card has expired, or the expiry date is wrong."
          : said("INVALID_ACCOUNT", "INVALID_CARD", "CARD_NOT_SUPPORTED", "PAN_FAILURE")
            ? "That card number wasn't accepted."
            : said("DECLINE", "TRANSACTION_LIMIT", "VERIFY_", "CARDHOLDER")
              ? "Your bank declined the payment."
              : "The payment didn't go through.";
  return `${why} You have not been charged. Check the card details or try another card.`;
}

export function parseGiftPurchase(raw: unknown): GiftPurchaseInput {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof r[k] === "string" ? (r[k] as string).trim().replace(/\s+/g, " ").slice(0, max) : "");

  const attemptId = str("attemptId", 64);
  if (!/^[A-Za-z0-9-]{16,40}$/.test(attemptId)) throw new GiftError("Something went wrong starting the payment. Refresh the page and try again.");
  const locationSlug = str("locationSlug", 80);
  const planId = str("planId", 80);
  if (!locationSlug || !planId) throw new GiftError("Choose a club and what you'd like to give.");

  const recipientName = str("recipientName", 80);
  if (recipientName.length < 2) throw new GiftError("Enter the name of the person the gift is for.");
  let recipientPhone: string;
  try {
    recipientPhone = toE164(str("recipientPhone", 40));
  } catch {
    recipientPhone = "";
  }
  if (!/^\+1\d{10}$/.test(recipientPhone)) throw new GiftError("Enter the recipient's 10-digit mobile number. They redeem the gift with it.");

  const buyerName = str("buyerName", 80);
  if (buyerName.length < 2) throw new GiftError("Enter your name, so they know who the gift is from.");
  const buyerEmail = str("buyerEmail", 160).toLowerCase();
  if (!EMAIL.test(buyerEmail)) throw new GiftError("Enter a valid email address. We send the certificate and your receipt there.");
  let buyerPhone: string | null = null;
  const rawBuyerPhone = str("buyerPhone", 40);
  if (rawBuyerPhone) {
    try {
      buyerPhone = toE164(rawBuyerPhone);
    } catch {
      throw new GiftError("Check your mobile number, or leave it blank.");
    }
  }

  const sourceId = str("sourceId", 400);
  if (!sourceId) throw new GiftError("Enter your card details to continue.");

  return {
    attemptId,
    locationSlug,
    planId,
    guestCount: Math.max(0, Math.floor(Number(r.guestCount ?? 0)) || 0),
    months: r.months == null ? null : validGiftMonths(r.months),
    discountId: str("discountId", 80) || null,
    recipientName,
    recipientPhone,
    message: (typeof r.message === "string" ? r.message.trim().replace(/\s+/g, " ").slice(0, 160) : "") || null,
    buyerName,
    buyerEmail,
    buyerPhone,
    sourceId,
    verificationToken: typeof r.verificationToken === "string" && r.verificationToken ? r.verificationToken : null,
  };
}

function newToken(): string {
  return `gift_${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

const UNSURE_NOTE = "The card processor didn't answer, so we don't know whether the card was charged. Look for the payment in Square, then confirm it here to issue the certificate, or cancel it.";
const UNSURE_MESSAGE = "We couldn't confirm whether your payment went through. Please don't pay again. Our team has been told and will check; if you were charged, we'll email your certificate, and if not, we'll let you know.";

/** True only when the card processor clearly refused the payment, so nothing was charged. A timeout or outage is not that. */
function definitelyNotCharged(e: unknown): boolean {
  if (e instanceof SquareApiError) return e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
  return e instanceof Error && /^Card payment (failed|canceled|cancelled)$/.test(e.message);
}

/** Record a paid gift the way a counter sale is recorded, and open the certificate for redemption. */
async function openPaidGift(gift: GiftCertificate, chargeId: string | null, paidAt: Date): Promise<GiftCertificate> {
  const quantity = gift.productType === "DAY_PASS" ? 1 : Math.max(1, gift.months ?? 1);
  // The sale lists the gift at its full price; a discount is the sale's discount, as at the counter.
  const fullCents = gift.subtotalCents + gift.discountCents;
  const lineItems = [
    { description: `Gift certificate ${certificateNumber(gift.number)}: ${giftSummary(gift)}, for ${gift.recipientName}`, quantity, unitCents: gift.unitCents, totalCents: fullCents },
    ...(gift.surchargeCents > 0 ? [{ description: "Card surcharge", quantity: 1, unitCents: gift.surchargeCents, totalCents: gift.surchargeCents }] : []),
  ];
  return getPrisma().$transaction(async (tx) => {
    const sale = await tx.sale.create({
      data: {
        organizationId: gift.organizationId,
        locationId: gift.locationId,
        customerName: gift.buyerName,
        customerEmail: gift.buyerEmail,
        status: "PAID",
        paymentKind: "CARD",
        chargeId,
        subtotalCents: fullCents + gift.surchargeCents,
        discountCents: gift.discountCents,
        taxCents: gift.taxCents,
        totalCents: gift.totalCents,
        notes: `Bought online on the gift page. Recipient: ${gift.recipientName}, ${formatUsPhone(gift.recipientPhone)}.${gift.discountCents > 0 ? ` Discount: ${gift.discountName ?? "discounted rate"}${gift.discountIdRequired ? " (the recipient uploads their ID when they redeem it)" : ""}.` : ""}`,
        lineItems: { create: lineItems },
      },
    });
    return tx.giftCertificate.update({ where: { id: gift.id }, data: { status: "PAID", paidAt, expiresAt: giftExpiry(paidAt), saleId: sale.id, chargeId } });
  });
}

/**
 * Take payment for a gift and issue the certificate. Returns the certificate's token
 * (the buyer's confirmation page and PDF live under it).
 *
 * Safe against a double click or a retry after a lost response: `attemptId` names the
 * checkout attempt, and a second request with the same one returns the first's result
 * instead of charging again.
 */
export async function purchaseGift(raw: unknown): Promise<{ token: string; number: number }> {
  const prisma = getPrisma();
  const input = parseGiftPurchase(raw);

  const again = await prisma.giftCertificate.findUnique({ where: { attemptId: input.attemptId }, select: { token: true, number: true, status: true, adminNote: true } });
  if (again) {
    if (again.status === "PENDING" && again.adminNote) throw new GiftError(UNSURE_MESSAGE, 409);
    if (again.status === "PENDING") throw new GiftError("Your payment is still going through. Give it a moment before trying again.", 409);
    return { token: again.token, number: again.number };
  }

  const location = await prisma.location.findUnique({ where: { slug: input.locationSlug } });
  if (!location || location.disabled) throw new GiftError("That club isn't available.", 404);
  const offer = await giftablePlansAt(location);
  const chosen = offer?.plans.find((p) => p.plan.id === input.planId);
  if (!offer || !chosen) throw new GiftError("That membership or pass can't be given as a gift at this club. Go back and choose another.");
  const { plan, priceCents } = chosen;
  const kind = giftKindOf(plan)!;
  if (input.guestCount > maxGuestsFor(plan)) throw new GiftError(`${plan.name} allows up to ${maxGuestsFor(plan)} guest${maxGuestsFor(plan) === 1 ? "" : "s"}.`);
  const months = kind === "MEMBERSHIP" ? input.months : null;
  if (kind === "MEMBERSHIP" && !months) throw new GiftError("Choose how many months to give.");

  const creds = await getSquareCreds(location.id);
  if (!creds || !squareSupportsCardEntry(creds)) throw new GiftError("Gifts can't be bought online for this club at the moment. Please call us.", 409);

  // A discount is taken from the club's own list, never from what the browser says it is worth.
  const discount = input.discountId
    ? (await giftDiscountsAt(location, offer.formId)).find((d) => d.id === input.discountId && discountFitsPlan(d, plan.id)) ?? null
    : null;
  if (input.discountId && !discount) throw new GiftError("That discount can't be used on this gift. Untick it and try again.");

  const totals = giftTotals({ plan, priceCents, guestCount: input.guestCount, months, taxRateBps: location.taxRateBps, cardSurchargeBps: location.cardSurchargeBps, discount });
  if (totals.totalCents <= 0) throw new GiftError("That gift has no price set. Please call us.");

  const described = { planName: plan.name, productType: plan.productType, guestCount: input.guestCount, months };
  let gift: GiftCertificate;
  try {
    gift = await prisma.giftCertificate.create({
      data: {
        token: newToken(),
        attemptId: input.attemptId,
        organizationId: location.organizationId,
        locationId: location.id,
        planId: plan.id,
        planName: plan.name,
        productType: plan.productType,
        guestCount: input.guestCount,
        months,
        unitCents: totals.unitCents,
        subtotalCents: totals.subtotalCents,
        discountId: discount?.id ?? null,
        discountName: discount?.title ?? null,
        discountCents: totals.discountCents,
        discountIdRequired: Boolean(discount?.requiresIdUpload),
        taxCents: totals.taxCents,
        surchargeCents: totals.surchargeCents,
        totalCents: totals.totalCents,
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        message: input.message,
        buyerName: input.buyerName,
        buyerEmail: input.buyerEmail,
        buyerPhone: input.buyerPhone,
        status: "PENDING",
      },
    });
  } catch (e) {
    // The same attempt arrived twice at once: the other request is taking the payment.
    if ((e as { code?: string }).code === "P2002") throw new GiftError("Your payment is still going through. Give it a moment before trying again.", 409);
    throw e;
  }

  // Card first: it can't be undone by rolling back the database.
  const idempotencyKey = `gift_${input.attemptId}`.slice(0, 45);
  const charge = await prisma.charge.create({
    data: { organizationId: location.organizationId, locationId: location.id, amountCents: totals.totalCents, currency: location.currency, status: "PENDING", idempotencyKey },
  });
  try {
    const sq = await squareCreatePayment(creds, {
      amountCents: totals.totalCents,
      currency: location.currency,
      sourceId: input.sourceId,
      idempotencyKey,
      note: `Gift certificate ${certificateNumber(gift.number)}: ${giftSummary(described)} for ${input.recipientName}`.slice(0, 480),
      referenceId: certificateNumber(gift.number),
      verificationToken: input.verificationToken,
      buyerEmailAddress: input.buyerEmail,
    });
    await prisma.charge.update({ where: { id: charge.id }, data: { status: sq.status === "COMPLETED" ? "SUCCEEDED" : sq.status, squarePaymentId: sq.id, squareMerchantId: creds.merchantId } });
    if (sq.status !== "COMPLETED" && sq.status !== "APPROVED") throw new Error(`Card payment ${String(sq.status).toLowerCase()}`);
  } catch (e) {
    const reason = e instanceof Error ? e.message : "Payment failed";
    console.warn("[gift] card payment failed", certificateNumber(gift.number), reason);
    if (definitelyNotCharged(e)) {
      await prisma.charge.update({ where: { id: charge.id }, data: { status: "FAILED", failureReason: reason.slice(0, 500) } }).catch(() => {});
      // Nothing was sold: drop the unpaid certificate so the buyer can try another card.
      await prisma.giftCertificate.delete({ where: { id: gift.id } }).catch(() => {});
      throw new GiftError(declineMessage(reason), 402);
    }
    // No clear answer from the card processor (a timeout, an outage): the card may or may not have been
    // charged. Keep the certificate and ask the team to check, rather than invite a second payment.
    await prisma.charge.update({ where: { id: charge.id }, data: { failureReason: reason.slice(0, 500) } }).catch(() => {});
    await prisma.giftCertificate.update({ where: { id: gift.id }, data: { chargeId: charge.id, adminNote: UNSURE_NOTE } }).catch(() => {});
    void adminNotify({
      organizationId: location.organizationId,
      locationId: location.id,
      kind: "integration.alert",
      severity: "ERROR",
      title: `Gift certificate ${certificateNumber(gift.number)}: check whether the payment went through`,
      body: `${input.buyerName} (${input.buyerEmail}) tried to pay $${(totals.totalCents / 100).toFixed(2)} for a gift for ${input.recipientName}, and the card processor didn't answer. Look for the payment in Square (reference ${certificateNumber(gift.number)}), then confirm or cancel the certificate. ${reason}`.slice(0, 900),
      link: `/admin/locations/${location.slug}/sales/gift-certificates`,
    });
    throw new GiftError(UNSURE_MESSAGE, 502);
  }

  // Paid. Record it the way a counter sale is recorded, and open the certificate.
  try {
    gift = await openPaidGift(gift, charge.id, new Date());
  } catch (e) {
    // The card was charged but the paperwork failed. Keep the certificate (still PENDING, with the
    // charge on it) and tell the team loudly, rather than lose track of a payment.
    await prisma.giftCertificate.update({ where: { id: gift.id }, data: { chargeId: charge.id, adminNote: "The card was charged but the sale could not be recorded. Confirm the payment here to issue the certificate, or refund it in Square." } }).catch(() => {});
    void adminNotify({
      organizationId: location.organizationId,
      locationId: location.id,
      kind: "integration.alert",
      severity: "ERROR",
      title: `Gift certificate ${certificateNumber(gift.number)} was paid but not recorded`,
      body: `${input.buyerName} (${input.buyerEmail}) paid $${(totals.totalCents / 100).toFixed(2)} for ${input.recipientName}. ${e instanceof Error ? e.message : String(e)}`,
      link: `/admin/locations/${location.slug}/sales/gift-certificates`,
    });
    throw new GiftError("Your card was charged, but we hit a problem issuing the certificate. We've been told and will email it to you shortly. Please don't pay again.", 500);
  }

  void audit({
    organizationId: location.organizationId,
    action: "billing.charge",
    entityType: "GiftCertificate",
    entityId: gift.id,
    after: { number: gift.number, planId: plan.id, months, guestCount: input.guestCount, discountId: discount?.id ?? null, discountCents: totals.discountCents, totalCents: totals.totalCents, saleId: gift.saleId, chargeId: charge.id },
    metadata: { locationId: location.id, via: "gift_page" },
  });

  // Someone who already has a membership here redeems it the same way; it then goes toward their payments.
  const alreadyMember = await recipientHasMembership(location.id, input.recipientPhone);
  const onAccount = alreadyMember ? await accountPlanFor(location.id, input.recipientPhone, { subtotalCents: totals.subtotalCents }).catch(() => null) : null;
  const memberNote = !alreadyMember
    ? ""
    : onAccount?.how === "credit"
      ? ` The recipient is already a member here (${onAccount.membershipName}). Nothing changes on their account until they redeem it themselves; its value then goes toward their membership payments.`
      : onAccount?.how === "wait"
        ? " The recipient already has a pass or membership here that ends by itself. They can redeem this gift once that has ended, and it starts a new one."
        : " The recipient is already on a membership here that someone else pays for, or that has no monthly payment, so they will need your help to use this gift. The signup form tells them to call or text the club.";
  // Someone who puts it toward a membership they already have gets what was paid, so no ID is asked for.
  const discountNote = !discount
    ? ""
    : ` Discount: ${discount.title} (-$${(totals.discountCents / 100).toFixed(2)}).${discount.requiresIdUpload && onAccount?.how !== "credit" ? " The recipient uploads their ID when they redeem it; check it on their account then (Memberships, ID verification)." : ""}`;
  void adminNotify({
    organizationId: location.organizationId,
    locationId: location.id,
    kind: "payment.received",
    severity: alreadyMember && onAccount?.how !== "credit" && onAccount?.how !== "wait" ? "WARN" : "INFO",
    title: `Gift certificate sold: ${giftSummary(described)}`,
    body: `${input.buyerName} bought ${certificateNumber(gift.number)} for ${input.recipientName} (${formatUsPhone(input.recipientPhone)}), $${(totals.totalCents / 100).toFixed(2)}.${discountNote}${memberNote}`,
    link: `/admin/locations/${location.slug}/sales/gift-certificates`,
    data: { giftCertificateId: gift.id },
  });

  const sent = gift;
  void keepAlive(emailCertificateToBuyer(sent).catch((e) => console.warn("[gift] certificate email failed", sent.id, e)));
  return { token: gift.token, number: gift.number };
}

async function recipientHasMembership(locationId: string, phone: string): Promise<boolean> {
  const found = await findReturningMember(locationId, phone).catch(() => null);
  return found?.kind === "current";
}

/** Where the recipient goes to redeem: the club's signup form, opened ready for a gift. */
export function giftRedeemUrl(formSlug: string): string {
  return memberUrl(`/signup/${encodeURIComponent(formSlug)}?gift=1`);
}

export type GiftView = {
  token: string;
  number: string;
  status: string;
  recipientName: string;
  recipientPhone: string;
  message: string | null;
  buyerName: string;
  buyerEmail: string;
  planName: string;
  productType: string;
  guestCount: number;
  months: number | null;
  visitsPerPeriod: number | null;
  unitCents: number;
  /** What was paid before tax, after any discount. */
  subtotalCents: number;
  discountName: string | null;
  discountCents: number;
  /** The recipient uploads the ID that backs the discount when they redeem. */
  discountIdRequired: boolean;
  taxCents: number;
  surchargeCents: number;
  totalCents: number;
  purchasedAt: Date;
  expiresAt: Date | null;
  locationName: string;
  locationPhone: string | null;
  locationEmail: string | null;
  redeemUrl: string;
  /** Short address printed on the certificate, e.g. "clubhouse.tee24.golf/redeem". */
  redeemShortUrl: string;
};

/** A certificate with everything needed to show or print it. Null for an unknown or unpaid one. */
export async function getGiftView(token: string): Promise<GiftView | null> {
  const prisma = getPrisma();
  const g = await prisma.giftCertificate.findUnique({ where: { token } });
  if (!g || g.status === "PENDING") return null;
  const [location, plan, form] = await Promise.all([
    prisma.location.findUnique({ where: { id: g.locationId }, select: { name: true, phone: true, email: true } }),
    prisma.membershipPlan.findUnique({ where: { id: g.planId }, select: { visitsPerPeriod: true } }),
    prisma.signupForm.findFirst({ where: { locationId: g.locationId, active: true }, orderBy: { createdAt: "asc" }, select: { slug: true } }),
  ]);
  return {
    token: g.token,
    number: certificateNumber(g.number),
    status: g.status,
    recipientName: g.recipientName,
    recipientPhone: g.recipientPhone,
    message: g.message,
    buyerName: g.buyerName,
    buyerEmail: g.buyerEmail,
    planName: g.planName,
    productType: g.productType,
    guestCount: g.guestCount,
    months: g.months,
    visitsPerPeriod: plan?.visitsPerPeriod ?? null,
    unitCents: g.unitCents,
    subtotalCents: g.subtotalCents,
    discountName: g.discountCents > 0 ? g.discountName ?? "Discount" : null,
    discountCents: g.discountCents,
    discountIdRequired: g.discountIdRequired,
    taxCents: g.taxCents,
    surchargeCents: g.surchargeCents,
    totalCents: g.totalCents,
    purchasedAt: g.paidAt ?? g.createdAt,
    expiresAt: g.expiresAt,
    locationName: location?.name ?? "Tee24",
    locationPhone: location?.phone ?? null,
    locationEmail: location?.email ?? null,
    redeemUrl: form ? giftRedeemUrl(form.slug) : memberUrl("/redeem"),
    redeemShortUrl: memberUrl("/redeem").replace(/^https?:\/\//, ""),
  };
}

/** Email the buyer their receipt with the certificate attached. */
export async function emailCertificateToBuyer(gift: Pick<GiftCertificate, "token" | "buyerEmail" | "locationId">): Promise<boolean> {
  const view = await getGiftView(gift.token);
  if (!view) return false;
  const [{ renderGiftCertificatePdf }, { sendEmail }] = await Promise.all([import("@/lib/gift-certificate-pdf"), import("@/lib/sendEmail")]);
  const pdf = await renderGiftCertificatePdf(view);
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  const what = giftSummary(view);
  const page = memberUrl(`/gift/${encodeURIComponent(view.token)}`);
  const rows = [
    [`${what}`, money(view.subtotalCents + view.discountCents)],
    ...(view.discountCents > 0 ? [[view.discountName ?? "Discount", `-${money(view.discountCents)}`]] : []),
    ...(view.taxCents > 0 ? [["Sales tax", money(view.taxCents)]] : []),
    ...(view.surchargeCents > 0 ? [["Card surcharge", money(view.surchargeCents)]] : []),
  ];
  const html = `
<h1 style="margin:0 0 8px;font-size:20px;">Your gift for ${esc(view.recipientName)} is ready</h1>
<p style="margin:0 0 14px;color:#475569;">Thank you, ${esc(view.buyerName.split(" ")[0] ?? view.buyerName)}. The gift certificate is attached to this email as a PDF, ready to print or forward.</p>
<p style="margin:0 0 18px;"><a href="${page}" style="display:inline-block;background:#16a34a;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;">View or download the certificate</a></p>
<table style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 16px;">
${rows.map(([l, v]) => `<tr><td style="padding:6px 0;border-bottom:1px solid #e2e8f0;">${esc(l!)}</td><td style="padding:6px 0;border-bottom:1px solid #e2e8f0;text-align:right;">${v}</td></tr>`).join("")}
<tr><td style="padding:8px 0;font-weight:600;">Paid</td><td style="padding:8px 0;text-align:right;font-weight:600;">${money(view.totalCents)}</td></tr>
</table>
<p style="margin:0 0 6px;font-weight:600;">How ${esc(view.recipientName.split(" ")[0] ?? "they")} redeems it</p>
<ol style="margin:0 0 14px;padding-left:20px;color:#475569;">
<li>Go to <a href="${view.redeemUrl}">${esc(view.redeemShortUrl)}</a> (or scan the code on the certificate).</li>
<li>Enter the mobile number this gift is for, ${esc(formatUsPhone(view.recipientPhone))}, and the code we text to it.</li>
<li>Fill in their details and sign the waiver. Nothing to pay and no card needed.${view.discountIdRequired ? " Because you chose a discounted rate for them, they'll be asked to upload a photo of the ID that qualifies them for it." : ""}${view.months ? " If they're already a member there's nothing to fill in: the gift's value comes off their membership payments." : ""}</li>
</ol>
<p style="margin:0;font-size:12px;color:#94a3b8;">Certificate ${esc(view.number)} · ${esc(view.locationName)}${view.expiresAt ? ` · redeem by ${view.expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}` : ""}</p>`;
  const res = await sendEmail({
    to: gift.buyerEmail,
    subject: `Your Tee24 gift certificate for ${view.recipientName}`,
    html,
    attachments: [{ filename: `Tee24-gift-certificate-${view.number}.pdf`, content: Buffer.from(pdf).toString("base64") }],
    ledger: { locationId: gift.locationId, source: "gift.purchase" },
  });
  return res.ok;
}

// ---------------------------------------------------------------------------
// Redeeming (called by the signup form and its endpoint)
// ---------------------------------------------------------------------------

/** The plan a gift is for, in the shape the signup form already uses for its plans. */
export type GiftOfferPlan = {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  signupFeeCents: number;
  billingCadence: string;
  productType: string;
  category: string;
  durationDays: number | null;
  guestAddonCents: number | null;
  maxGuests: number;
  dayPassGuestPricing: unknown;
  visitsPerPeriod: number | null;
  familyBundle: boolean;
  familyDiscountConfig: unknown;
};

/** What the signup form shows about a gift waiting for the number that was just verified. */
export type GiftOffer = {
  id: string;
  number: string;
  guestCount: number;
  months: number | null;
  fromName: string;
  message: string | null;
  /** "2 months of The Tin Cup + Guest" */
  summary: string;
  /** When a gifted membership would end if it were redeemed today. Null for a day pass. */
  endsAt: string | null;
  /** The last day the gift can be redeemed. */
  expiresAt: string | null;
  /** The gift was bought at a discounted rate that needs an ID: the form asks for it before the gift is redeemed. */
  idUpload: { discountName: string; label: string } | null;
  plan: GiftOfferPlan;
};

export type GiftLookup = {
  /** A gift this number can redeem on this club's form. */
  gift: GiftOffer | null;
  /** A gift for this number that was bought for another club. */
  elsewhere: { locationName: string; redeemUrl: string; summary: string } | null;
};

async function toOffer(g: GiftCertificate): Promise<GiftOffer | null> {
  const prisma = getPrisma();
  const plan = await prisma.membershipPlan.findUnique({ where: { id: g.planId } });
  if (!plan) return null;
  const discount = g.discountIdRequired && g.discountId ? await prisma.discount.findUnique({ where: { id: g.discountId }, select: { idUploadLabel: true } }) : null;
  return {
    id: g.id,
    number: certificateNumber(g.number),
    guestCount: g.guestCount,
    months: g.months,
    fromName: g.buyerName,
    message: g.message,
    summary: giftSummary(g),
    endsAt: g.months ? giftMembershipEnd(new Date(), g.months).toISOString() : null,
    expiresAt: g.expiresAt?.toISOString() ?? null,
    idUpload: g.discountIdRequired ? { discountName: g.discountName ?? "a discounted rate", label: discount?.idUploadLabel?.trim() || "Upload your qualifying ID" } : null,
    plan: {
      id: plan.id,
      name: plan.name,
      description: plan.description,
      priceCents: plan.priceCents,
      // A gift is paid in full: there is no joining fee and no family add-on on it.
      signupFeeCents: 0,
      billingCadence: plan.billingCadence,
      productType: plan.productType,
      category: plan.category,
      durationDays: plan.durationDays,
      guestAddonCents: plan.guestAddonCents,
      maxGuests: plan.maxGuests,
      dayPassGuestPricing: plan.dayPassGuestPricing,
      visitsPerPeriod: plan.visitsPerPeriod,
      familyBundle: false,
      familyDiscountConfig: null,
    },
  };
}

/**
 * The gift waiting for this (already verified) mobile number at this club, oldest first.
 * `phone` must have been proved by a texted code: holding the number is what entitles someone to the gift.
 */
export async function findRedeemableGift(locationId: string, phone: string): Promise<GiftCertificate | null> {
  const digits = last10(phone);
  if (digits.length !== 10) return null;
  const rows = await getPrisma().giftCertificate.findMany({
    where: { locationId, status: "PAID", recipientPhone: { endsWith: digits } },
    orderBy: { paidAt: "asc" },
    take: 5,
  });
  return rows.find((g) => giftRedeemable(g)) ?? null;
}

/** What to tell the signup form about gifts for this number: one to redeem here, or one bought for another club. */
export async function giftLookupForSignup(locationId: string, phone: string): Promise<GiftLookup> {
  const here = await findRedeemableGift(locationId, phone);
  const offer = here ? await toOffer(here) : null;
  if (offer) return { gift: offer, elsewhere: null };
  const digits = last10(phone);
  const prisma = getPrisma();
  const others = digits.length === 10
    ? await prisma.giftCertificate.findMany({ where: { locationId: { not: locationId }, status: "PAID", recipientPhone: { endsWith: digits } }, orderBy: { paidAt: "asc" }, take: 5 })
    : [];
  const other = others.find((g) => giftRedeemable(g));
  if (!other) return { gift: null, elsewhere: null };
  const [loc, form] = await Promise.all([
    prisma.location.findUnique({ where: { id: other.locationId }, select: { name: true } }),
    prisma.signupForm.findFirst({ where: { locationId: other.locationId, active: true }, orderBy: { createdAt: "asc" }, select: { slug: true } }),
  ]);
  return { gift: null, elsewhere: loc && form ? { locationName: loc.name, redeemUrl: giftRedeemUrl(form.slug), summary: giftSummary(other) } : null };
}

/**
 * Take the gift for this signup. Returns false when someone else got there first
 * (a second tab, a double tap), so it can never start two memberships.
 */
export async function claimGift(giftId: string): Promise<boolean> {
  const res = await getPrisma().giftCertificate.updateMany({ where: { id: giftId, status: "PAID" }, data: { status: "REDEEMED", redeemedAt: new Date(), redeemedAs: "MEMBERSHIP" } });
  return res.count === 1;
}

/** The signup that claimed the gift failed before the membership started: put it back. */
export async function releaseGift(giftId: string): Promise<void> {
  await getPrisma().giftCertificate.updateMany({ where: { id: giftId, status: "REDEEMED", redeemedAs: "MEMBERSHIP", redeemedSubscriptionId: null }, data: { status: "PAID", redeemedAt: null, redeemedAs: null } }).catch(() => {});
}

/** The membership or pass the gift paid for has started. */
export async function recordGiftRedemption(giftId: string, into: { memberId: string; subscriptionId: string; endsAt: Date | null }): Promise<void> {
  const g = await getPrisma().giftCertificate.update({
    where: { id: giftId },
    data: { redeemedMemberId: into.memberId, redeemedSubscriptionId: into.subscriptionId, redeemedEndsAt: into.endsAt },
  });
  void audit({
    organizationId: g.organizationId,
    action: "membership.create",
    entityType: "GiftCertificate",
    entityId: g.id,
    after: { status: "REDEEMED", memberId: into.memberId, subscriptionId: into.subscriptionId, endsAt: into.endsAt },
    metadata: { number: g.number, memberId: into.memberId, via: "signup_form" },
  });
}

// ---------------------------------------------------------------------------
// Redeeming when the recipient is already a member
// ---------------------------------------------------------------------------

/**
 * What happens to a gift when the verified number already has a membership or pass at the club:
 *  - "credit": they have a membership that renews. The gift's value goes toward their upcoming payments.
 *  - "wait":   what they have now doesn't renew (a pass, a membership set to end, another gift). The gift
 *              stays unused; once that has ended they redeem it and it starts a new membership.
 *  - "ask":    anything else (a family member billed on someone else's account, a complimentary membership,
 *              a first payment still outstanding). The club sorts it out with them.
 */
export type GiftAccountPlan =
  | {
      how: "credit";
      memberId: string;
      firstName: string;
      /** "The Tin Cup + Guest" — what they are on now. */
      membershipName: string;
      /** What goes on their account: what was paid for the gift, before tax. */
      valueCents: number;
      /** What one of their payments comes to before tax, at today's price. */
      perPaymentCents: number;
      /** "your next 2 payments in full, and $50.00 of the one after" */
      coverage: string;
      nextPaymentOn: string | null;
      frozen: boolean;
    }
  | { how: "wait"; what: "pass" | "membership"; until: string | null }
  | { how: "ask" };

type AccountPlanInternal = GiftAccountPlan & { organizationId?: string | null; email?: string | null };

async function accountPlanFor(locationId: string, phone: string, gift: Pick<GiftCertificate, "subtotalCents">): Promise<AccountPlanInternal> {
  const prisma = getPrisma();
  const digits = last10(phone);
  const ids = digits.length === 10 ? await memberIdsForPhone(locationId, digits) : [];
  if (!ids.length) return { how: "ask" };
  const subs = await prisma.membershipSubscription.findMany({
    where: { memberId: { in: ids }, status: { in: LIVE_SUBSCRIPTION_STATUSES } },
    include: { plan: { select: { name: true, productType: true } }, member: { select: { id: true, firstName: true, email: true, organizationId: true } } },
    orderBy: { startDate: "desc" },
  });
  // A membership that renews and that they pay for themselves: the gift pays their next payments.
  const renewing = subs.find((sub) =>
    ["ACTIVE", "FROZEN", "FREEZE_SCHEDULED"].includes(sub.status) && sub.autoRenew && sub.priceCents > 0 && !sub.billedToMemberId && isRecurringMembership(sub.billingCadence, sub.plan.productType));
  if (renewing) {
    const [discounts, family] = await Promise.all([
      findRecurringDiscountsForMember(renewing.memberId, renewing.planId),
      prisma.membershipSubscription.aggregate({ _sum: { priceCents: true }, where: { familyOfSubscriptionId: renewing.id, billedToMemberId: renewing.memberId, status: { in: ["ACTIVE", "CANCEL_SCHEDULED"] } } }),
    ]);
    const perPaymentCents = Math.max(0, renewing.priceCents + (family._sum.priceCents ?? 0) - stackedDiscountCents(discounts, renewing.priceCents));
    const frozen = renewing.status === "FROZEN";
    return {
      how: "credit",
      memberId: renewing.memberId,
      firstName: renewing.member.firstName,
      membershipName: membershipDisplayName(renewing.plan.name, renewing.guestCount, renewing.plan.productType),
      valueCents: gift.subtotalCents,
      perPaymentCents,
      coverage: giftCoverageLabel(giftCreditCoverage(gift.subtotalCents, perPaymentCents)),
      nextPaymentOn: frozen ? null : renewing.nextInvoiceDate?.toISOString() ?? null,
      frozen,
      organizationId: renewing.member.organizationId,
      email: renewing.member.email,
    };
  }
  if (!subs.length || subs.some((sub) => sub.billedToMemberId || sub.status === "COMP" || sub.status === "PENDING")) return { how: "ask" };
  // What they have now runs out by itself. The gift starts a fresh membership after that.
  const ends = subs.map((sub) => sub.cancelScheduledFor ?? sub.paidThroughDate ?? sub.endDate).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  return { how: "wait", what: subs.every((sub) => sub.plan.productType === "DAY_PASS") ? "pass" : "membership", until: ends?.toISOString() ?? null };
}

const publicPlan = (plan: AccountPlanInternal): GiftAccountPlan => {
  if (plan.how !== "credit") return plan.how === "wait" ? { how: "wait", what: plan.what, until: plan.until } : { how: "ask" };
  const { organizationId, email, ...rest } = plan;
  void organizationId; void email;
  return rest;
};

/** For the signup form: how the gift waiting for this (verified) number would go onto the account it belongs to. */
export async function giftAccountPlan(locationId: string, phone: string): Promise<GiftAccountPlan | null> {
  const gift = await findRedeemableGift(locationId, phone);
  return gift ? publicPlan(await accountPlanFor(locationId, phone, gift)) : null;
}

/**
 * Put the gift on the membership the verified number already has. Nothing is charged and nothing about
 * the membership changes: the gift's value is simply used before the card at each renewal.
 */
export async function redeemGiftToAccount(locationId: string, phone: string, giftId: string): Promise<GiftAccountPlan & { how: "credit"; number: string }> {
  const prisma = getPrisma();
  const gift = await findRedeemableGift(locationId, phone);
  if (!gift || gift.id !== giftId) throw new GiftError("That gift certificate is no longer available. Refresh the page and verify your number again.", 409);
  const plan = await accountPlanFor(locationId, phone, gift);
  if (plan.how !== "credit") throw new GiftError("This gift can't be added to your membership here. Please call or text us and we'll sort it out.", 409);

  // One step: it is either still waiting or it is on this account. A second tab or a double tap gets "already redeemed".
  const claimed = await prisma.giftCertificate.updateMany({
    where: { id: gift.id, status: "PAID" },
    data: { status: "REDEEMED", redeemedAt: new Date(), redeemedAs: "CREDIT", creditCents: gift.subtotalCents, redeemedMemberId: plan.memberId },
  });
  if (claimed.count !== 1) throw new GiftError("This gift certificate has already been redeemed.", 409);

  const number = certificateNumber(gift.number);
  const value = `$${(gift.subtotalCents / 100).toFixed(2)}`;
  void audit({
    organizationId: gift.organizationId,
    action: "billing.credit-add",
    entityType: "GiftCertificate",
    entityId: gift.id,
    after: { status: "REDEEMED", redeemedAs: "CREDIT", creditCents: gift.subtotalCents, memberId: plan.memberId },
    metadata: { number: gift.number, memberId: plan.memberId, via: "signup_form" },
  });
  const slug = (await prisma.location.findUnique({ where: { id: locationId }, select: { slug: true } }))?.slug ?? "";
  void adminNotify({
    organizationId: gift.organizationId,
    locationId,
    kind: "payment.received",
    severity: "INFO",
    title: `Gift certificate ${number} redeemed by a member`,
    body: `${gift.recipientName} is already a member (${plan.membershipName}), so the gift from ${gift.buyerName} went on their account: ${value} toward their membership payments${plan.coverage ? `, enough for ${plan.coverage.replace(/\byour\b/g, "their")}` : ""}. Nothing for you to do.`,
    link: `/admin/locations/${slug}/members/list/${plan.memberId}`,
    data: { giftCertificateId: gift.id },
  });
  if (plan.email && EMAIL.test(plan.email)) {
    const to = plan.email;
    const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#0f172a;">
<h1 style="font-size:20px;margin:0 0 12px;">Your gift is on your account</h1>
<p style="margin:0 0 12px;font-size:15px;line-height:1.5;">Hi ${esc(plan.firstName)}, your gift from ${esc(gift.buyerName)} (${esc(giftSummary(gift).replace(" for you and ", " with "))}) has been added to your Tee24 membership.</p>
<p style="margin:0 0 12px;font-size:15px;line-height:1.5;"><strong>${value}</strong> will come off your membership payments${plan.coverage ? `: that covers ${esc(plan.coverage)}` : ""}. After that your card is charged as usual. Nothing else changes, and there is nothing you need to do.</p>
<p style="margin:0;font-size:12px;color:#94a3b8;">Gift certificate ${esc(number)}</p></div>`;
    void keepAlive(
      import("@/lib/sendEmail")
        .then(({ sendEmail }) => sendEmail({ to, subject: "Your Tee24 gift is on your account", html, ledger: { locationId, memberId: plan.memberId, source: "gift.redeem" } }))
        .catch((e) => console.warn("[gift] redeem email failed", gift.id, e)),
    );
  }
  return { ...(publicPlan(plan) as GiftAccountPlan & { how: "credit" }), number };
}

// ---------------------------------------------------------------------------
// Team side
// ---------------------------------------------------------------------------

export type GiftAdminRow = {
  id: string;
  token: string;
  number: string;
  status: string;
  createdAt: string;
  what: string;
  productName: string;
  recipientName: string;
  recipientPhone: string;
  buyerName: string;
  buyerEmail: string;
  totalCents: number;
  /** The discount the buyer chose for the recipient, and what it took off. Null without one. */
  discountName: string | null;
  discountCents: number;
  /** The recipient uploads their ID when they redeem; it is then on their account to check. */
  discountIdRequired: boolean;
  saleId: string | null;
  expiresAt: string | null;
  redeemedAt: string | null;
  redeemedMemberId: string | null;
  redeemedMemberName: string | null;
  redeemedEndsAt: string | null;
  /** MEMBERSHIP (started a membership or pass) | CREDIT (went toward a membership they already had) | MANUAL (closed by the team). */
  redeemedAs: string | null;
  /** CREDIT only: what is still to come off their payments. */
  creditCents: number;
  adminNote: string | null;
};

export async function listGiftCertificates(locationId: string): Promise<GiftAdminRow[]> {
  const prisma = getPrisma();
  // An unpaid attempt normally disappears on its own (a declined card) or turns into a paid certificate within
  // seconds. One that is flagged, or has sat unpaid for a while, is a payment nobody could confirm: show it.
  const stuckBefore = new Date(Date.now() - 15 * 60_000);
  const rows = await prisma.giftCertificate.findMany({
    where: { locationId, OR: [{ status: { not: "PENDING" } }, { adminNote: { not: null } }, { createdAt: { lt: stuckBefore } }] },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  const memberIds = [...new Set(rows.map((r) => r.redeemedMemberId).filter((x): x is string => !!x))];
  const members = memberIds.length ? await prisma.member.findMany({ where: { id: { in: memberIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
  const nameOf = new Map(members.map((m) => [m.id, `${m.firstName} ${m.lastName}`.trim()]));
  return rows.map((g) => ({
    id: g.id,
    token: g.token,
    number: certificateNumber(g.number),
    status: g.status === "PAID" && !giftRedeemable(g) ? "EXPIRED" : g.status === "PENDING" ? "UNCONFIRMED" : g.status,
    createdAt: (g.paidAt ?? g.createdAt).toISOString(),
    // Written for the recipient ("for you and 2 guests"); the team reads it as a list.
    what: giftSummary(g).replace(" for you and ", " with "),
    productName: giftProductName(g),
    recipientName: g.recipientName,
    recipientPhone: formatUsPhone(g.recipientPhone),
    buyerName: g.buyerName,
    buyerEmail: g.buyerEmail,
    totalCents: g.totalCents,
    discountName: g.discountCents > 0 ? g.discountName ?? "Discount" : null,
    discountCents: g.discountCents,
    discountIdRequired: g.discountIdRequired,
    saleId: g.saleId,
    expiresAt: g.expiresAt?.toISOString() ?? null,
    redeemedAt: g.redeemedAt?.toISOString() ?? null,
    redeemedMemberId: g.redeemedMemberId,
    redeemedMemberName: g.redeemedMemberId ? nameOf.get(g.redeemedMemberId) ?? null : null,
    redeemedEndsAt: g.redeemedEndsAt?.toISOString() ?? null,
    redeemedAs: g.status === "REDEEMED" ? g.redeemedAs ?? (g.redeemedSubscriptionId ? "MEMBERSHIP" : "MANUAL") : null,
    creditCents: g.creditCents,
    adminNote: g.adminNote ?? (g.status === "PENDING" ? UNSURE_NOTE : null),
  }));
}

export type GiftAdminAction =
  | { action: "mark-used"; note?: string | null }
  | { action: "void"; note?: string | null }
  | { action: "resend" }
  | { action: "confirm-paid" }
  | { action: "recipient"; recipientName?: string | null; recipientPhone?: string | null };

/**
 * Team actions on a certificate:
 *  - "mark-used": it was applied by hand (e.g. the recipient already had a membership).
 *  - "void": it should no longer be redeemable (the money side is handled under Sales → refund).
 *  - "recipient": fix the name or mobile number it was bought for (a typo would lock the recipient out).
 *  - "resend": email the buyer the certificate again.
 *  - "confirm-paid": a payment nobody could confirm at the time was found in Square: issue the certificate.
 */
export async function updateGiftCertificate(locationId: string, id: string, input: GiftAdminAction, actorId: string): Promise<void> {
  const prisma = getPrisma();
  const g = await prisma.giftCertificate.findFirst({ where: { id, locationId } });
  if (!g) throw new GiftError("Gift certificate not found", 404);
  const log = (after: Record<string, unknown>) =>
    void audit({
      organizationId: g.organizationId,
      actorId,
      action: "membership.edit",
      entityType: "GiftCertificate",
      entityId: g.id,
      before: { status: g.status, recipientName: g.recipientName, recipientPhone: g.recipientPhone },
      after,
      metadata: { number: g.number, action: input.action },
    });

  if (input.action === "resend") {
    if (g.status === "PENDING") throw new GiftError("This certificate hasn't been paid for yet.", 409);
    if (!(await emailCertificateToBuyer(g))) throw new GiftError("The email could not be sent.", 502);
    return;
  }

  if (g.status === "PENDING") {
    if (input.action === "confirm-paid") {
      // Claim it first so two people confirming at once can't record two sales.
      const claimed = await prisma.giftCertificate.updateMany({ where: { id, status: "PENDING", saleId: null }, data: { adminNote: "Payment confirmed by the team." } });
      if (claimed.count !== 1) throw new GiftError("This certificate was just changed by someone else. Refresh and check it.", 409);
      if (g.chargeId) await prisma.charge.update({ where: { id: g.chargeId }, data: { status: "SUCCEEDED", failureReason: null } }).catch(() => {});
      const paid = await openPaidGift(g, g.chargeId, new Date());
      log({ status: "PAID" });
      void keepAlive(emailCertificateToBuyer(paid).catch((e) => console.warn("[gift] certificate email failed", paid.id, e)));
      return;
    }
    if (input.action === "void") {
      const note = (input.note ?? "").trim().slice(0, 300) || "The payment did not go through.";
      const res = await prisma.giftCertificate.updateMany({ where: { id, status: "PENDING" }, data: { status: "VOID", adminNote: note } });
      if (res.count !== 1) throw new GiftError("This certificate was just changed by someone else. Refresh and check it.", 409);
      if (g.chargeId) await prisma.charge.updateMany({ where: { id: g.chargeId, status: "PENDING" }, data: { status: "FAILED" } }).catch(() => {});
      log({ status: "VOID", adminNote: note });
      return;
    }
    throw new GiftError("Check the payment first: confirm it or cancel the certificate.", 409);
  }
  if (input.action === "confirm-paid") throw new GiftError("This certificate isn't waiting on a payment.", 409);
  if (g.status !== "PAID") throw new GiftError(`This certificate is already ${g.status === "VOID" ? "cancelled" : g.status.toLowerCase()}.`, 409);

  let data: { status?: string; redeemedAt?: Date; redeemedAs?: string; adminNote?: string | null; recipientName?: string; recipientPhone?: string };
  if (input.action === "recipient") {
    const name = (input.recipientName ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
    if (name.length < 2) throw new GiftError("Enter the recipient's name.");
    let phone = "";
    try {
      phone = toE164(String(input.recipientPhone ?? ""));
    } catch {
      phone = "";
    }
    if (!/^\+1\d{10}$/.test(phone)) throw new GiftError("Enter the recipient's 10-digit mobile number.");
    data = { recipientName: name, recipientPhone: phone };
  } else {
    const note = (input.note ?? "").trim().slice(0, 300) || null;
    data = input.action === "void" ? { status: "VOID", adminNote: note ?? g.adminNote } : { status: "REDEEMED", redeemedAt: new Date(), redeemedAs: "MANUAL", adminNote: note ?? "Applied by the team" };
  }
  const res = await prisma.giftCertificate.updateMany({ where: { id, status: "PAID" }, data });
  if (res.count !== 1) throw new GiftError("This certificate was just changed by someone else. Refresh and check it.", 409);
  log(data);
}

/**
 * A gift's sale was refunded or voided under Sales. A certificate that hasn't been redeemed stops being
 * redeemable. One that has already been redeemed is left alone (the membership is running), and the team is
 * told so they can decide whether to end it.
 */
export async function onGiftSaleRefunded(saleId: string): Promise<void> {
  const prisma = getPrisma();
  try {
    const stopped = await prisma.giftCertificate.updateMany({ where: { saleId, status: "PAID" }, data: { status: "REFUNDED" } });
    if (stopped.count > 0) return;
    const used = await prisma.giftCertificate.findFirst({ where: { saleId, status: "REDEEMED" } });
    if (!used) return;
    // Went toward an existing membership: whatever hasn't been used yet stops here.
    const left = used.redeemedAs === "CREDIT" ? used.creditCents : 0;
    const spent = used.subtotalCents - left;
    if (used.redeemedAs === "CREDIT") {
      const money = (c: number) => `$${(c / 100).toFixed(2)}`;
      await prisma.giftCertificate.update({
        where: { id: used.id },
        // Nothing had come off a payment yet: it is simply a refunded gift. Otherwise it stays "redeemed" with a note of what happened.
        data: spent <= 0
          ? { status: "REFUNDED", creditCents: 0 }
          : { creditCents: 0, adminNote: `Refunded after ${money(spent)} had been used. The unused ${money(left)} was taken off the member's account.` },
      });
    }
    const slug = (await prisma.location.findUnique({ where: { id: used.locationId }, select: { slug: true } }))?.slug ?? "";
    void adminNotify({
      organizationId: used.organizationId,
      locationId: used.locationId,
      kind: "payment.received",
      severity: "WARN",
      title: `Gift certificate ${certificateNumber(used.number)} was refunded after it was redeemed`,
      body:
        used.redeemedAs === "CREDIT"
          ? spent <= 0
            ? `${used.recipientName} had put this gift toward their membership payments, but none of it had been used yet. It has been taken off their account, so their card is charged as usual. Nothing more to do.`
            : `${used.recipientName} had put this gift toward their membership payments. $${(spent / 100).toFixed(2)} of it has already been used; the remaining $${(left / 100).toFixed(2)} has been taken off their account, so their card is charged as usual from the next payment.`
          : `${used.recipientName} has already redeemed this gift (${giftSummary(used).replace(" for you and ", " with ")}), so their membership or pass is still running. End it on their account if it should stop.`,
      link: used.redeemedMemberId ? `/admin/locations/${slug}/members/list/${used.redeemedMemberId}` : `/admin/locations/${slug}/sales/gift-certificates`,
    });
  } catch (e) {
    console.warn("[gift] refund follow-up failed", saleId, e);
  }
}
