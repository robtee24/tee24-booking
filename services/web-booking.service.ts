/**
 * Website reservations (reservations.tee24.golf/book/<club>).
 *
 * The website follows the member app's booking rules. The differences come from
 * not being signed in: the visitor verifies a mobile number first, and we look
 * up who they are from that number.
 *
 *  - Member (active membership, or a pass that covers the reservation):
 *    books exactly as in the app. Guests over the plan's allowance are billed to
 *    the account at the start time.
 *  - Known guest (bought a day pass before, or has any other record without a
 *    live membership): treated like a member, but each visit needs a day pass.
 *    It is charged at checkout to the card on file; if that card fails they are
 *    asked for another one.
 *  - New guest (no record): completes the signup form, pays, and the reservation
 *    is confirmed. That path runs through /api/signup with a `booking` payload.
 *
 * The verified phone number is the only identity the client supplies. Member,
 * prices and eligibility are always worked out here.
 */
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import { getPrisma } from "@/lib/db";
import { bookingDays, bookingWindowEndYmd, ymdInTz } from "@/lib/booking-time";
import { isSquareConfigured } from "@/lib/square";
import { dayPassGuestTiers, guestCentsFor, maxGuestsFor } from "@/lib/membership-pricing";
import {
  InteractiveChargeDeclined,
  chargeInvoiceWithSource,
  computeInvoiceMath,
  createInvoice,
  memberIdsMatchingPhone,
  onInvoicePaid,
  runCharge,
  vaultCard,
  writeOffInvoice,
} from "@/services/billing.service";
import { previewBooking } from "@/services/booking.service";
import { MobileError } from "@/services/mobile-auth.service";
import { GUEST_PLAY_FEE_CENTS, MAX_EXTRA_GUESTS, UNAUTHORIZED_GUEST_FEE_CENTS, getBookingAccess, type BookingAccess } from "@/services/mobile-booking-access.service";
import { BAY_PARTY_LIMIT, MEMBER_DURATIONS, createMemberBooking, getMemberHandedness } from "@/services/mobile-booking.service";

export class WebBookingError extends Error {
  constructor(message: string, public status = 400, public code = "BAD_REQUEST", public extra?: Record<string, unknown>) {
    super(message);
    this.name = "WebBookingError";
  }
}

type Hand = "RH" | "LH";

export type DayPassOffer = {
  planId: string;
  name: string;
  priceCents: number;
  /** Price of the 1st, 2nd, 3rd… guest on the same pass. */
  guestTiersCents: number[];
  maxGuests: number;
  taxRateBps: number;
  /** Card surcharge, when the club passes one on. */
  surchargeBps: number;
};

export type WebBookingIdentity = {
  /** MEMBER: books on their membership. GUEST: known to us, pays for a day pass each visit. NEW: needs to sign up. */
  kind: "MEMBER" | "GUEST" | "NEW";
  /** GUEST only: they have bought a day pass before. */
  dayPassHolder: boolean;
  member: { firstName: string; lastInitial: string; handedness: Hand | null } | null;
  /** MEMBER: plan name. */
  planName: string | null;
  /** GUEST: why a known person isn't booking on a membership (frozen, pass ended…). */
  note: string | null;
  guests: { included: number; extraFeeCents: number; unauthorizedFeeCents: number; maxExtra: typeof MAX_EXTRA_GUESTS };
  /** A pass that is already paid for: reservations starting inside it need no payment. */
  pass: { validFrom: string; validThrough: string; guestsIncluded: number } | null;
  /** What a visit costs a guest. Null when the club sells no day pass online. */
  dayPass: DayPassOffer | null;
  /** Card we would charge for a day pass. */
  card: { brand: string | null; last4: string | null } | null;
  /** NEW: the signup form to complete. Null when online signup is switched off for this club. */
  signupFormSlug: string | null;
  rules: { bayCapacity: number; durations: number[]; bookingWindowDays: number };
};

