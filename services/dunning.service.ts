/**
 * Dunning — retries for failed payments, late fees, overdue + upcoming reminders,
 * card expiry notices.
 *
 * Retry schedule comes from `Location.dunningRetryDays` (default [3, 7, 10]):
 *   attempt 1 = the original charge; attempt k+1 happens `rules[k-1]` days after
 *   the previous failure, so 3 retries on days 3, 10 and 20. After the last one
 *   fails the late fee is applied (once) and nothing more is tried. Invoices with
 *   no card on file go PAST_DUE the day after their due date.
 *
 * The member is told once per invoice, when it first fails (or first falls due
 * with no card): the `payment.failed` message, which says door access has been
 * removed and the card will be retried. Retries are silent. After the last one the
 * `payment.overdue` email goes (it has the pay link and any late fee), with no text.
 *
 * What happens to an invoice that is never paid is in missed-payment.service.ts:
 * it is cancelled the day before the next renewal, and a second renewal missed in
 * a row ends the membership.
 *
 * Cron jobs:
 *   retry-failed-payments        hourly (cards are not retried between midnight and the billing hour)
 *   upcoming-payment-reminders   daily  (payment.upcoming 3 days ahead, card.expiring / card.expired)
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { emitMemberEvent } from "@/lib/events";
import { getSquareCredsForAccount, isSquareConfigured, squareGetCard } from "@/lib/square";
import { laterExpiryAtSquare, noChargeableCardReason } from "@/lib/card-health";
import { beforeBillingHour } from "@/lib/billing-clock";
import { syncAccessForPayer } from "@/lib/access-sync";
import {
  addInvoiceLine,
  chargeInvoiceWithDefaultCard,
  failedPaymentChannels,
  invoiceRemainingCents,
  parseDunningRetryDays,
  publicPayUrl,
} from "./billing.service";
import { cancelUnpaidPastDeadline } from "./missed-payment.service";
import { RECURRING_MEMBERSHIP_WHERE, previewNextInvoiceCents } from "./recurring-billing.service";
import type { Location } from "@prisma/client";
import { ChargeInProgressError } from "./charge-attempt.service";

export const LATE_FEE_LINE = "Late fee";
export const UPCOMING_REMINDER_DAYS = 3;

/** When the next automatic retry should run after `attemptCount` attempts (null = no more retries). */
export function nextRetryAtFor(location: Pick<Location, "dunningRetryDays">, attemptCount: number, from = new Date()): Date | null {
  const rules = parseDunningRetryDays(location.dunningRetryDays);
  const idx = attemptCount - 1; // attempt 1 → rules[0]
  if (idx < 0 || idx >= rules.length) return null;
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() + rules[idx]);
  return d;
}

export function maxAttemptsFor(location: Pick<Location, "dunningRetryDays">): number {
  return parseDunningRetryDays(location.dunningRetryDays).length + 1;
}

async function hasDefaultCard(memberId: string): Promise<boolean> {
  const pm = await getPrisma().paymentMethod.findFirst({ where: { memberId, status: { not: "EXPIRED" }, squareCardId: { not: null } }, select: { id: true, member: { select: { locationId: true } } } });
  if (!pm) return false;
  return isSquareConfigured(pm.member.locationId);
}

/** Why this member's payment cannot be tried: the card expired, was never stored with Square, or there is none. */
async function whyNoCard(memberId: string, now: Date): Promise<string> {
  const cards = await getPrisma().paymentMethod.findMany({
    where: { memberId },
    select: { status: true, squareCardId: true, expMonth: true, expYear: true, brand: true, last4: true, isDefault: true },
  });
  return noChargeableCardReason(cards, now);
}

/**
 * Final-failure handling: late fee (once) + payment.overdue event. Idempotent —
 * checks for an existing late-fee line and uses `nextRetryAt = null` as the
 * "already finalised" marker.
 *
 * The member was texted when the payment first failed, and is texted once per
 * invoice, so this sends the email only.
 */
