/**
 * Recurring billing — turns ACTIVE subscriptions into invoices on their
 * `nextInvoiceDate` and attempts to collect with the member's default card.
 *
 * Runs from the `generate-invoices` cron (daily at 6:00 AM Eastern) and can be invoked
 * for a single subscription (e.g. right after creating an ad-hoc recurring charge).
 *
 * Idempotency: at most one invoice per (subscription, scheduledFor) — we
 * check for an existing invoice on the same billing date before creating.
 *
 * Ad-hoc recurring charges ("Recurring → New recurring charge") are modelled
 * as a MembershipSubscription on a hidden plan: a MembershipPlan row with
 * `archived = true`, `productType = "RECURRING"`, `allowedLocations = <locationId>`
 * and `description = "Ad-hoc recurring charge"`. Archived plans don't appear in
 * the plan catalog / signup forms, but subscriptions on them bill exactly like
 * a membership — no new schema needed.
 */
import { getPrisma } from "@/lib/db";
import { familyLineLabel, guestLineLabel, isRecurringMembership, membershipDisplayName } from "@/lib/membership-pricing";
import { audit } from "@/lib/audit";
import { isSquareConfigured } from "@/lib/square";
import {
  chargeInvoiceWithDefaultCard,
  computeInvoiceMath,
  createInvoice,
  invoiceRemainingCents,
  parseUnpaidRenewalAction,
} from "./billing.service";
import { computeDiscountCents, findRecurringDiscountsForMember, stackedDiscountCents } from "./discount.service";
import { applyPendingChangeIfDue } from "./portal-membership.service";
import type { Prisma } from "@prisma/client";
import { keepAlive } from "@/lib/background";
import { isGuestPlan } from "@/lib/member-standing";
import { settleAfterSubscriptionEnded } from "./member-standing.service";
import { ChargeInProgressError } from "./charge-attempt.service";
import { giftCreditBalance, giftCreditLine, giveBackGiftCredit, recordGiftCreditUse, takeGiftCredit } from "./gift-credit.service";

export const AD_HOC_PLAN_DESCRIPTION = "Ad-hoc recurring charge";

export type Cadence = "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY" | "ANNUAL" | "ONE_OFF";

export function normalizeCadence(c: string | null | undefined): Cadence {
  const u = (c ?? "MONTHLY").toUpperCase();
  if (u === "ANNUAL" || u === "ANNUALLY" || u === "YEARLY") return "YEARLY";
  if (u === "WEEKLY" || u === "QUARTERLY" || u === "ONE_OFF" || u === "MONTHLY") return u as Cadence;
  return "MONTHLY";
}

export function isRecurringCadence(c: string | null | undefined): boolean {
  return normalizeCadence(c) !== "ONE_OFF";
}

/** Memberships that renew, as a query filter (the same rule as `isRecurringMembership` in lib/membership-pricing). */
export const RECURRING_MEMBERSHIP_WHERE = {
  billingCadence: { not: "ONE_OFF" },
  plan: { productType: "RECURRING" },
} satisfies Prisma.MembershipSubscriptionWhereInput;