/** Reservations open one calendar month ahead: today through the same date next month, at the club. */
function bookingRules(tz: string, now = new Date()) {
  return { bayCapacity: BAY_PARTY_LIMIT, durations: [...MEMBER_DURATIONS], bookingWindowDays: bookingDays(ymdInTz(now, tz)).length };
}

const LIVE = new Set(["ACTIVE", "COMP", "CANCEL_SCHEDULED"]);

function last10(phone: string): string {
  return phone.replace(/\D/g, "").slice(-10);
}

// ─────────────────────────────────────────────────────────────────────────────
// Who is this?
// ─────────────────────────────────────────────────────────────────────────────

type Candidate = {
  id: string;
  status: string;
  locationId: string;
  createdAt: Date;
  membershipSubscriptions: { status: string; paidThroughDate: Date | null; plan: { productType: string } }[];
};

/**
 * One phone number can match several records (a Louisville and a Clarksville
 * account, an old cancelled record). Pick the one a person would expect to be:
 * a live membership first, then a paused one, then pass history, then this club.
 */
export function rankBookingMember(c: Candidate, locationId: string, now = new Date()): number {
  const live = c.membershipSubscriptions.some((s) => LIVE.has(s.status) && (s.plan.productType === "RECURRING" || s.plan.productType === "COMP" || !s.paidThroughDate || s.paidThroughDate >= now));
  const paused = c.membershipSubscriptions.some((s) => s.status === "FROZEN" || s.status === "PENDING");
  const passHistory = c.membershipSubscriptions.some((s) => s.plan.productType === "DAY_PASS");
  return (live ? 1000 : 0) + (paused ? 100 : 0) + (passHistory ? 10 : 0) + (c.locationId === locationId ? 5 : 0) + (c.status === "ACTIVE" ? 3 : c.status === "CANCELLED" ? 0 : 1);
}

export async function findBookingMember(phone: string, locationId: string) {
  const digits = last10(phone);
  if (digits.length !== 10) return null;
  const ids = await memberIdsMatchingPhone(digits);
  if (ids.length === 0) return null;
  const rows = await getPrisma().member.findMany({
    where: { id: { in: ids }, mergedIntoId: null, status: { not: "MERGED" } },
    select: {
      id: true, firstName: true, lastName: true, email: true, phone: true, status: true,
      locationId: true, organizationId: true, createdAt: true,
      membershipSubscriptions: { select: { status: true, paidThroughDate: true, plan: { select: { productType: true } } } },
    },
  });
  if (rows.length === 0) return null;
  const now = new Date();
  return rows.sort((a, b) => rankBookingMember(b, locationId, now) - rankBookingMember(a, locationId, now) || b.createdAt.getTime() - a.createdAt.getTime())[0];
}

type BookingLocation = { id: string; slug: string; name: string; timezone: string; organizationId: string | null; taxRateBps: number; cardSurchargeBps: number };

async function loadLocation(locationSlug: string): Promise<BookingLocation> {
  const loc = await getPrisma().location.findUnique({
    where: { slug: locationSlug },
    select: { id: true, slug: true, name: true, timezone: true, organizationId: true, taxRateBps: true, cardSurchargeBps: true },
  });
  if (!loc || !loc.slug) throw new WebBookingError("That club wasn't found.", 404, "LOCATION_NOT_FOUND");
  return { ...loc, slug: loc.slug, name: loc.name ?? loc.slug, timezone: loc.timezone || "America/New_York" };
}

/**
 * The signup form a new guest completes while booking: the club's own form
 * (slug = club slug) when it sells a day pass, else its day-pass form. Forms that
 * auto-apply a discount (free first visit) are promotions, not the default path.
 * Unpublished forms are only used when `staging` is set (preview before launch).
 */
