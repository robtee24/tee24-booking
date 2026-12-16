/**
 * Adding a membership to a member from the admin (member → Memberships → Add membership).
 *
 * Unlike the public signup form, this used to start the membership without
 * billing anything: the first period was free and the first invoice came a
 * period later. Now the first period is billed like any other, with the team
 * member choosing how (see lib/add-membership.ts): charge the card on file
 * today, leave the invoice open, or bill nothing for the first period.
 *
 * Discounts can be added the same way as on a switch (lib/switch-discounts.ts):
 * signup discounts come off the first invoice only, ongoing ones off every
 * invoice from the first.
 */
import type { Discount, MembershipPlan, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { emitMemberEvent } from "@/lib/events";
import { isSquareConfigured } from "@/lib/square";
import { applyAccessState, computeDesiredAccessState } from "@/lib/access-sync";
import { isGuestPlan } from "@/lib/member-standing";
import { priceFirstInvoice, type FirstInvoiceMath, type FirstPayment } from "@/lib/add-membership";
import { guestCentsFor, guestLineLabel, isRecurringMembership, maxGuestsFor, membershipDisplayName, oneTimeEndDate, promoTagLabel } from "@/lib/membership-pricing";
import type { SwitchDiscountInput, SwitchDiscountTerms } from "@/lib/switch-discounts";
import { chargeInvoiceWithDefaultCard, createInvoice, onInvoicePaid, retryCardForMember } from "@/services/billing.service";
import { findRecurringDiscountsForMember } from "@/services/discount.service";
import { updateMember } from "@/services/member.service";
import { settleAfterGuestPassStarted } from "@/services/member-standing.service";
import { subscribeMember } from "@/services/membership.service";
import { enrolOngoingDiscount, resolveSwitchDiscounts, type ResolvedSwitchDiscount } from "@/services/portal-membership.service";
import { advanceByCadence, cadenceLabel, periodLabel, startOfUtcDay } from "@/services/recurring-billing.service";

/** A problem the team member can fix (wrong choice, missing card). The message is shown as written. */
export class AddMembershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AddMembershipError";
  }
}

export type AddMembershipInput = {
  memberId: string;
  planId: string;
  startDate?: Date;
  guestCount?: number;
  /** A price per period typed in by the team member, in place of plan + guests. */
  priceOverrideCents?: number | null;
  comp?: boolean;
  /** Start the membership (and door access) now rather than when the first invoice is paid. */
  activate?: boolean;
  discounts?: SwitchDiscountInput[];
  firstPayment?: FirstPayment;
};

export type AddMembershipPreview = {
  displayName: string;
  /** A membership that renews, as opposed to a one-time purchase such as a day pass. */
  recurring: boolean;
  /** "month", "year", "week". */
  cadence: string;
  comp: boolean;
  /** Per period, before discounts. */
  priceCents: number;
  /** The days the first invoice covers; null for a one-time purchase. */
  periodLabel: string | null;
  startsInFuture: boolean;
  /** Ongoing discounts the member already holds that apply to this plan. */
  held: Array<{ label: string; name: string; perPeriodCents: number }>;
  /** Ongoing discounts being added. */
  ongoing: Array<{ label: string; name: string; custom: boolean; perPeriodCents: number }>;
  /** Signup discounts being added: off the first invoice only. */
  signup: Array<{ label: string; name: string; custom: boolean; savedCents: number }>;
  first: FirstInvoiceMath["first"];
  /** Each invoice after the first; null for a one-time purchase. */
  renewal: { totalCents: number; dateLabel: string } | null;
  /** The card a charge would go to. */
  card: { brand: string | null; last4: string | null } | null;
  /** Whether "charge the card on file today" can be chosen, and if not, why. */
  canChargeNow: boolean;
  chargeBlockedReason: string | null;
};

