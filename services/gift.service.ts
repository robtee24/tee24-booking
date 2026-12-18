/**
 * Gift certificates (public gift page → certificate → redeemed on the signup form).
 *
 *  - Buying: the buyer picks a club, a membership (for 1–12 months) or a day pass,
 *    guests, and says who it is for (name + mobile number). The card is charged
 *    through the club's Square account and recorded the way a counter sale is: a
 *    Charge and a Sale, so it shows under Sales, in the day's takings, and can be
 *    refunded from there. The buyer gets the certificate as a PDF.
 *  - Redeeming: the recipient signs up on the club's signup form with that mobile
 *    number (verified by a texted code). The form finds the gift, sets the plan and
 *    guests from it and charges nothing; no card is asked for. A gifted membership
 *    is a prepaid block: it never renews and ends by itself on its last day.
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
import { guestTotalsCents, maxGuestsFor } from "@/lib/membership-pricing";
import { GIFT_MONTH_OPTIONS, certificateNumber, formatUsPhone, giftExpiry, giftKindOf, giftMembershipEnd, giftProductName, giftRedeemable, giftSummary, giftTotals, isGiftablePlan, validGiftMonths, type GiftKind } from "@/lib/gift";
import { findReturningMember } from "@/services/signup-returning.service";

/** A problem the buyer can fix. The message is shown as written. */
export class GiftError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "GiftError";
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const last10 = (phone: string) => phone.replace(/\D/g, "").slice(-10);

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
  square: SquarePublicConfig;
};

export type GiftCatalog = { locations: GiftCatalogLocation[]; monthOptions: number[] };

type LocationRow = { id: string; organizationId: string | null; name: string; slug: string; city: string | null; taxRateBps: number; cardSurchargeBps: number; currency: string };