export async function bookingSignupForm(location: { id: string; slug: string }, opts: { staging?: boolean } = {}) {
  const prisma = getPrisma();
  const [forms, passPlans] = await Promise.all([
    prisma.signupForm.findMany({
      where: { locationId: location.id, autoApplyDiscountId: null, ...(opts.staging ? {} : { active: true }) },
      select: { slug: true, active: true, allowedPlanIds: true, collectTax: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.membershipPlan.findMany({ where: { productType: "DAY_PASS", archived: false }, select: { id: true } }),
  ]);
  const passIds = new Set(passPlans.map((p) => p.id));
  const withPass = forms.filter((f) => ((f.allowedPlanIds as string[] | null) ?? []).some((id) => passIds.has(id)));
  const form = withPass.find((f) => f.slug === location.slug) ?? withPass.find((f) => f.slug === `${location.slug}-day-pass`) ?? withPass[0] ?? null;
  if (!form) return null;
  const dayPassPlanId = ((form.allowedPlanIds as string[] | null) ?? []).find((id) => passIds.has(id)) ?? null;
  return { slug: form.slug, active: form.active, collectTax: form.collectTax, dayPassPlanId };
}

type OfferPlan = { id: string; name: string; productType: string; priceCents: number; billingCadence: string; maxGuests: number; guestAddonCents: number | null; dayPassGuestPricing: unknown };

/** The day pass this club sells online, at this club's price. */
async function loadDayPass(location: BookingLocation): Promise<{ offer: DayPassOffer; plan: OfferPlan } | null> {
  const prisma = getPrisma();
  // Published or not, the club's form says which pass it sells and whether tax applies.
  const form = await bookingSignupForm(location, { staging: true });
  const plans = await prisma.membershipPlan.findMany({
    where: { productType: "DAY_PASS", archived: false, OR: [{ organizationId: location.organizationId }, { organizationId: null }] },
    select: { id: true, name: true, productType: true, priceCents: true, billingCadence: true, maxGuests: true, guestAddonCents: true, dayPassGuestPricing: true, allowedLocations: true },
    orderBy: [{ sortOrder: "asc" }, { priceCents: "desc" }],
  });
  const here = plans.filter((p) => !p.allowedLocations || p.allowedLocations.split(",").map((x) => x.trim()).includes(location.id));
  const plan = here.find((p) => p.id === form?.dayPassPlanId) ?? here[0];
  if (!plan) return null;
  const override = await prisma.membershipPricingOverride.findUnique({ where: { planId_locationId: { planId: plan.id, locationId: location.id } } });
  const squareReady = await isSquareConfigured(location.id);
  return {
    plan,
    offer: {
      planId: plan.id,
      name: plan.name,
      priceCents: override?.priceCents ?? plan.priceCents,
      guestTiersCents: dayPassGuestTiers(plan).slice(0, maxGuestsFor(plan)),
      maxGuests: maxGuestsFor(plan),
      taxRateBps: location.taxRateBps,
      surchargeBps: squareReady ? location.cardSurchargeBps : 0,
    },
  };
}

async function usableCard(memberId: string) {
  const now = new Date();
  const cards = await getPrisma().paymentMethod.findMany({
    where: { memberId, squareCardId: { not: null }, status: { not: "EXPIRED" } },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
  });
  return cards.find((c) => !c.expYear || !c.expMonth || c.expYear > now.getFullYear() || (c.expYear === now.getFullYear() && c.expMonth >= now.getMonth() + 1)) ?? null;
}

/** A pass the member has already paid for (possibly for a later day). */
async function paidPass(memberId: string, now = new Date()) {
  const sub = await getPrisma().membershipSubscription.findFirst({
    where: { memberId, status: "ACTIVE", plan: { productType: "DAY_PASS" }, paidThroughDate: { gte: now } },
    orderBy: { startDate: "asc" },
    select: { startDate: true, paidThroughDate: true, guestCount: true },
  });
  return sub?.paidThroughDate ? { validFrom: sub.startDate.toISOString(), validThrough: sub.paidThroughDate.toISOString(), guestsIncluded: Math.max(0, sub.guestCount ?? 0) } : null;
}


function guestNote(access: BookingAccess): string | null {
  if (access.reason === "FROZEN") return "Your membership is frozen, so this visit needs a day pass.";
  if (access.reason === "PENDING_PAYMENT") return "Your membership starts once the first payment clears. Until then a visit needs a day pass.";
  return null;
}

export async function lookupBookingIdentity(phone: string, locationSlug: string, opts: { staging?: boolean } = {}): Promise<WebBookingIdentity> {
  const location = await loadLocation(locationSlug);
  const [member, dayPass, form] = await Promise.all([
    findBookingMember(phone, location.id),
    loadDayPass(location),
    bookingSignupForm(location, opts),
  ]);
  const rules = bookingRules(location.timezone);
  const noGuests = { included: 0, extraFeeCents: GUEST_PLAY_FEE_CENTS, unauthorizedFeeCents: UNAUTHORIZED_GUEST_FEE_CENTS, maxExtra: MAX_EXTRA_GUESTS };

  if (!member) {
    return { kind: "NEW", dayPassHolder: false, member: null, planName: null, note: null, guests: noGuests, pass: null, dayPass: dayPass?.offer ?? null, card: null, signupFormSlug: form?.slug ?? null, rules };
  }

  const [access, handedness, card, pass] = await Promise.all([getBookingAccess(member.id), getMemberHandedness(member.id), usableCard(member.id), paidPass(member.id)]);
  const who = { firstName: member.firstName, lastInitial: (member.lastName ?? "").trim().slice(0, 1).toUpperCase(), handedness };
  const cardView = card ? { brand: card.brand, last4: card.last4 } : null;
  const boughtPass = member.membershipSubscriptions.some((s) => s.plan.productType === "DAY_PASS");
  // A membership (not a day pass) is what makes someone a member; a pass holder pays per visit once it runs out.
  const now = new Date();
  const onMembership = member.membershipSubscriptions.some(
    (s) => LIVE.has(s.status) && s.plan.productType !== "DAY_PASS" && (s.plan.productType === "RECURRING" || s.plan.productType === "COMP" || !s.paidThroughDate || s.paidThroughDate >= now),
  );

  if (access.eligible && onMembership) {
    return { kind: "MEMBER", dayPassHolder: false, member: who, planName: access.planName, note: null, guests: access.guests, pass: null, dayPass: dayPass?.offer ?? null, card: cardView, signupFormSlug: null, rules };
  }
  return {
    kind: "GUEST",
    dayPassHolder: boughtPass || !!pass,
    member: who,
    planName: null,
    note: guestNote(access),
    guests: { ...noGuests, included: pass?.guestsIncluded ?? 0 },
    pass,
    dayPass: dayPass?.offer ?? null,
    card: cardView,
    signupFormSlug: null,
    rules,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// What will it cost?
// ─────────────────────────────────────────────────────────────────────────────

export type WebBookingInput = {
  /** Verified E.164 mobile number. */
  phone: string;
  locationSlug: string;
  /** Wall-clock times at the club, e.g. "2026-12-12T18:00:00". */
  startLocal: string;
  endLocal: string;
  partyKind: "SINGLE" | "GROUP";
  /** How the bay should be set up. */
  handedness: Hand;
  /** The booker's own hand, saved on their first booking. */
  memberHandedness?: Hand | null;
  /** A bay picked instead of the assigned one. */
  bayNumber?: number | null;
  /** Non-member playing guests. */
  guests: number;
  /** Other members joining (they check in themselves). */
  additionalMembers: number;
};

export type QuoteLine = { label: string; cents: number };

export type WebBookingQuote = {
  /** COVERED: a membership or paid pass covers the visit. DAY_PASS: a pass is bought at checkout. */
  mode: "COVERED" | "DAY_PASS";
  coveredBy: string | null;
  lines: QuoteLine[];
  /** Charged to the card at checkout. */
  dueNowCents: number;
  /** Guest fees billed to the member's account at the start time (waived if the reservation is cancelled first). */
  dueAtStartCents: number;
  guests: { requested: number; included: number; paid: number };
  card: { brand: string | null; last4: string | null } | null;
  bayNumber: number;
};

/** Pure pricing for a day pass with `guests` guests. */
export function dayPassQuote(offer: DayPassOffer, guests: number): { lines: QuoteLine[]; subtotalCents: number; taxCents: number; surchargeCents: number; totalCents: number } {
  const n = Math.max(0, Math.min(Math.floor(guests) || 0, offer.maxGuests));
  const lines: QuoteLine[] = [{ label: offer.name, cents: offer.priceCents }];
  for (let i = 0; i < n; i++) lines.push({ label: `Guest ${i + 1}`, cents: offer.guestTiersCents[i] ?? 0 });
  const subtotalCents = lines.reduce((s, l) => s + l.cents, 0);
  const math = computeInvoiceMath({ subtotalCents, taxRateBps: offer.taxRateBps, surchargeBps: offer.surchargeBps, applySurcharge: true });
  if (math.taxCents > 0) lines.push({ label: "Tax", cents: math.taxCents });
  if (math.surchargeCents > 0) lines.push({ label: "Card surcharge", cents: math.surchargeCents });
  return { lines, subtotalCents, taxCents: math.taxCents, surchargeCents: math.surchargeCents, totalCents: math.totalCents };
}

function cleanLocal(v: string): string {
  return String(v ?? "").replace(/Z$/i, "").replace(/\.\d+$/, "");
}

function count(v: unknown): number {
  return Math.max(0, Math.min(20, Math.round(Number(v ?? 0)) || 0));
}

type Planned = Awaited<ReturnType<typeof planWebBooking>>;

async function planWebBooking(input: WebBookingInput) {
  const location = await loadLocation(input.locationSlug);
  const member = await findBookingMember(input.phone, location.id);
  if (!member) throw new WebBookingError("We don't have an account for that number yet. Complete the signup form to reserve.", 409, "SIGNUP_REQUIRED");

  const startUTC = fromZonedTime(cleanLocal(input.startLocal), location.timezone);
  const endUTC = fromZonedTime(cleanLocal(input.endLocal), location.timezone);
  if (Number.isNaN(startUTC.getTime()) || Number.isNaN(endUTC.getTime())) throw new WebBookingError("Pick a start time.", 400, "BAD_REQUEST");
  if (startUTC.getTime() < Date.now() - 5 * 60_000) throw new WebBookingError("That start time has passed. Pick a later one.", 400, "IN_THE_PAST");
  if (ymdInTz(startUTC, location.timezone) > bookingWindowEndYmd(ymdInTz(new Date(), location.timezone))) throw new WebBookingError("Reservations open one month ahead. Pick an earlier day.", 400, "TOO_FAR_AHEAD");

  const guests = count(input.guests);
  const additionalMembers = count(input.additionalMembers);
  const kind: "SINGLE" | "GROUP" = input.partyKind === "GROUP" ? "GROUP" : "SINGLE";
  if (1 + additionalMembers + guests > BAY_PARTY_LIMIT) throw new WebBookingError(`A bay holds ${BAY_PARTY_LIMIT} people, including you.`, 400, "PARTY_TOO_LARGE");

  const access = await getBookingAccess(member.id, startUTC);
  const bookingArgs = {
    locationSlug: location.slug,
    startLocal: cleanLocal(input.startLocal),
    endLocal: cleanLocal(input.endLocal),
    partyKind: kind,
    handedness: input.handedness === "LH" ? ("LH" as const) : ("RH" as const),
    memberHandedness: input.memberHandedness ?? null,
    bayNumber: input.bayNumber ?? null,
    guests,
    additionalMembers,
  };
  return { location, member, startUTC, endUTC, guests, additionalMembers, kind, access, bookingArgs };
}

/** Would the booking go through, and on which bay? Same checks as the real thing, nothing created. */
async function preview(p: Planned) {
  try {
    return await previewBooking({
      ...p.bookingArgs,
      firstName: p.member.firstName,
      lastName: p.member.lastName,
      email: p.member.email,
      phone: p.member.phone,
      source: "PUBLIC",
      memberId: p.member.id,
      durationBounds: { min: MEMBER_DURATIONS[0], max: MEMBER_DURATIONS[MEMBER_DURATIONS.length - 1] },
    });
  } catch (err) {
    throw bookingFailure(err);
  }
}

function bookingFailure(err: unknown): WebBookingError {
  if (err instanceof WebBookingError) return err;
  if (err instanceof MobileError) return new WebBookingError(err.message, err.status, err.code, err.extra);
  const msg = err instanceof Error ? err.message : "Couldn't create the reservation";
  const code = /Pick another bay/i.test(msg) ? "BAY_TAKEN" : /No bay available|not available/i.test(msg) ? "NO_BAY_AVAILABLE" : /already have|back-to-back|in a row|at a time/i.test(msg) ? "BOOKING_LIMIT" : "BOOKING_FAILED";
  return new WebBookingError(msg, 400, code);
}

export async function quoteWebBooking(input: WebBookingInput): Promise<WebBookingQuote> {
  const p = await planWebBooking(input);
  const { bayNumber } = await preview(p);
  const card = await usableCard(p.member.id);
  const cardView = card ? { brand: card.brand, last4: card.last4 } : null;

  if (p.access.eligible) {
    const included = p.access.guests.included;
    const maxTotal = Math.min(included + MAX_EXTRA_GUESTS[p.kind], BAY_PARTY_LIMIT - 1);
    if (p.guests > maxTotal) throw new WebBookingError(`That's more playing guests than one ${p.kind === "GROUP" ? "group" : "single"} bay allows (${maxTotal}).`, 400, "TOO_MANY_GUESTS", { maxGuests: maxTotal });
    const paid = Math.max(0, p.guests - included);
    const lines: QuoteLine[] = [{ label: p.access.planName ?? "Membership", cents: 0 }];
    if (p.guests > 0 && included > 0) lines.push({ label: `${Math.min(p.guests, included)} guest${Math.min(p.guests, included) === 1 ? "" : "s"} included with your plan`, cents: 0 });
    if (paid > 0) lines.push({ label: `${paid} extra guest${paid === 1 ? "" : "s"} × $${(GUEST_PLAY_FEE_CENTS / 100).toFixed(0)}`, cents: paid * GUEST_PLAY_FEE_CENTS });
    return { mode: "COVERED", coveredBy: p.access.planName, lines, dueNowCents: 0, dueAtStartCents: paid * GUEST_PLAY_FEE_CENTS, guests: { requested: p.guests, included, paid }, card: cardView, bayNumber };
  }

  const pass = await loadDayPass(p.location);
  if (!pass) throw new WebBookingError("This club doesn't sell day passes online yet. Call the club to reserve.", 409, "NO_DAY_PASS");
  if (p.guests > pass.offer.maxGuests) throw new WebBookingError(`A day pass covers up to ${pass.offer.maxGuests} guest${pass.offer.maxGuests === 1 ? "" : "s"}.`, 400, "TOO_MANY_GUESTS", { maxGuests: pass.offer.maxGuests });
  const q = dayPassQuote(pass.offer, p.guests);
  return { mode: "DAY_PASS", coveredBy: null, lines: q.lines, dueNowCents: q.totalCents, dueAtStartCents: 0, guests: { requested: p.guests, included: p.guests, paid: p.guests }, card: cardView, bayNumber };
}

// ─────────────────────────────────────────────────────────────────────────────
// Book it
// ─────────────────────────────────────────────────────────────────────────────

export type WebBookingPayment = {
  /** "I understand my card will be charged" — required whenever a day pass is bought. */
  acknowledged?: boolean;
  /** A new card from the Square form. Without it the card on file is charged. */
  sourceId?: string | null;
  verificationToken?: string | null;
};

export type WebBookingResult = {
  id: string;
  locationName: string;
  bayNumber: number;
  start: string;
  end: string;
  firstName: string;
  manageUrl: string;
  guestCount: number;
  /** Charged at checkout (day pass). */
  chargedCents: number;
  /** Guest fees that will be billed at the start time. */
  guestFeeCents: number;
};

/**
 * Buy a day pass for the day of the reservation and charge it now. On a decline
 * nothing is left behind: the pass and its invoice are voided and the caller asks
 * for another card.
 */
async function buyDayPass(p: Planned, payment: WebBookingPayment): Promise<{ chargedCents: number }> {
  const prisma = getPrisma();
  const pass = await loadDayPass(p.location);
  if (!pass) throw new WebBookingError("This club doesn't sell day passes online yet. Call the club to reserve.", 409, "NO_DAY_PASS");
  if (p.guests > pass.offer.maxGuests) throw new WebBookingError(`A day pass covers up to ${pass.offer.maxGuests} guest${pass.offer.maxGuests === 1 ? "" : "s"}.`, 400, "TOO_MANY_GUESTS", { maxGuests: pass.offer.maxGuests });
  if (!(await isSquareConfigured(p.location.id))) throw new WebBookingError("Online payments aren't available at this club right now. Call the club to reserve.", 503, "PAYMENTS_UNAVAILABLE");

  const sourceId = payment.sourceId ? String(payment.sourceId) : null;
  const onFile = sourceId ? null : await usableCard(p.member.id);
  if (!sourceId && !onFile) throw new WebBookingError("Add a card to pay for your day pass.", 402, "CARD_REQUIRED");

  // A double-submitted checkout must not buy two passes.
  const inFlight = await prisma.membershipSubscription.findFirst({
    where: { memberId: p.member.id, planId: pass.plan.id, status: "PENDING", createdAt: { gt: new Date(Date.now() - 60_000) } },
    select: { id: true },
  });
  if (inFlight) throw new WebBookingError("We're already processing your reservation. Give it a moment.", 409, "IN_PROGRESS");

  const tz = p.location.timezone;
  const quote = dayPassQuote(pass.offer, p.guests);
  const guestCents = guestCentsFor(pass.plan, p.guests);
  // Good from the start of the reservation's day through 24 hours after the tee time.
  const dayStart = fromZonedTime(`${formatInTimeZone(p.startUTC, tz, "yyyy-MM-dd")}T00:00:00`, tz);
  const when = formatInTimeZone(p.startUTC, tz, "EEE MMM d, h:mm a");

  const sub = await prisma.membershipSubscription.create({
    data: {
      memberId: p.member.id,
      planId: pass.plan.id,
      locationId: p.location.id,
      status: "PENDING",
      startDate: dayStart,
      priceCents: pass.offer.priceCents + guestCents,
      signupFeeCents: 0,
      billingCadence: pass.plan.billingCadence,
      autoRenew: false,
      guestCount: p.guests,
      guestCents,
    },
  });
  const invoice = await createInvoice({
    organizationId: p.location.organizationId,
    locationId: p.location.id,
    memberId: p.member.id,
    subscriptionId: sub.id,
    description: `${pass.plan.name} — reservation ${when}`,
    dueDate: p.startUTC,
    scheduledFor: p.startUTC,
    taxRateBps: pass.offer.taxRateBps,
    surchargeBps: pass.offer.surchargeBps,
    applySurcharge: true,
    lines: [
      { description: `${pass.plan.name} (${when})`, unitCents: pass.offer.priceCents },
      ...Array.from({ length: p.guests }, (_, i) => ({ description: `Guest ${i + 1}`, unitCents: pass.offer.guestTiersCents[i] ?? 0 })),
    ],
    adminNotes: "Day pass bought at website reservation checkout.",
  });

  const note = `${pass.plan.name} — reservation ${when}`;
  try {
    if (invoice.totalCents <= 0) {
      await onInvoicePaid(invoice.id, { paidCents: 0, method: "COMP", receipt: false });
    } else if (sourceId && p.member.locationId === p.location.id) {
      // Keep the new card on file so the next visit charges it. Old unpaid invoices are not swept onto it.
      const card = await vaultCard({ memberId: p.member.id, sourceId, verificationToken: payment.verificationToken ?? null, setDefault: true, source: "portal", collectOpenInvoices: false });
      await runCharge({ invoiceId: invoice.id, paymentMethodId: card.id, note, interactive: true });
    } else if (sourceId) {
      // Member record lives at another club (separate card vault): charge once, don't store.
      await chargeInvoiceWithSource({ invoiceId: invoice.id, sourceId, verificationToken: payment.verificationToken ?? null, note, interactive: true });
    } else {
      await runCharge({ invoiceId: invoice.id, paymentMethodId: onFile!.id, note, interactive: true });
    }
  } catch (err) {
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", cancelledAt: new Date(), endDate: new Date(), cancellationReason: "Card declined at website reservation checkout" } }).catch(() => null);
    await writeOffInvoice(invoice.id, { reason: "Card declined at website reservation checkout", skipAccessSync: true }).catch(() => null);
    const reason = err instanceof InteractiveChargeDeclined || err instanceof Error ? err.message : "The card was declined.";
    throw new WebBookingError(
      sourceId ? `That card didn't go through: ${reason}` : `The card on file${onFile?.last4 ? ` ending in ${onFile.last4}` : ""} didn't go through. Enter a new card to finish your reservation.`,
      402,
      "CARD_DECLINED",
      { usedCardOnFile: !sourceId },
    );
  }

  // A former member coming back as a guest is a visitor again, not a cancelled record.
  if (p.member.status === "CANCELLED") await prisma.member.update({ where: { id: p.member.id }, data: { status: "VISITOR" } }).catch(() => null);
  return { chargedCents: quote.totalCents };
}

export async function createWebBooking(input: WebBookingInput, payment: WebBookingPayment = {}): Promise<WebBookingResult> {
  const p = await planWebBooking(input);
  let chargedCents = 0;

  if (!p.access.eligible) {
    if (!payment.acknowledged) throw new WebBookingError("Please confirm that your card will be charged for this visit.", 400, "ACK_REQUIRED");
    // Make sure the bay and the booking limits are fine before any money moves.
    await preview(p);
    ({ chargedCents } = await buyDayPass(p, payment));
  }

  try {
    const booking = await createMemberBooking(p.member.id, p.bookingArgs);
    return {
      id: booking.id,
      locationName: booking.locationName,
      bayNumber: booking.bayNumber,
      start: booking.start.toISOString(),
      end: booking.end.toISOString(),
      firstName: booking.firstName,
      manageUrl: booking.manageUrl,
      guestCount: booking.guestCount,
      chargedCents,
      guestFeeCents: booking.guestFeeCents,
    };
  } catch (err) {
    const failure = bookingFailure(err);
    if (chargedCents > 0) {
      // Rare: the bay went in the moments between payment and booking. The pass is paid and good for the day.
      throw new WebBookingError("Your day pass is paid, but that bay was just taken. Pick another time on the same day and you won't be charged again.", 409, "PAID_NO_BAY", { cause: failure.message });
    }
    throw failure;
  }
}