export type AddMembershipResult = {
  subscriptionId: string;
  status: string;
  displayName: string;
  firstPayment: FirstPayment;
  invoice: { id: string; number: number; totalCents: number } | null;
  /** The first invoice was paid (charged to the card, or there was nothing to pay). */
  paid: boolean;
  chargedCents: number;
  /** Why the card was not charged, when "charge" was chosen and it failed. The invoice stays open. */
  chargeError: string | null;
};

type Quote = {
  member: { id: string; firstName: string; lastName: string; status: string; organizationId: string | null; locationId: string };
  location: { id: string; taxRateBps: number; cardSurchargeBps: number };
  plan: MembershipPlan;
  recurring: boolean;
  comp: boolean;
  guestCount: number;
  guestCents: number;
  /** A price was typed in, in place of plan + guests. */
  overridden: boolean;
  priceCents: number;
  startDay: Date;
  held: Discount[];
  extras: ResolvedSwitchDiscount[];
  math: FirstInvoiceMath;
  card: { id: string; brand: string | null; last4: string | null } | null;
  squareReady: boolean;
  preview: AddMembershipPreview;
};

/** "Jan 16, 2027". Billing days are kept as UTC days. */
const dayLabel = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const termsOf = (d: Pick<Discount, "type" | "value">): SwitchDiscountTerms => ({ type: d.type === "PERCENT" ? "PERCENT" : "FIXED", value: d.value });

async function quote(input: AddMembershipInput, now: Date): Promise<Quote> {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: input.memberId }, select: { id: true, firstName: true, lastName: true, status: true, organizationId: true, locationId: true } });
  if (!member) throw new AddMembershipError("Member not found");
  const [location, plan] = await Promise.all([
    prisma.location.findUnique({ where: { id: member.locationId }, select: { id: true, taxRateBps: true, cardSurchargeBps: true } }),
    prisma.membershipPlan.findUnique({ where: { id: input.planId } }),
  ]);
  if (!location) throw new AddMembershipError("Location not found");
  if (!plan) throw new AddMembershipError("Plan not found");

  const comp = Boolean(input.comp);
  const recurring = isRecurringMembership(plan.billingCadence, plan.productType);
  const guestCount = input.guestCount ?? 0;
  if (!Number.isInteger(guestCount) || guestCount < 0 || guestCount > maxGuestsFor(plan)) throw new AddMembershipError(`${plan.name} allows up to ${maxGuestsFor(plan)} guests`);
  const guestCents = guestCentsFor(plan, guestCount);
  const override = input.priceOverrideCents;
  if (override != null && (!Number.isFinite(override) || override < 0)) throw new AddMembershipError("The price override must be zero or more");
  const priceCents = override != null ? Math.round(override) : comp ? 0 : plan.priceCents + guestCents;
  const startDay = startOfUtcDay(input.startDate ?? now);

  const adjustments = input.discounts ?? [];
  if (comp && adjustments.length) throw new AddMembershipError("A complimentary membership has nothing to discount. Remove the discounts, or untick Complimentary.");
  if (!recurring && adjustments.some((a) => a.timing === "ongoing")) throw new AddMembershipError(`${plan.name} is a one-time purchase, so there are no renewals for an ongoing discount. Add it as a signup discount instead.`);

  // Ongoing discounts the member already holds (from an earlier membership) apply to this one too.
  const held = recurring && !comp ? await findRecurringDiscountsForMember(member.id, plan.id) : [];
  let extras: ResolvedSwitchDiscount[];
  try {
    extras = await resolveSwitchDiscounts(adjustments, { memberId: member.id, target: plan, held, legacyPromo: null, now });
  } catch (e) {
    throw new AddMembershipError(e instanceof Error ? e.message : "One of the discounts can't be used");
  }
  const ongoingExtras = extras.filter((x) => x.timing === "ongoing");
  const signupExtras = extras.filter((x) => x.timing === "signup");

  const [card, squareReady] = await Promise.all([retryCardForMember(member.id), isSquareConfigured(location.id)]);
  const chargeable = squareReady ? card : null;
  const math = priceFirstInvoice({
    priceCents,
    ongoing: [...held.map(termsOf), ...ongoingExtras.map((x) => x.terms)],
    signup: signupExtras.map((x) => x.terms),
    taxRateBps: location.taxRateBps,
    surchargeBps: location.cardSurchargeBps,
    // As on renewals: the card fee is on the invoice when there is a card to pay it with.
    applySurcharge: Boolean(chargeable) && location.cardSurchargeBps > 0,
  });

  const startsInFuture = startDay.getTime() > now.getTime();
  const chargeBlockedReason = comp
    ? "A complimentary membership is not billed."
    : !squareReady
      ? "Square isn't connected for this location."
      : !card
        ? "There is no card on file."
        : startsInFuture
          ? "The start date is in the future."
          : null;

  const preview: AddMembershipPreview = {
    displayName: membershipDisplayName(plan.name, guestCount, plan.productType),
    recurring,
    cadence: cadenceLabel(plan.billingCadence),
    comp,
    priceCents,
    periodLabel: recurring ? periodLabel(startDay, plan.billingCadence) : null,
    startsInFuture,
    held: held.map((d, i) => ({ label: promoTagLabel(d), name: d.name, perPeriodCents: math.ongoingSplit[i] ?? 0 })),
    ongoing: ongoingExtras.map((x, i) => ({ label: x.label, name: x.name, custom: x.custom, perPeriodCents: math.ongoingSplit[held.length + i] ?? 0 })),
    signup: signupExtras.map((x, i) => ({ label: x.label, name: x.name, custom: x.custom, savedCents: math.signupSplit[i] ?? 0 })),
    first: math.first,
    renewal: recurring && !comp ? { totalCents: math.renewal.totalCents, dateLabel: dayLabel(advanceByCadence(startDay, plan.billingCadence)) } : null,
    card: chargeable ? { brand: chargeable.brand, last4: chargeable.last4 } : null,
    canChargeNow: chargeBlockedReason === null,
    chargeBlockedReason,
  };
  return { member, location, plan, recurring, comp, guestCount, guestCents, overridden: override != null, priceCents, startDay, held, extras, math, card: chargeable, squareReady, preview };
}