/** Add one billing period to a date (UTC-safe, clamps month overflow like 31 Jan → 28/29 Feb). */
export function advanceByCadence(date: Date, cadence: string | null | undefined): Date {
  const c = normalizeCadence(cadence);
  const d = new Date(date);
  if (c === "WEEKLY") {
    d.setUTCDate(d.getUTCDate() + 7);
    return d;
  }
  if (c === "ONE_OFF") {
    d.setUTCDate(d.getUTCDate() + 30);
    return d;
  }
  const months = c === "MONTHLY" ? 1 : c === "QUARTERLY" ? 3 : 12;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export function cadenceLabel(c: string | null | undefined): string {
  switch (normalizeCadence(c)) {
    case "WEEKLY": return "week";
    case "QUARTERLY": return "quarter";
    case "YEARLY": return "year";
    case "ONE_OFF": return "one-off";
    default: return "month";
  }
}

export function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function sameUtcDay(a: Date, b: Date): boolean {
  return startOfUtcDay(a).getTime() === startOfUtcDay(b).getTime();
}

/** "Dec 16, 2026 – Jan 15, 2027": the days one billing period covers. */
export function periodLabel(start: Date, cadence: string): string {
  const end = advanceByCadence(start, cadence);
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `${fmt(start)} – ${fmt(new Date(end.getTime() - 86_400_000))}`;
}

type SubForBilling = Prisma.MembershipSubscriptionGetPayload<{
  include: { plan: true; member: { select: { id: true; organizationId: true; status: true } }; location: true };
}>;

/**
 * Work out when the next invoice should be issued for a subscription that has
 * no `nextInvoiceDate` yet (legacy / imported rows). Never bills retroactively:
 * if the computed date is in the past we roll forward to the first date ≥ today.
 */
export function computeBackfilledNextInvoiceDate(sub: Pick<SubForBilling, "startDate" | "paidThroughDate" | "billingCadence">, now = new Date()): Date {
  const today = startOfUtcDay(now);
  let next = sub.paidThroughDate ? startOfUtcDay(sub.paidThroughDate) : advanceByCadence(startOfUtcDay(sub.startDate), sub.billingCadence);
  let guard = 0;
  while (next < today && guard++ < 600) next = advanceByCadence(next, sub.billingCadence);
  return next;
}

export type GenerateResult = {
  scanned: number;
  backfilled: number;
  created: string[];
  charged: string[];
  failed: Array<{ invoiceId: string; reason: string }>;
  skipped: Array<{ subscriptionId: string; reason: string }>;
  /** Memberships ended at renewal because the previous invoice was never paid. */
  cancelledForNonPayment: Array<{ subscriptionId: string; invoiceId: string }>;
};

/**
 * Renewal-time check for an unpaid previous period. With the location's
 * `unpaidRenewalAction = CANCEL` (default) we make one last attempt on the card
 * on file and, if that fails too, void the invoice and end the membership —
 * so a member never accumulates stacked unpaid invoices. Returns the invoice we
 * acted on, or null when there was nothing outstanding / the policy is KEEP_OPEN.
 */
export async function handleUnpaidAtRenewal(
  sub: Pick<SubForBilling, "id" | "memberId" | "locationId" | "location">,
  billingDate: Date,
  opts: { actorId?: string } = {},
): Promise<{ invoiceId: string; outcome: "recovered" | "cancelled" } | null> {
  const prisma = getPrisma();
  if (parseUnpaidRenewalAction(sub.location.unpaidRenewalAction) !== "CANCEL") return null;
  const outstanding = await prisma.invoice.findFirst({
    where: { subscriptionId: sub.id, status: { in: ["SCHEDULED", "PAST_DUE", "FAILED"] }, totalCents: { gt: 0 }, dueDate: { lt: startOfUtcDay(billingDate) } },
    orderBy: { dueDate: "asc" },
    select: { id: true, number: true, attemptCount: true, dueDate: true, lastFailureReason: true, totalCents: true, refundedCents: true },
  });
  if (!outstanding) return null;

  // Last chance: the member may have fixed their card after the retry schedule ran out.
  const hasCard = (await isSquareConfigured(sub.locationId)) && Boolean(await prisma.paymentMethod.findFirst({ where: { memberId: sub.memberId, status: { not: "EXPIRED" }, squareCardId: { not: null } }, select: { id: true } }));
  if (hasCard) {
    try {
      await chargeInvoiceWithDefaultCard(outstanding.id, opts.actorId);
      return { invoiceId: outstanding.id, outcome: "recovered" };
    } catch (e) {
      // Someone else is paying this invoice right now (or just did): that is not a failed payment,
      // and must never end the membership. Leave it; the next run looks again.
      if (e instanceof ChargeInProgressError) throw e;
      const now = await prisma.invoice.findUnique({ where: { id: outstanding.id }, select: { status: true } });
      if (now && ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(now.status)) return { invoiceId: outstanding.id, outcome: "recovered" };
      /* otherwise fall through to cancellation */
    }
  }

  const fresh = await prisma.invoice.findUnique({ where: { id: outstanding.id }, select: { attemptCount: true, lastFailureReason: true } });
  const attempts = fresh?.attemptCount ?? outstanding.attemptCount;
  const reason = fresh?.lastFailureReason ?? outstanding.lastFailureReason ?? "no card on file";
  const { cancelNowAndRefund } = await import("./membership.service");
  await cancelNowAndRefund(
    {
      subscriptionId: sub.id,
      reason: "Non-payment",
      notes: `Invoice #${outstanding.number} (due ${outstanding.dueDate.toISOString().slice(0, 10)}) was still unpaid at renewal after ${attempts} attempt${attempts === 1 ? "" : "s"} — ${reason}. Invoice voided automatically.`,
      refundLastPayment: false,
      nonPayment: { unpaidCents: invoiceRemainingCents(outstanding) },
    },
    opts.actorId,
  );
  return { invoiceId: outstanding.id, outcome: "cancelled" };
}

/**
 * One-off plans (day passes, punch cards, prepaid blocks) never renew, so once
 * their paid-through date passes the subscription lapses and door access is
 * recomputed. Runs with the invoice generator.
 */
export async function expireLapsedOneOffSubscriptions(now = new Date()): Promise<{ expired: string[] }> {
  const prisma = getPrisma();
  const subs = await prisma.membershipSubscription.findMany({
    where: {
      status: "ACTIVE",
      OR: [{ autoRenew: false }, { billingCadence: "ONE_OFF" }, { plan: { productType: { in: ["DAY_PASS", "ONE_OFF", "PUNCH_CARD"] } } }],
      paidThroughDate: { lt: now },
    },
    select: { id: true, memberId: true, paidThroughDate: true, billingCadence: true, plan: { select: { productType: true, category: true } } },
    take: 500,
  });
  const expired: string[] = [];
  const { applyAccessState, computeDesiredAccessState } = await import("@/lib/access-sync");
  for (const sub of subs) {
    if (isRecurringMembership(sub.billingCadence, sub.plan.productType)) continue; // real memberships are handled by invoicing
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", cancelledAt: now, endDate: sub.paidThroughDate ?? now, autoRenew: false } });
    expired.push(sub.id);
    void audit({ action: "membership.cancel-immediate", entityType: "MembershipSubscription", entityId: sub.id, metadata: { reason: "one-off plan lapsed", paidThroughDate: sub.paidThroughDate } });
    // A lapsed guest pass leaves a guest, never an "active member" with nothing live. The same goes for a
    // membership given as a gift: when its months are up the person becomes a past member, free to rejoin.
    const gifted = !isGuestPlan(sub.plan) && (await prisma.giftCertificate.count({ where: { redeemedSubscriptionId: sub.id } }).catch(() => 0)) > 0;
    if (isGuestPlan(sub.plan) || gifted) await settleAfterSubscriptionEnded(sub.memberId, { subscriptionId: sub.id, plan: sub.plan }).catch(() => undefined);
    const desired = await computeDesiredAccessState(sub.memberId);
    void applyAccessState(sub.memberId, desired);
  }
  return { expired };
}

/**
 * Day passes bought ahead for a later reservation start on the day of the
 * reservation. This recomputes door access for the ones that have just started
 * (the pass itself is already paid and ACTIVE). Safe to run as often as you like.
 */
export async function openStartedPasses(now = new Date(), lookbackMinutes = 120): Promise<{ opened: string[] }> {
  const prisma = getPrisma();
  const subs = await prisma.membershipSubscription.findMany({
    where: {
      status: "ACTIVE",
      plan: { productType: "DAY_PASS" },
      startDate: { gt: new Date(now.getTime() - lookbackMinutes * 60_000), lte: now },
      // Passes bought on the spot start the moment they're created; only ones bought ahead need this.
      createdAt: { lt: new Date(now.getTime() - lookbackMinutes * 60_000) },
    },
    select: { id: true, memberId: true },
    take: 200,
  });
  const { applyAccessState, computeDesiredAccessState } = await import("@/lib/access-sync");
  for (const sub of subs) {
    const desired = await computeDesiredAccessState(sub.memberId);
    void applyAccessState(sub.memberId, desired);
  }
  return { opened: subs.map((s) => s.id) };
}

/** Generate + attempt to collect every invoice that is due as of `now`. */
export async function generateDueInvoices(now = new Date(), opts?: { subscriptionId?: string; actorId?: string }): Promise<GenerateResult> {
  const prisma = getPrisma();
  const result: GenerateResult = { scanned: 0, backfilled: 0, created: [], charged: [], failed: [], skipped: [], cancelledForNonPayment: [] };

  const subs = await prisma.membershipSubscription.findMany({
    where: {
      status: "ACTIVE",
      autoRenew: true,
      ...(opts?.subscriptionId ? { id: opts.subscriptionId } : {}),
      OR: [{ nextInvoiceDate: null }, { nextInvoiceDate: { lte: now } }],
    },
    include: { plan: true, member: { select: { id: true, organizationId: true, status: true } }, location: true },
    orderBy: { nextInvoiceDate: "asc" },
    take: 500,
  });

  for (const sub of subs) {
    result.scanned++;
    if (sub.familyOfSubscriptionId && sub.billedToMemberId) {
      // Family add-on: billed on the account holder's invoice (see issueInvoiceForSubscription).
      // If the holder's subscription is gone, the add-on can't be billed — end it.
      const primary = await prisma.membershipSubscription.findUnique({ where: { id: sub.familyOfSubscriptionId }, select: { status: true } });
      if (!primary || primary.status === "CANCELLED") {
        await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", cancelledAt: now, endDate: sub.paidThroughDate ?? now, autoRenew: false } });
        void audit({ action: "membership.cancel-immediate", entityType: "MembershipSubscription", entityId: sub.id, metadata: { reason: "account holder's membership ended", familyOfSubscriptionId: sub.familyOfSubscriptionId } });
        const { applyAccessState, computeDesiredAccessState } = await import("@/lib/access-sync");
        void keepAlive(computeDesiredAccessState(sub.memberId).then((d) => applyAccessState(sub.memberId, d)).catch(() => {}));
        result.skipped.push({ subscriptionId: sub.id, reason: "family add-on: account holder cancelled" });
      } else {
        result.skipped.push({ subscriptionId: sub.id, reason: "family add-on: billed with account holder" });
      }
      continue;
    }
    if (!isRecurringCadence(sub.billingCadence) || sub.plan.productType === "DAY_PASS" || sub.plan.productType === "COMP") {
      result.skipped.push({ subscriptionId: sub.id, reason: "non-recurring plan" });
      continue;
    }
    if (sub.priceCents <= 0) {
      // Free plans: keep the schedule moving but never invoice.
      const next = advanceByCadence(sub.nextInvoiceDate ?? computeBackfilledNextInvoiceDate(sub, now), sub.billingCadence);
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { nextInvoiceDate: next, paidThroughDate: next } });
      result.skipped.push({ subscriptionId: sub.id, reason: "zero price" });
      continue;
    }

    let billingDate = sub.nextInvoiceDate;
    if (!billingDate) {
      billingDate = computeBackfilledNextInvoiceDate(sub, now);
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { nextInvoiceDate: billingDate } });
      result.backfilled++;
      if (billingDate > now) {
        result.skipped.push({ subscriptionId: sub.id, reason: `backfilled nextInvoiceDate → ${billingDate.toISOString().slice(0, 10)}` });
        continue;
      }
    }

    // Already set to end on or before this renewal day (a cancellation carried over from
    // GymDesk, or one scheduled by staff without the status change): no payment is due.
    // Hand it to the cancellation job, which ends it on its date.
    if (sub.cancelScheduledFor && startOfUtcDay(sub.cancelScheduledFor) <= startOfUtcDay(billingDate)) {
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { status: "CANCEL_SCHEDULED", autoRenew: false } });
      void audit({ action: "membership.cancel-schedule", entityType: "MembershipSubscription", entityId: sub.id, metadata: { reason: "ends on or before renewal day — not billed", cancelScheduledFor: sub.cancelScheduledFor, billingDate } });
      result.skipped.push({ subscriptionId: sub.id, reason: `ends ${sub.cancelScheduledFor.toISOString().slice(0, 10)} — not billed` });
      continue;
    }

    try {
      // Previous period still unpaid? Last try on the card, otherwise void it and end the membership.
      const unpaid = await handleUnpaidAtRenewal(sub, billingDate, { actorId: opts?.actorId });
      if (unpaid?.outcome === "cancelled") {
        result.cancelledForNonPayment.push({ subscriptionId: sub.id, invoiceId: unpaid.invoiceId });
        result.skipped.push({ subscriptionId: sub.id, reason: `cancelled for non-payment (invoice ${unpaid.invoiceId} voided)` });
        continue;
      }

      // Self-service downgrade scheduled for this renewal? Apply it first so the invoice reflects the new plan.
      let billable = sub;
      if (sub.pendingChangeAt && sub.pendingChangeAt <= billingDate) {
        const applied = await applyPendingChangeIfDue(sub.id, billingDate);
        if (applied) {
          const fresh = await prisma.membershipSubscription.findUnique({ where: { id: sub.id }, include: { plan: true, member: { select: { id: true, organizationId: true, status: true } }, location: true } });
          if (fresh) billable = fresh;
        }
      }
      const r = await issueInvoiceForSubscription(billable, billingDate, { actorId: opts?.actorId, now });
      if (r.invoiceId && !r.skippedReason) result.created.push(r.invoiceId);
      if (r.charged) result.charged.push(r.invoiceId!);
      if (r.failureReason && r.invoiceId) result.failed.push({ invoiceId: r.invoiceId, reason: r.failureReason });
      if (r.skippedReason) result.skipped.push({ subscriptionId: sub.id, reason: r.skippedReason });
    } catch (e: unknown) {
      result.skipped.push({ subscriptionId: sub.id, reason: e instanceof Error ? e.message : String(e) });
      console.error("[recurring] failed for subscription", sub.id, e);
    }
  }

  return result;
}