export async function finalizeOverdueInvoice(invoiceId: string, opts?: { reason?: string }) {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { lineItems: true, location: true, member: { select: { firstName: true } } },
  });
  if (!inv) return;
  if (!["PAST_DUE", "FAILED", "SCHEDULED"].includes(inv.status)) return;

  const hasLateFee = inv.lineItems.some((l) => l.description === LATE_FEE_LINE);
  if (inv.location.lateFeeCents > 0 && !hasLateFee) {
    await addInvoiceLine(invoiceId, { description: LATE_FEE_LINE, unitCents: inv.location.lateFeeCents });
  }
  const token = inv.payToken ?? (await (await import("./billing.service")).ensurePayToken(invoiceId));
  const updated = await prisma.invoice.update({
    where: { id: invoiceId },
    data: { status: "PAST_DUE", nextRetryAt: null, lastFailureReason: opts?.reason ?? inv.lastFailureReason ?? undefined },
  });

  void audit({
    organizationId: inv.organizationId,
    action: "billing.invoice-edit",
    entityType: "Invoice",
    entityId: invoiceId,
    metadata: { dunning: "finalized", lateFeeCents: !hasLateFee ? inv.location.lateFeeCents : 0, reason: opts?.reason },
  });

  await emitMemberEvent("payment.overdue", {
    memberId: inv.memberId,
    locationId: inv.locationId,
    organizationId: inv.organizationId,
    refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined },
    channels: { sms: false },
    vars: {
      amount: `$${(invoiceRemainingCents(updated) / 100).toFixed(2)}`,
      invoiceNumber: inv.number,
      dueDate: inv.dueDate.toISOString().slice(0, 10),
      reason: opts?.reason ?? inv.lastFailureReason ?? null,
      lateFee: !hasLateFee && inv.location.lateFeeCents > 0 ? (inv.location.lateFeeCents / 100).toFixed(2) : null,
      payUrl: publicPayUrl(token),
      firstName: inv.member.firstName,
    },
  });
}

export type DunningResult = {
  retried: number;
  recovered: number;
  stillFailing: number;
  finalized: number;
  markedOverdue: number;
  /** Unpaid invoices cancelled because their time ran out (the day before the next renewal, or 30 days). */
  cancelledUnpaid: number;
  /** Memberships ended for a second missed renewal in a row. */
  membershipsCancelled: number;
};