/** What adding this membership would bill, for the confirmation shown before it is added. */
export async function previewAddMembership(input: AddMembershipInput, now = new Date()): Promise<AddMembershipPreview> {
  return (await quote(input, now)).preview;
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Add the membership and bill its first period as chosen. Throws AddMembershipError for anything the team member can fix. */
export async function addMembership(input: AddMembershipInput, actorId?: string): Promise<AddMembershipResult> {
  const prisma = getPrisma();
  const now = new Date();
  const q = await quote(input, now);
  const { member, plan, recurring, comp, startDay, math } = q;
  const firstPayment: FirstPayment = comp ? "none" : input.firstPayment ?? "none";
  const activate = input.activate !== false;
  const signupExtras = q.extras.filter((x) => x.timing === "signup");
  const ongoingExtras = q.extras.filter((x) => x.timing === "ongoing");

  if (firstPayment === "charge" && !q.preview.canChargeNow) throw new AddMembershipError(`The card can't be charged today: ${q.preview.chargeBlockedReason} Choose another way to handle the first payment.`);
  if (firstPayment === "none" && signupExtras.length) throw new AddMembershipError("Nothing is billed for the first period, so a signup discount has nothing to come off. Remove it, or make it an ongoing discount.");

  let sub = await subscribeMember({ memberId: member.id, planId: plan.id, locationId: member.locationId, startDate: startDay, comp }, actorId);
  const displayName = q.preview.displayName;
  const patch: Prisma.MembershipSubscriptionUpdateInput = {};
  if (q.guestCount > 0) {
    patch.guestCount = q.guestCount;
    patch.guestCents = q.guestCents;
  }
  // A complimentary membership keeps the plan's price on record unless one was typed in (or guests were added), as before.
  const storedPriceCents = comp ? (input.priceOverrideCents != null ? q.priceCents : q.guestCount > 0 ? 0 : sub.priceCents) : q.priceCents;
  if (sub.priceCents !== storedPriceCents) patch.priceCents = storedPriceCents;
  if (Object.keys(patch).length) sub = await prisma.membershipSubscription.update({ where: { id: sub.id }, data: patch, include: { plan: true } });

  // Ongoing discounts first, so each one has an entry on the Discounts list to record against the invoice.
  const memberName = `${member.firstName} ${member.lastName}`.trim();
  const ongoingIds: string[] = q.held.map((d) => d.id);
  for (const x of ongoingExtras) {
    ongoingIds.push(await enrolOngoingDiscount(x, { memberId: member.id, memberName, organizationId: member.organizationId, planId: plan.id, actorId: actorId ?? null }));
  }

  /** Start the membership without waiting for a payment. */
  const activateNow = async (opts: { paid: boolean }) => {
    const data: Prisma.MembershipSubscriptionUpdateInput = { status: "ACTIVE" };
    if (!recurring) {
      // One-time purchase (e.g. a Gilmore day pass): good for the plan's length, never billed again.
      const end = oneTimeEndDate(startDay, plan.durationDays);
      data.paidThroughDate = end;
      data.endDate = end;
      data.nextInvoiceDate = null;
      data.autoRenew = false;
    } else if (plan.durationDays) {
      const end = new Date(startDay.getTime() + plan.durationDays * 86_400_000);
      data.paidThroughDate = end;
      data.endDate = end;
    } else {
      const next = advanceByCadence(startDay, plan.billingCadence);
      // "Paid through" is only filled in once the period has been paid for (or nothing is owed for it).
      if (opts.paid) data.paidThroughDate = next;
      data.nextInvoiceDate = next;
    }
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data });
  };

  let invoice: AddMembershipResult["invoice"] = null;
  let paid = false;
  let chargedCents = 0;
  let chargeError: string | null = null;
  let activatedByPayment = false;

  if (comp) {
    // COMP from the start (subscribeMember): nothing to bill.
  } else if (firstPayment === "none") {
    if (activate) await activateNow({ paid: true });
  } else {
    const notes = [
      "Membership added by a team member.",
      signupExtras.length ? `Signup discount${signupExtras.length === 1 ? "" : "s"}: ${signupExtras.map((x, i) => `${x.name} (${x.label}, −${money(math.signupSplit[i] ?? 0)})`).join(", ")}.` : "",
    ].filter(Boolean).join(" ");
    const created = await createInvoice(
      {
        organizationId: member.organizationId,
        locationId: member.locationId,
        memberId: member.id,
        subscriptionId: sub.id,
        description: recurring ? `${displayName} — ${periodLabel(startDay, plan.billingCadence)}` : displayName,
        dueDate: startDay,
        scheduledFor: startDay,
        discountCents: math.first.discountCents,
        taxCents: math.first.taxCents,
        surchargeCents: math.first.surchargeCents,
        lines:
          !q.overridden && q.guestCount > 0 && q.guestCents > 0
            ? [
                { description: plan.name, unitCents: q.priceCents - q.guestCents },
                { description: `Guest add-on — ${guestLineLabel(q.guestCount, plan.productType)}`, unitCents: q.guestCents },
              ]
            : [{ description: displayName, unitCents: q.priceCents }],
        adminNotes: notes,
      },
      actorId,
    );
    invoice = { id: created.id, number: created.number, totalCents: created.totalCents };

    // What each discount took off this invoice, recorded against it the way renewals do.
    for (const [i, discountId] of ongoingIds.entries()) {
      const amountCents = math.ongoingSplit[i] ?? 0;
      if (amountCents > 0) await prisma.discountApplication.create({ data: { discountId, memberId: member.id, invoiceId: created.id, amountCents } });
    }
    for (const [i, x] of signupExtras.entries()) {
      const amountCents = math.signupSplit[i] ?? 0;
      if (!x.discount || amountCents <= 0) continue;
      await prisma.discountApplication.create({ data: { discountId: x.discount.id, memberId: member.id, invoiceId: created.id, amountCents } });
      await prisma.discount.update({ where: { id: x.discount.id }, data: { totalRedemptions: { increment: 1 } } });
    }

    // Paying the invoice while the membership is still pending is what starts it (onInvoicePaid).
    if (created.totalCents <= 0) {
      await onInvoicePaid(created.id, { paidCents: 0, method: "COMP", receipt: false, actorId: actorId ?? null });
      paid = true;
      activatedByPayment = true;
    } else if (firstPayment === "charge") {
      try {
        await chargeInvoiceWithDefaultCard(created.id, actorId);
        paid = true;
        chargedCents = created.totalCents;
        activatedByPayment = true;
      } catch (e) {
        // The invoice carries the reason in plain words ("GENERIC_DECLINE — …"); fall back to the error itself.
        const failed = await prisma.invoice.findUnique({ where: { id: created.id }, select: { lastFailureReason: true } });
        chargeError = failed?.lastFailureReason || (e instanceof Error ? e.message : "The card was declined");
      }
    }
    if (!paid && activate) await activateNow({ paid: false });
    // A fixed-length membership ends when its term does, however its first payment was made.
    if (paid && recurring && plan.durationDays) {
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { endDate: new Date(startDay.getTime() + plan.durationDays * 86_400_000) } });
    }
  }

  if (q.extras.length) {
    void audit({
      organizationId: member.organizationId,
      actorId,
      actorRole: "ADMIN",
      action: "billing.discount-apply",
      entityType: "MembershipSubscription",
      entityId: sub.id,
      metadata: { via: "admin-add", memberId: member.id, planId: plan.id, invoiceId: invoice?.id ?? null, ongoing: q.preview.ongoing, signup: q.preview.signup },
    });
  }

  const fresh = await prisma.membershipSubscription.findUniqueOrThrow({ where: { id: sub.id }, include: { plan: true } });
  const live = fresh.status === "ACTIVE" || fresh.status === "COMP";
  const current = await prisma.member.findUnique({ where: { id: member.id }, select: { status: true } });
  if (live && isGuestPlan(fresh.plan)) {
    // A guest pass (The Gilmore) makes a guest, not a member, unless they also hold a membership.
    await prisma.member.update({ where: { id: member.id }, data: { membershipType: displayName, membershipStartDate: startDay } });
    await settleAfterGuestPassStarted(member.id, actorId);
  } else if (live && current?.status !== "ACTIVE") {
    await updateMember(member.id, { status: "ACTIVE", membershipType: displayName }, actorId);
  } else if (!live && current?.status === "CANCELLED" && !isGuestPlan(fresh.plan)) {
    // Waiting on the first payment: paying it turns a pending member into an active one, never a cancelled one.
    await updateMember(member.id, { status: "PENDING", membershipType: displayName }, actorId);
  } else {
    await prisma.member.update({ where: { id: member.id }, data: { membershipType: displayName, membershipStartDate: startDay } });
  }

  const desired = await computeDesiredAccessState(member.id);
  void applyAccessState(member.id, desired);

  // A payment that started the membership has already announced it (onInvoicePaid).
  if (live && !activatedByPayment) {
    void emitMemberEvent("membership.activated", {
      memberId: member.id,
      locationId: member.locationId,
      organizationId: member.organizationId,
      actorAdminId: actorId ?? null,
      refs: { subscriptionId: sub.id, invoiceId: invoice?.id },
      vars: { planName: displayName, priceCents: fresh.priceCents, comp: comp ? "yes" : "no" },
    });
  }

  return { subscriptionId: sub.id, status: fresh.status, displayName, firstPayment, invoice, paid, chargedCents, chargeError };
}