/**
 * Issue the invoice for one billing date, advance `nextInvoiceDate`, and try
 * to collect. Safe to call twice for the same date (second call is a no-op).
 */
export async function issueInvoiceForSubscription(
  sub: SubForBilling,
  billingDate: Date,
  opts: { actorId?: string; now?: Date; attemptCharge?: boolean } = {},
): Promise<{ invoiceId: string | null; charged: boolean; failureReason: string | null; skippedReason?: string }> {
  const prisma = getPrisma();
  const now = opts.now ?? new Date();
  const dayStart = startOfUtcDay(billingDate);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);

  // Idempotency — one invoice per subscription per billing date
  const existing = await prisma.invoice.findFirst({
    where: { subscriptionId: sub.id, OR: [{ scheduledFor: { gte: dayStart, lt: dayEnd } }, { scheduledFor: null, dueDate: { gte: dayStart, lt: dayEnd } }] },
    select: { id: true, status: true },
  });
  const nextDate = advanceByCadence(dayStart, sub.billingCadence);
  if (existing) {
    if (sub.nextInvoiceDate && sameUtcDay(sub.nextInvoiceDate, dayStart)) {
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { nextInvoiceDate: nextDate } });
    }
    return { invoiceId: existing.id, charged: false, failureReason: null, skippedReason: "invoice already exists for this period" };
  }

  const squareReady = await isSquareConfigured(sub.locationId);
  const defaultCard = squareReady
    ? await prisma.paymentMethod.findFirst({ where: { memberId: sub.memberId, status: { not: "EXPIRED" }, squareCardId: { not: null } }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] })
    : null;

  // Standing discounts stack (each on the membership subtotal, capped at the subtotal).
  const discounts = await findRecurringDiscountsForMember(sub.memberId, sub.planId);
  const discountCents = stackedDiscountCents(discounts, sub.priceCents);

  // Family add-ons ride on this invoice: ACTIVE family subscriptions billed to this member.
  const familySubs = await prisma.membershipSubscription.findMany({
    where: { familyOfSubscriptionId: sub.id, billedToMemberId: sub.memberId, status: { in: ["ACTIVE", "CANCEL_SCHEDULED"] } },
    include: { plan: { select: { name: true } }, member: { select: { firstName: true, lastName: true } } },
  });
  const familyLines = familySubs
    .filter((f) => f.priceCents > 0 && !(f.status === "CANCEL_SCHEDULED" && f.paidThroughDate && f.paidThroughDate <= dayStart))
    .map((f) => ({
      description: familyLineLabel(`${f.member.firstName} ${f.member.lastName}`.trim(), f.plan.name, f.familyDiscountPercent ?? 0),
      unitCents: f.priceCents,
      familySubscriptionId: f.id,
    }));

  // A gift certificate this member put toward their membership pays first: it comes off the amount
  // before tax (the buyer paid the tax when they bought it), and only what is left goes to the card.
  const duesCents = sub.priceCents + familyLines.reduce((sum, l) => sum + l.unitCents, 0);
  const gift = await takeGiftCredit(sub.memberId, Math.max(0, duesCents - discountCents));

  const invoice = await createInvoice(
    {
      organizationId: sub.member.organizationId,
      locationId: sub.locationId,
      memberId: sub.memberId,
      subscriptionId: sub.id,
      description: `${membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType)}${familyLines.length ? ` + ${familyLines.length} family` : ""} — ${periodLabel(dayStart, sub.billingCadence)}`,
      dueDate: dayStart,
      scheduledFor: dayStart,
      discountCents: discountCents + gift.cents,
      taxRateBps: sub.location.taxRateBps,
      surchargeBps: sub.location.cardSurchargeBps,
      // Memberships carried over from GymDesk keep the price they were paying there (no card surcharge).
      applySurcharge: Boolean(defaultCard) && sub.location.cardSurchargeBps > 0 && !sub.cardSurchargeExempt,
      lines: [
        ...(sub.guestCount > 0 && sub.guestCents > 0 && sub.guestCents < sub.priceCents
          ? [
              { description: sub.plan.name, unitCents: sub.priceCents - sub.guestCents },
              { description: `Guest add-on — ${guestLineLabel(sub.guestCount, sub.plan.productType)}`, unitCents: sub.guestCents },
            ]
          : [{ description: membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType), unitCents: sub.priceCents }]),
        ...familyLines.map(({ description, unitCents }) => ({ description, unitCents })),
        // Says where the money off came from. The amount itself is in the discount, so it isn't taken twice.
        ...gift.uses.map((u) => ({ description: giftCreditLine(u), unitCents: 0 })),
      ],
    },
    opts.actorId,
  ).catch(async (e) => {
    await giveBackGiftCredit(gift.uses);
    throw e;
  });
  recordGiftCreditUse(gift.uses, { id: invoice.id, memberId: sub.memberId, organizationId: sub.member.organizationId });
  for (const d of discounts) {
    const cents = computeDiscountCents(d, sub.priceCents);
    if (cents > 0) await prisma.discountApplication.create({ data: { discountId: d.id, memberId: sub.memberId, invoiceId: invoice.id, amountCents: Math.min(cents, discountCents) } });
  }

  await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { nextInvoiceDate: nextDate } });
  if (familyLines.length) {
    await prisma.membershipSubscription.updateMany({ where: { id: { in: familyLines.map((l) => l.familySubscriptionId) } }, data: { nextInvoiceDate: nextDate } });
  }

  void audit({
    organizationId: sub.member.organizationId,
    actorId: opts.actorId,
    action: "billing.invoice-edit",
    entityType: "Invoice",
    entityId: invoice.id,
    metadata: { recurring: true, subscriptionId: sub.id, billingDate: dayStart.toISOString(), nextInvoiceDate: nextDate.toISOString() },
  });

  if (invoice.totalCents <= 0) {
    const { onInvoicePaid } = await import("./billing.service");
    await onInvoicePaid(invoice.id, { paidCents: 0, method: "COMP", receipt: false });
    return { invoiceId: invoice.id, charged: true, failureReason: null };
  }

  if ((opts.attemptCharge ?? true) && defaultCard && dayStart <= now) {
    try {
      await chargeInvoiceWithDefaultCard(invoice.id, opts.actorId);
      return { invoiceId: invoice.id, charged: true, failureReason: null };
    } catch (e: unknown) {
      return { invoiceId: invoice.id, charged: false, failureReason: e instanceof Error ? e.message : String(e) };
    }
  }
  return { invoiceId: invoice.id, charged: false, failureReason: null };
}