/** Hourly: give up on invoices whose time has run out, retry due invoices, mark unpaid-past-due invoices overdue. */
export async function retryFailedPayments(now = new Date()): Promise<DunningResult> {
  const prisma = getPrisma();
  const result: DunningResult = { retried: 0, recovered: 0, stillFailing: 0, finalized: 0, markedOverdue: 0, cancelledUnpaid: 0, membershipsCancelled: 0 };

  // 0) Out of time. Before the retries, so a payment is never retried on the day it is cancelled.
  try {
    const gaveUp = await cancelUnpaidPastDeadline(now);
    result.cancelledUnpaid = gaveUp.voided.length;
    result.membershipsCancelled = gaveUp.membershipsCancelled.length;
  } catch (e) {
    console.error("[dunning] could not cancel unpaid invoices past their deadline", e);
  }

  // 1) Scheduled retries
  const due = await prisma.invoice.findMany({
    where: { status: { in: ["PAST_DUE", "FAILED"] }, nextRetryAt: { lte: now } },
    include: { location: true },
    take: 200,
  });
  for (const inv of due) {
    // A retry falls due at the time of day the payment first failed. If that is the middle of
    // the night, it waits for the billing hour: nobody is charged or texted while they sleep.
    if (beforeBillingHour(now, inv.location.timezone)) continue;
    if (!(await hasDefaultCard(inv.memberId))) {
      await finalizeOverdueInvoice(inv.id, { reason: inv.lastFailureReason ?? (await whyNoCard(inv.memberId, now)) });
      result.finalized++;
      continue;
    }
    result.retried++;
    try {
      await chargeInvoiceWithDefaultCard(inv.id);
      result.recovered++;
    } catch (e) {
      if (e instanceof ChargeInProgressError) continue; // being paid right now by another request: not a failure
      result.stillFailing++;
      const after = await prisma.invoice.findUnique({ where: { id: inv.id }, select: { nextRetryAt: true, status: true } });
      if (after && after.status === "PAST_DUE" && !after.nextRetryAt) {
        await finalizeOverdueInvoice(inv.id);
        result.finalized++;
      }
    }
  }

  // 2) Scheduled invoices whose due date has passed with no payment
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const unpaid = await prisma.invoice.findMany({
    where: { status: "SCHEDULED", dueDate: { lt: dayAgo }, totalCents: { gt: 0 } },
    include: { location: true },
    take: 200,
  });
  for (const inv of unpaid) {
    // Not in the night, for the same reason as the retries: this charges a card or tells the member.
    if (beforeBillingHour(now, inv.location.timezone)) continue;
    if (await hasDefaultCard(inv.memberId)) {
      // A card was added after the invoice was generated — try it now.
      result.retried++;
      try {
        await chargeInvoiceWithDefaultCard(inv.id);
        result.recovered++;
        continue;
      } catch {
        result.stillFailing++;
        continue; // onInvoiceChargeFailed scheduled the retry
      }
    }
    // Say what is wrong with the card when there is one: "Card expired (VISA •••• 7368, 11/2026)", not "No card on file".
    const noCard = await whyNoCard(inv.memberId, now);
    await prisma.invoice.update({ where: { id: inv.id }, data: { status: "PAST_DUE", lastFailureReason: noCard, attemptCount: inv.attemptCount } });
    // Unpaid is unpaid: the door comes off and the member is told, once, the same as for a declined card.
    await syncAccessForPayer(inv.memberId, { announce: false });
    await emitMemberEvent("payment.failed", {
      memberId: inv.memberId,
      locationId: inv.locationId,
      organizationId: inv.organizationId,
      refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined },
      channels: await failedPaymentChannels(inv),
      vars: {
        amount: `$${(invoiceRemainingCents(inv) / 100).toFixed(2)}`,
        invoiceNumber: inv.number,
        reason: noCard,
        attempt: inv.attemptCount,
        payUrl: inv.payToken ? publicPayUrl(inv.payToken) : null,
      },
    });
    const rules = parseDunningRetryDays(inv.location.dunningRetryDays);
    const graceEnd = new Date(inv.dueDate.getTime() + rules[rules.length - 1] * 86_400_000);
    if (now >= graceEnd) {
      await finalizeOverdueInvoice(inv.id, { reason: noCard });
      result.finalized++;
    } else {
      await prisma.invoice.update({ where: { id: inv.id }, data: { nextRetryAt: graceEnd } });
    }
    result.markedOverdue++;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

function utcDayWindow(base: Date, daysAhead: number): { start: Date; end: Date } {
  const start = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + daysAhead));
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/** Daily: `payment.upcoming` for charges happening in 3 days + card expiry notices. */
export async function sendUpcomingPaymentReminders(now = new Date()) {
  const prisma = getPrisma();
  const { start, end } = utcDayWindow(now, UPCOMING_REMINDER_DAYS);
  let upcoming = 0;

  const subs = await prisma.membershipSubscription.findMany({
    where: { ...RECURRING_MEMBERSHIP_WHERE, status: "ACTIVE", autoRenew: true, priceCents: { gt: 0 }, nextInvoiceDate: { gte: start, lt: end }, billedToMemberId: null },
    include: { plan: { select: { name: true } }, location: { select: { taxRateBps: true } }, member: { select: { organizationId: true, firstName: true } } },
    take: 1000,
  });
  for (const s of subs) {
    const amountCents = await previewNextInvoiceCents({ id: s.id, memberId: s.memberId, planId: s.planId, priceCents: s.priceCents, locationTaxRateBps: s.location.taxRateBps });
    // Nothing will be charged (a gift certificate on the account covers it): no "upcoming charge" notice.
    if (amountCents <= 0) continue;
    const card = await prisma.paymentMethod.findFirst({ where: { memberId: s.memberId, isDefault: true }, select: { brand: true, last4: true } });
    await emitMemberEvent("payment.upcoming", {
      memberId: s.memberId,
      locationId: s.locationId,
      organizationId: s.member.organizationId,
      refs: { subscriptionId: s.id },
      vars: {
        amount: (amountCents / 100).toFixed(2),
        planName: s.plan.name,
        chargeDate: s.nextInvoiceDate?.toISOString().slice(0, 10) ?? null,
        card: card ? `${card.brand} •••• ${card.last4}` : null,
        firstName: s.member.firstName,
      },
    });
    upcoming++;
  }

  // One-off scheduled invoices (no subscription) due in 3 days
  const invoices = await prisma.invoice.findMany({
    where: { status: "SCHEDULED", subscriptionId: null, totalCents: { gt: 0 }, dueDate: { gte: start, lt: end } },
    include: { member: { select: { organizationId: true, firstName: true } } },
    take: 1000,
  });
  for (const inv of invoices) {
    await emitMemberEvent("payment.upcoming", {
      memberId: inv.memberId,
      locationId: inv.locationId,
      organizationId: inv.organizationId,
      refs: { invoiceId: inv.id },
      vars: {
        amount: (invoiceRemainingCents(inv) / 100).toFixed(2),
        invoiceNumber: inv.number,
        chargeDate: inv.dueDate.toISOString().slice(0, 10),
        payUrl: inv.payToken ? publicPayUrl(inv.payToken) : null,
        firstName: inv.member.firstName,
      },
    });
    upcoming++;
  }

  const cards = await checkCardExpiry(now);
  return { upcoming, ...cards };
}

