/**
 * Membership pricing helpers shared by the signup form (preview), the signup
 * API (authoritative), recurring billing and the admin membership editors.
 *
 * Guest add-ons
 *  - `dayPassGuestPricing` is a per-guest tier list, used by day passes and by
 *    memberships (the column predates member tiers, hence the name), e.g.
 *    [2500, 1500, 1000] → 1 guest $25, 2 guests $40, 3 guests $50 per period.
 *  - Recurring plans with no tier list charge `guestAddonCents` for every guest,
 *    up to `maxGuests`. With tiers, `guestAddonCents` holds the first guest's price.
 *  - A membership with guests is shown as "<plan> + Guest" / "+ 2 Guests".
 *
 * A subscription stores `guestCount` and `guestCents` (total guest cents per
 * period); `priceCents` already includes `guestCents`.
 */

/**
 * A membership that renews: a recurring cadence on a plan sold as a membership.
 * Everything else — day passes (The Gilmore), punch cards, prepaid blocks,
 * deposits — is paid for once, lasts for the plan's length and then lapses.
 */
export function isRecurringMembership(billingCadence: string | null | undefined, productType: string | null | undefined): boolean {
  return String(billingCadence ?? "MONTHLY").toUpperCase() !== "ONE_OFF" && (productType ?? "RECURRING") === "RECURRING";
}

/**
 * A day pass bought ahead of time (website checkout for a reservation later in
 * the week) starts on the day of the reservation. Until then it neither opens
 * the door nor covers a booking.
 */
export function passNotStartedYet(sub: { startDate: Date | null; plan: { productType: string } }, at: Date = new Date()): boolean {
  return sub.plan.productType === "DAY_PASS" && !!sub.startDate && sub.startDate.getTime() > at.getTime();
}

/** When a one-time purchase runs out: the plan's length from the day it starts (30 days if the plan does not say). */
export function oneTimeEndDate(start: Date, durationDays: number | null | undefined): Date {
  return new Date(start.getTime() + Math.max(1, durationDays ?? 30) * 86_400_000);
}

export type GuestPlanFields = {
  productType: string;
  guestAddonCents: number | null;
  maxGuests: number;
  dayPassGuestPricing: unknown;
};

export function dayPassGuestTiers(plan: Pick<GuestPlanFields, "dayPassGuestPricing">): number[] {
  const raw = plan.dayPassGuestPricing;
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => Math.max(0, Math.round(Number(v)))).filter((v) => Number.isFinite(v));
}

/** How many guests this plan lets a member add at signup (0 = no guest option). */
export function maxGuestsFor(plan: GuestPlanFields): number {
  const tiers = dayPassGuestTiers(plan);
  if (plan.productType === "DAY_PASS" || tiers.length) return Math.min(plan.maxGuests || tiers.length, tiers.length);
  if (plan.guestAddonCents == null || plan.guestAddonCents < 0) return 0;
  return Math.max(0, plan.maxGuests);
}

/** Price of each guest in order (guest #1, #2, …), as many as the plan allows. */
export function guestTierCents(plan: GuestPlanFields): number[] {
  const max = maxGuestsFor(plan);
  const tiers = dayPassGuestTiers(plan);
  if (plan.productType === "DAY_PASS" || tiers.length) return tiers.slice(0, max);
  return Array.from({ length: max }, () => plan.guestAddonCents ?? 0);
}

/** "$25" for one guest, "$40" for two…: the total add-on for each guest count, e.g. for a price list. */
export function guestTotalsCents(plan: GuestPlanFields): number[] {
  let sum = 0;
  return guestTierCents(plan).map((c) => (sum += c));
}

export function planOffersGuests(plan: GuestPlanFields): boolean {
  return maxGuestsFor(plan) > 0;
}

/** Total guest cents (per period for recurring, one-off for day passes) for `count` guests. */
export function guestCentsFor(plan: GuestPlanFields, count: number): number {
  const n = Math.max(0, Math.min(Math.floor(count), maxGuestsFor(plan)));
  if (n === 0) return 0;
  return guestTierCents(plan).slice(0, n).reduce((s, c) => s + c, 0);
}

/** Incremental price of guest number `n` (1-based). */
export function guestIncrementCents(plan: GuestPlanFields, n: number): number {
  return guestTierCents(plan)[n - 1] ?? 0;
}

/**
 * "The Tin Cup" + 1 → "The Tin Cup + Guest"; + 2 → "The Tin Cup + 2 Guests".
 * Day passes keep their plain name (guests are a one-time add-on, not part of the membership).
 */
export function membershipDisplayName(planName: string, guestCount: number, productType?: string | null): string {
  if (productType === "DAY_PASS") return planName;
  if (!guestCount || guestCount < 1) return planName;
  return guestCount === 1 ? `${planName} + Guest` : `${planName} + ${guestCount} Guests`;
}