// ---------------------------------------------------------------------------
// Standalone / ad-hoc recurring charges
// ---------------------------------------------------------------------------

export async function createAdHocRecurringCharge(input: {
  locationId: string;
  memberId: string;
  name: string;
  amountCents: number;
  cadence: string;
  startDate: Date;
  actorId?: string;
}) {
  const prisma = getPrisma();
  if (!input.name.trim()) throw new Error("Name is required");
  if (!Number.isFinite(input.amountCents) || input.amountCents <= 0) throw new Error("Amount must be positive");
  if (!isRecurringCadence(input.cadence)) throw new Error("Cadence must be recurring");

  const [member, location] = await Promise.all([
    prisma.member.findUnique({ where: { id: input.memberId }, select: { id: true, organizationId: true, locationId: true } }),
    prisma.location.findUnique({ where: { id: input.locationId } }),
  ]);
  if (!member) throw new Error("Member not found");
  if (!location) throw new Error("Location not found");

  const plan = await prisma.membershipPlan.create({
    data: {
      organizationId: location.organizationId,
      name: input.name.trim(),
      description: AD_HOC_PLAN_DESCRIPTION,
      productType: "RECURRING",
      category: "MEMBER",
      priceCents: Math.round(input.amountCents),
      signupFeeCents: 0,
      billingCadence: normalizeCadence(input.cadence),
      archived: true,
      allowedLocations: location.id,
    },
  });

  const start = startOfUtcDay(input.startDate);
  const sub = await prisma.membershipSubscription.create({
    data: {
      memberId: member.id,
      planId: plan.id,
      locationId: location.id,
      status: "ACTIVE",
      startDate: start,
      priceCents: plan.priceCents,
      signupFeeCents: 0,
      billingCadence: plan.billingCadence,
      nextInvoiceDate: start,
      autoRenew: true,
    },
  });

  void audit({
    organizationId: location.organizationId,
    actorId: input.actorId,
    action: "membership.create",
    entityType: "MembershipSubscription",
    entityId: sub.id,
    after: sub,
    metadata: { adHocRecurringCharge: true, planId: plan.id },
  });

  // Bill immediately if the first charge is due today or earlier
  let generated: GenerateResult | null = null;
  if (start <= new Date()) generated = await generateDueInvoices(new Date(), { subscriptionId: sub.id, actorId: input.actorId });
  return { subscription: sub, plan, generated };
}