/** Memberships that still have a payment coming (now, or once a freeze ends). */
const BILLED_STATUSES = ["ACTIVE", "CANCEL_SCHEDULED", "FROZEN", "FREEZE_SCHEDULED", "PENDING"];

/**
 * Cards are valid through the last day of `expMonth`. On the 1st of the expiry
 * month we emit `card.expiring`; on the 1st of the following month we flip the
 * row to EXPIRED and emit `card.expired`. Running daily is idempotent because
 * both checks key off "today is the 1st".
 *
 * Our copy of the date can be behind: the bank reissues the card and Square takes
 * the new date. So for a card Square holds, Square is asked first, and a card that
 * is still good there has its date corrected instead of being expired.
 */
export async function checkCardExpiry(now = new Date(), opts?: { force?: boolean }) {
  const prisma = getPrisma();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1; // 1-12
  let expiring = 0;
  let expired = 0;
  let refreshed = 0;

  /** True when Square has a later date for this card: our row is corrected and the card is left alone. */
  const stillGoodAtSquare = async (pm: { id: string; squareCardId: string | null; squareMerchantId: string | null; expMonth: number | null; expYear: number | null; member: { locationId: string | null } }) => {
    if (!pm.squareCardId || !pm.member.locationId) return false;
    try {
      const route = await getSquareCredsForAccount(pm.member.locationId, pm.squareMerchantId);
      if (!route.ok) return false;
      const later = laterExpiryAtSquare(pm, await squareGetCard(route.creds, pm.squareCardId));
      if (!later) return false;
      await prisma.paymentMethod.update({ where: { id: pm.id }, data: later });
      await audit({ action: "billing.payment-method-expiry", entityType: "PaymentMethod", entityId: pm.id, before: { expMonth: pm.expMonth, expYear: pm.expYear }, after: later, metadata: { source: "Square card record" } });
      refreshed++;
      return true;
    } catch (e) {
      // Square could not be asked: go by the date we have, as before.
      console.error("[dunning] could not read a card's expiry from Square", pm.id, e);
      return false;
    }
  };

  // Expired: any ACTIVE/FAILING card whose expiry month is before this month
  const expiredCards = await prisma.paymentMethod.findMany({
    where: { status: { not: "EXPIRED" }, OR: [{ expYear: { lt: y } }, { expYear: y, expMonth: { lt: m } }] },
    include: { member: { select: { id: true, locationId: true, organizationId: true, firstName: true } } },
  });
  // Only someone we still bill needs to hear about their card: past members and
  // one-time visitors keep a card on file but have nothing coming up to pay.
  const cardOwnerIds = [...new Set(expiredCards.map((pm) => pm.memberId))];
  const billed = new Set(
    cardOwnerIds.length
      ? (await prisma.membershipSubscription.findMany({ where: { memberId: { in: cardOwnerIds }, status: { in: BILLED_STATUSES } }, select: { memberId: true }, distinct: ["memberId"] })).map((s) => s.memberId)
      : [],
  );
  for (const pm of expiredCards) {
    if (await stillGoodAtSquare(pm)) continue;
    await prisma.paymentMethod.update({ where: { id: pm.id }, data: { status: "EXPIRED" } });
    if (!billed.has(pm.memberId)) continue;
    await emitMemberEvent("card.expired", {
      memberId: pm.memberId,
      locationId: pm.member.locationId,
      organizationId: pm.member.organizationId,
      vars: { card: `${pm.brand} •••• ${pm.last4}`, cardLast4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear, firstName: pm.member.firstName },
    });
    expired++;
  }

  if (now.getUTCDate() === 1 || opts?.force) {
    const expiringCards = await prisma.paymentMethod.findMany({
      where: { status: { not: "EXPIRED" }, expYear: y, expMonth: m, member: { membershipSubscriptions: { some: { status: { in: BILLED_STATUSES } } } } },
      include: { member: { select: { id: true, locationId: true, organizationId: true, firstName: true } } },
    });
    for (const pm of expiringCards) {
      if (await stillGoodAtSquare(pm)) continue;
      await emitMemberEvent("card.expiring", {
        memberId: pm.memberId,
        locationId: pm.member.locationId,
        organizationId: pm.member.organizationId,
        vars: { card: `${pm.brand} •••• ${pm.last4}`, cardLast4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear, firstName: pm.member.firstName },
      });
      expiring++;
    }
  }

  return { expiring, expired, refreshed };
}