/** The club's signup form and the plans on it that can be given, priced for that club. */
async function giftablePlansAt(location: { id: string }): Promise<{ formSlug: string; plans: Array<{ plan: MembershipPlan; priceCents: number }> } | null> {
  const prisma = getPrisma();
  const form = await prisma.signupForm.findFirst({ where: { locationId: location.id, active: true }, orderBy: { createdAt: "asc" }, select: { slug: true, allowedPlanIds: true } });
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
    formSlug: form.slug,
    // Memberships first, then day passes, each in the order the signup form lists them.
    plans: plans
      .filter((p) => isGiftablePlan(p))
      .sort((a, b) => Number(a.productType === "DAY_PASS") - Number(b.productType === "DAY_PASS"))
      .map((plan) => ({ plan, priceCents: override.get(plan.id) ?? plan.priceCents })),
  };
}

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
  const lineItems = [
    { description: `Gift certificate ${certificateNumber(gift.number)}: ${giftSummary(gift)}, for ${gift.recipientName}`, quantity, unitCents: gift.unitCents, totalCents: gift.subtotalCents },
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
        subtotalCents: gift.subtotalCents + gift.surchargeCents,
        taxCents: gift.taxCents,
        totalCents: gift.totalCents,
        notes: `Bought online on the gift page. Recipient: ${gift.recipientName}, ${formatUsPhone(gift.recipientPhone)}.`,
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

  const totals = giftTotals({ plan, priceCents, guestCount: input.guestCount, months, taxRateBps: location.taxRateBps, cardSurchargeBps: location.cardSurchargeBps });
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
    after: { number: gift.number, planId: plan.id, months, guestCount: input.guestCount, totalCents: totals.totalCents, saleId: gift.saleId, chargeId: charge.id },
    metadata: { locationId: location.id, via: "gift_page" },
  });

  // Someone who already has a membership here can't redeem by signing up: the team applies it for them.
  const alreadyMember = await recipientHasMembership(location.id, input.recipientPhone);
  void adminNotify({
    organizationId: location.organizationId,
    locationId: location.id,
    kind: "payment.received",
    severity: alreadyMember ? "WARN" : "INFO",
    title: `Gift certificate sold: ${giftSummary(described)}`,
    body: `${input.buyerName} bought ${certificateNumber(gift.number)} for ${input.recipientName} (${formatUsPhone(input.recipientPhone)}), $${(totals.totalCents / 100).toFixed(2)}.${alreadyMember ? " The recipient already has a membership here, so they can't redeem it by signing up: apply it to their account, then mark the certificate as used." : ""}`,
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
  subtotalCents: number;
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
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
  const what = giftSummary(view);
  const page = memberUrl(`/gift/${encodeURIComponent(view.token)}`);
  const rows = [
    [`${what}`, money(view.subtotalCents)],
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
<li>Fill in their details and sign the waiver. Nothing to pay and no card needed.</li>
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
  plan: GiftOfferPlan;
};

export type GiftLookup = {
  /** A gift this number can redeem on this club's form. */
  gift: GiftOffer | null;
  /** A gift for this number that was bought for another club. */
  elsewhere: { locationName: string; redeemUrl: string; summary: string } | null;
};

async function toOffer(g: GiftCertificate): Promise<GiftOffer | null> {
  const plan = await getPrisma().membershipPlan.findUnique({ where: { id: g.planId } });
  if (!plan) return null;
  return {
    id: g.id,
    number: certificateNumber(g.number),
    guestCount: g.guestCount,
    months: g.months,
    fromName: g.buyerName,
    message: g.message,
    summary: giftSummary(g),
    endsAt: g.months ? giftMembershipEnd(new Date(), g.months).toISOString() : null,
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
  const res = await getPrisma().giftCertificate.updateMany({ where: { id: giftId, status: "PAID" }, data: { status: "REDEEMED", redeemedAt: new Date() } });
  return res.count === 1;
}

/** The signup that claimed the gift failed before the membership started: put it back. */
export async function releaseGift(giftId: string): Promise<void> {
  await getPrisma().giftCertificate.updateMany({ where: { id: giftId, status: "REDEEMED", redeemedSubscriptionId: null }, data: { status: "PAID", redeemedAt: null } }).catch(() => {});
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
  saleId: string | null;
  expiresAt: string | null;
  redeemedAt: string | null;
  redeemedMemberId: string | null;
  redeemedMemberName: string | null;
  redeemedEndsAt: string | null;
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
    saleId: g.saleId,
    expiresAt: g.expiresAt?.toISOString() ?? null,
    redeemedAt: g.redeemedAt?.toISOString() ?? null,
    redeemedMemberId: g.redeemedMemberId,
    redeemedMemberName: g.redeemedMemberId ? nameOf.get(g.redeemedMemberId) ?? null : null,
    redeemedEndsAt: g.redeemedEndsAt?.toISOString() ?? null,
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

  let data: { status?: string; redeemedAt?: Date; adminNote?: string | null; recipientName?: string; recipientPhone?: string };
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
    data = input.action === "void" ? { status: "VOID", adminNote: note ?? g.adminNote } : { status: "REDEEMED", redeemedAt: new Date(), adminNote: note ?? "Applied by the team" };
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
    const slug = (await prisma.location.findUnique({ where: { id: used.locationId }, select: { slug: true } }))?.slug ?? "";
    void adminNotify({
      organizationId: used.organizationId,
      locationId: used.locationId,
      kind: "payment.received",
      severity: "WARN",
      title: `Gift certificate ${certificateNumber(used.number)} was refunded after it was redeemed`,
      body: `${used.recipientName} has already redeemed this gift (${giftSummary(used).replace(" for you and ", " with ")}), so their membership or pass is still running. End it on their account if it should stop.`,
      link: used.redeemedMemberId ? `/admin/locations/${slug}/members/list/${used.redeemedMemberId}` : `/admin/locations/${slug}/sales/gift-certificates`,
    });
  } catch (e) {
    console.warn("[gift] refund follow-up failed", saleId, e);
  }
}