export async function setSubscriptionAutoRenew(subscriptionId: string, autoRenew: boolean, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.membershipSubscription.findUnique({ where: { id: subscriptionId } });
  if (!before) throw new Error("Subscription not found");
  const after = await prisma.membershipSubscription.update({
    where: { id: subscriptionId },
    data: { autoRenew, cancelRequestedAt: autoRenew ? null : before.cancelRequestedAt ?? new Date() },
  });
  void audit({
    actorId,
    action: "membership.extend",
    entityType: "MembershipSubscription",
    entityId: subscriptionId,
    before: { autoRenew: before.autoRenew },
    after: { autoRenew },
    metadata: { field: "autoRenew" },
  });
  return after;
}

export async function setNextInvoiceDate(subscriptionId: string, nextInvoiceDate: Date, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.membershipSubscription.findUnique({ where: { id: subscriptionId } });
  if (!before) throw new Error("Subscription not found");
  const after = await prisma.membershipSubscription.update({ where: { id: subscriptionId }, data: { nextInvoiceDate: startOfUtcDay(nextInvoiceDate) } });
  void audit({
    actorId,
    action: "membership.extend",
    entityType: "MembershipSubscription",
    entityId: subscriptionId,
    before: { nextInvoiceDate: before.nextInvoiceDate },
    after: { nextInvoiceDate: after.nextInvoiceDate },
  });
  return after;
}

/** Preview the next invoice amount for a subscription (for the Recurring table). */
export async function previewNextInvoiceCents(sub: { id?: string; memberId: string; planId: string; priceCents: number; locationTaxRateBps: number }) {
  const discounts = await findRecurringDiscountsForMember(sub.memberId, sub.planId);
  const discountCents = stackedDiscountCents(discounts, sub.priceCents);
  const family = sub.id
    ? await getPrisma().membershipSubscription.aggregate({ _sum: { priceCents: true }, where: { familyOfSubscriptionId: sub.id, billedToMemberId: sub.memberId, status: { in: ["ACTIVE", "CANCEL_SCHEDULED"] } } })
    : null;
  const subtotalCents = sub.priceCents + (family?._sum.priceCents ?? 0);
  // A gift certificate on the account pays first (see issueInvoiceForSubscription).
  const giftCents = Math.min((await giftCreditBalance(sub.memberId)).cents, Math.max(0, subtotalCents - discountCents));
  return computeInvoiceMath({ subtotalCents, discountCents: discountCents + giftCents, taxRateBps: sub.locationTaxRateBps }).totalCents;
}