/** Short tag for a promo / discount attached to a subscription, e.g. "25% off", "$10 off", or the code. */
export function promoTagLabel(d: { type: string; value: number; code?: string | null; name?: string | null }): string {
  if (d.type === "PERCENT" && d.value > 0) return `${d.value}% off`;
  if (d.type !== "PERCENT" && d.value > 0) return `$${(d.value / 100).toFixed(d.value % 100 === 0 ? 0 : 2)} off`;
  return d.code || d.name || "Promo";
}

export function guestLineLabel(guestCount: number, productType: string): string {
  const who = guestCount === 1 ? "1 guest" : `${guestCount} guests`;
  return productType === "DAY_PASS" ? `${who} (today)` : `${who} on every visit`;
}

/** Add N billing periods to a date (MONTHLY/YEARLY/WEEKLY). */
export function addPeriods(date: Date, cadence: string | null | undefined, periods: number): Date {
  const d = new Date(date);
  const c = (cadence ?? "MONTHLY").toUpperCase();
  if (c === "YEARLY" || c === "ANNUAL") d.setFullYear(d.getFullYear() + periods);
  else if (c === "WEEKLY") d.setDate(d.getDate() + 7 * periods);
  else d.setMonth(d.getMonth() + periods);
  return d;
}

export type CommitmentFields = { commitmentEndsAt: Date | string | null; earlyCancelFeeCents: number | null };

/** The early-cancellation fee that applies if this subscription is cancelled at `now`. */
export function earlyCancelFeeDue(sub: CommitmentFields, now = new Date()): number {
  if (!sub.commitmentEndsAt || !sub.earlyCancelFeeCents || sub.earlyCancelFeeCents <= 0) return 0;
  const ends = new Date(sub.commitmentEndsAt);
  return ends.getTime() > now.getTime() ? sub.earlyCancelFeeCents : 0;
}

/* ────────────────────────────── Family add-on ──────────────────────────────
 * Recurring memberships let the account holder add family members at a
 * percentage off the plan's base price. Each family member is a full member
 * (own profile, photo, waiver, phone login) with their own subscription, but
 * that subscription is billed to the account holder on the same invoice.
 * Config comes from the plan: `familyBundle` (on/off) and, if present, the
 * GymDesk-imported `familyDiscountConfig.additionalMembers`.
 */
export type FamilyPlanFields = {
  productType: string;
  billingType?: string | null;
  familyBundle?: boolean | null;
  familyDiscountConfig?: unknown;
};

export type FamilyAddon = { percentOff: number; maxAdditional: number };

export const FAMILY_DEFAULT_PERCENT_OFF = 50;
export const FAMILY_DEFAULT_MAX = 3;

export function familyAddonFor(plan: FamilyPlanFields): FamilyAddon | null {
  if (plan.productType === "DAY_PASS") return null;
  if (plan.billingType && plan.billingType !== "RECURRING") return null;
  const cfg = (plan.familyDiscountConfig as { additionalMembers?: { type?: string; value?: number; appliesToMemberNumbers?: number[] } } | null)?.additionalMembers;
  if (!plan.familyBundle && !cfg) return null;
  let percentOff = FAMILY_DEFAULT_PERCENT_OFF;
  if (cfg && (cfg.type ?? "PERCENT").toUpperCase() === "PERCENT" && Number.isFinite(Number(cfg.value)) && Number(cfg.value) > 0 && Number(cfg.value) <= 100) {
    percentOff = Math.round(Number(cfg.value));
  }
  const maxAdditional = Array.isArray(cfg?.appliesToMemberNumbers) && cfg!.appliesToMemberNumbers!.length
    ? Math.max(1, Math.min(FAMILY_DEFAULT_MAX, cfg!.appliesToMemberNumbers!.length))
    : FAMILY_DEFAULT_MAX;
  return { percentOff, maxAdditional };
}

/** Per-period price of one family member on `plan` (base price only — guests stay on the account holder). */
export function familyMemberCents(basePriceCents: number, percentOff: number): number {
  return Math.max(0, Math.round(basePriceCents * (100 - percentOff) / 100));
}

export function familyLineLabel(name: string, planName: string, percentOff: number): string {
  return `Family member — ${name} (${percentOff}% off ${planName})`;
}

/** Promo fields exposed to the public signup form. */
export type SignupPromo = {
  id: string;
  code: string;
  title: string;
  description: string | null;
  type: string;
  value: number;
  scope: string;
  recurringMonths: number | null;
  requiresIdUpload: boolean;
  idUploadLabel: string | null;
  commitmentMonths: number | null;
  commitmentAcknowledgement: string | null;
  planIds: string[]; // empty = all plans
};
