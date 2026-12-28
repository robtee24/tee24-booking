/**
 * What happens to a payment that is never made.
 *
 * A renewal that is declined is retried (services/dunning.service.ts). If it is
 * still unpaid the day before the membership's next renewal, it is cancelled:
 * the member owes nothing for that month, and the next renewal is charged as
 * usual. That is one missed renewal. Door access stays off until a renewal is
 * paid. If the next renewal also goes unpaid, the membership ends the day
 * before the renewal after that. A paid renewal wipes the slate clean.
 *
 * Nothing stays unpaid for more than 30 days: any other invoice (a guest fee, a
 * first payment that never went through) is cancelled 30 days after it was due.
 *
 * Months that were already unpaid when the club moved over from GymDesk count as
 * one missed renewal between them, however many there are. They were never
 * retried here, so the member's next renewal gets its retries before the
 * membership is ended.
 *
 * Runs every hour with the retries, from the club's billing hour on, and again
 * as a check just before a renewal is raised.
 */
import { getPrisma } from "@/lib/db";
import { adminNotify } from "@/lib/admin-notify";
import { adminRoutes } from "@/lib/admin/routes";
import { syncAccessForPayer } from "@/lib/access-sync";
import { beforeBillingHour } from "@/lib/billing-clock";
import { ymdInTz } from "@/lib/booking-time";
import { isDuesInvoice } from "@/lib/dues-invoice";
import { isRecurringMembership } from "@/lib/membership-pricing";
import { isSignupInvoice } from "@/lib/signup-invoice";
import { OPEN_STATUSES, PAID_STATUSES, invoiceRemainingCents, writeOffInvoice } from "./billing.service";
import { advanceByCadence, startOfUtcDay } from "./recurring-billing.service";

/** No invoice stays unpaid for longer than this. */
export const MAX_UNPAID_DAYS = 30;
/** This many renewals missed in a row ends the membership. */
export const MISSED_RENEWALS_TO_CANCEL = 2;

const DAY_MS = 86_400_000;
/**
 * How a month that was already unpaid when the club moved over from GymDesk is marked
 * (its failure reason, set when it was brought in). These were never retried here.
 */
const CARRIED_OVER = /^Imported from GymDesk/i;
/** A membership that is still running, so it has a next renewal to measure against. */
const RUNNING = ["ACTIVE", "CANCEL_SCHEDULED", "FROZEN", "FREEZE_SCHEDULED"];

/**
 * The calendar day (YYYY-MM-DD) an unpaid invoice is given up on.
 *
 * A membership payment: the day before the membership's next renewal, and never
 * more than 30 days after it was due. Anything else: 30 days after it was due.
 */
export function unpaidDeadlineYmd(
  inv: { dueDate: Date },
  membership?: { billingCadence: string | null; nextInvoiceDate: Date | null } | null,
): string {
  const due = startOfUtcDay(inv.dueDate);
  const latest = new Date(due.getTime() + MAX_UNPAID_DAYS * DAY_MS);
  if (!membership) return latest.toISOString().slice(0, 10);
  // The renewal after this one. The membership's own next billing date when it has one
  // after this invoice (staff can move it); otherwise one billing period on.
  const onFile = membership.nextInvoiceDate ? startOfUtcDay(membership.nextInvoiceDate) : null;
  const nextRenewal = onFile && onFile.getTime() - due.getTime() > DAY_MS ? onFile : advanceByCadence(due, membership.billingCadence);
  const dayBefore = new Date(nextRenewal.getTime() - DAY_MS);
  return (dayBefore < latest ? dayBefore : latest).toISOString().slice(0, 10);
}

export type SettleOutcome =
  /** The invoice was cancelled; nothing else changed. */
  | "voided"
  /** The invoice was cancelled and counted as a missed renewal. The membership carries on. */
  | "missed-renewal"
  /** A second renewal in a row was missed: the membership has ended. */
  | "membership-cancelled"
  /** Someone is paying it right now. Look again next time. */
  | "busy"
  /** Already paid or cancelled. */
  | "not-open";

/**
 * Give up on one unpaid invoice. The caller has decided it is time (see
 * `unpaidDeadlineYmd`); this decides what giving up means for the membership.
 */
export async function settleUnpaidInvoice(invoiceId: string, opts: { actorId?: string } = {}): Promise<SettleOutcome> {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      member: { select: { firstName: true, lastName: true } },
      location: { select: { slug: true } },
      subscription: { select: { id: true, memberId: true, status: true, billingCadence: true, missedRenewals: true, plan: { select: { name: true, productType: true } } } },
    },
  });
  if (!inv || !(OPEN_STATUSES as readonly string[]).includes(inv.status)) return "not-open";
  // A payment that is in flight must be allowed to land: it may be the one that pays this.
  if ((await prisma.charge.count({ where: { invoiceId, status: "PENDING" } })) > 0) return "busy";

  const sub = inv.subscription;
  const attempts = `${inv.attemptCount} attempt${inv.attemptCount === 1 ? "" : "s"}`;
  const dueLabel = inv.dueDate.toISOString().slice(0, 10);
  const name = `${inv.member.firstName} ${inv.member.lastName}`.trim();
  const link = adminRoutes.loc.billing.invoiceDetail(inv.location.slug, inv.id);

  const renewal =
    sub && isDuesInvoice(inv) && !isSignupInvoice(inv) && RUNNING.includes(sub.status) && isRecurringMembership(sub.billingCadence, sub.plan.productType);
  // A later renewal that was paid means the member is up to date: this one is an old
  // leftover, and clearing it says nothing about whether they are paying now.
  const paidSince = renewal
    ? await prisma.invoice.count({ where: { subscriptionId: sub.id, status: { in: [...PAID_STATUSES] }, dueDate: { gt: inv.dueDate } } })
    : 0;

  if (!renewal || paidSince > 0) {
    await writeOffInvoice(invoiceId, {
      reason: renewal ? `Not paid by the day before the next renewal (due ${dueLabel}, ${attempts}). Later renewals were paid.` : `Not paid within ${MAX_UNPAID_DAYS} days (due ${dueLabel}, ${attempts}).`,
      actorId: opts.actorId,
      skipAccessSync: true,
    });
    await syncAccessForPayer(inv.memberId);
    return "voided";
  }

  // Unpaid months carried over from GymDesk never end a membership on their own: see the top of the file.
  const missed = CARRIED_OVER.test(inv.lastFailureReason ?? "") ? Math.max(sub.missedRenewals, 1) : sub.missedRenewals + 1;
  if (missed >= MISSED_RENEWALS_TO_CANCEL) {
    const { cancelNowAndRefund } = await import("./membership.service");
    await cancelNowAndRefund(
      {
        subscriptionId: sub.id,
        reason: "Non-payment",
        notes: `Renewal #${inv.number} (due ${dueLabel}) was not paid after ${attempts}: ${inv.lastFailureReason ?? "no card on file"}. It is the second renewal in a row to go unpaid, so the membership ended automatically and the invoice was cancelled.`,
        refundLastPayment: false,
        nonPayment: { unpaidCents: invoiceRemainingCents(inv) },
      },
      opts.actorId,
    );
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { missedRenewals: missed } });
    // Ending the membership clears what the member owed. If this invoice was left behind, clear it too.
    const after = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { status: true } });
    if (after && (OPEN_STATUSES as readonly string[]).includes(after.status)) {
      await writeOffInvoice(invoiceId, { reason: `Membership ended for non-payment (due ${dueLabel}, ${attempts}).`, actorId: opts.actorId, skipAccessSync: true });
      await syncAccessForPayer(inv.memberId);
    }
    return "membership-cancelled";
  }

  // Invoice first, count second: if the second step fails the member is let off a
  // missed renewal, rather than being marked for one that is still on their account.
  await writeOffInvoice(invoiceId, {
    reason: `Not paid by the day before the next renewal (due ${dueLabel}, ${attempts}: ${inv.lastFailureReason ?? "no card on file"}). Missed renewal ${missed} of ${MISSED_RENEWALS_TO_CANCEL}.`,
    actorId: opts.actorId,
    skipAccessSync: true,
  });
  await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { missedRenewals: missed } });
  // The door stays off: nothing is owed now, but the last renewal was never paid.
  await syncAccessForPayer(inv.memberId, { announce: false });
  void adminNotify({
    organizationId: inv.organizationId,
    locationId: inv.locationId,
    kind: "billing.payment-failed",
    severity: "WARN",
    title: `${name} missed a renewal`,
    body: `Invoice #${inv.number} ($${(invoiceRemainingCents(inv) / 100).toFixed(2)}) was not paid after ${attempts} and has been cancelled. Door access stays off until the next renewal is paid. If that one is missed too, the membership ends.`,
    link,
    data: { invoiceId: inv.id, subscriptionId: sub.id, missedRenewals: missed },
  });
  return "missed-renewal";
}

export type UnpaidSweepResult = {
  /** Invoices cancelled because their time ran out. */
  voided: string[];
  /** Of those, the ones that counted as a missed renewal. */
  missedRenewals: string[];
  /** Memberships ended for a second missed renewal in a row. */
  membershipsCancelled: string[];
};

/**
 * Cancel every unpaid invoice whose time has run out. Runs from the club's billing
 * hour on, so a membership is never ended (and its member told) in the night.
 */
export async function cancelUnpaidPastDeadline(now = new Date()): Promise<UnpaidSweepResult> {
  const prisma = getPrisma();
  const result: UnpaidSweepResult = { voided: [], missedRenewals: [], membershipsCancelled: [] };
  // The shortest wait is a weekly membership's six days. Everything older is looked at.
  const open = await prisma.invoice.findMany({
    where: { status: { in: [...OPEN_STATUSES] }, dueDate: { lt: new Date(now.getTime() - 5 * DAY_MS) } },
    orderBy: { dueDate: "asc" },
    take: 500,
    select: {
      id: true,
      dueDate: true,
      subscriptionId: true,
      scheduledFor: true,
      description: true,
      location: { select: { timezone: true } },
      subscription: { select: { status: true, billingCadence: true, nextInvoiceDate: true, plan: { select: { productType: true } } } },
    },
  });
  for (const inv of open) {
    const tz = inv.location.timezone;
    if (beforeBillingHour(now, tz)) continue;
    const sub = inv.subscription;
    const renewal = sub && isDuesInvoice(inv) && !isSignupInvoice(inv) && RUNNING.includes(sub.status) && isRecurringMembership(sub.billingCadence, sub.plan.productType);
    if (ymdInTz(now, tz) < unpaidDeadlineYmd(inv, renewal ? sub : null)) continue;
    try {
      const outcome = await settleUnpaidInvoice(inv.id);
      if (outcome === "busy" || outcome === "not-open") continue;
      result.voided.push(inv.id);
      if (outcome === "missed-renewal") result.missedRenewals.push(inv.id);
      if (outcome === "membership-cancelled" && inv.subscriptionId) result.membershipsCancelled.push(inv.subscriptionId);
    } catch (e) {
      console.error("[missed-payment] could not settle invoice", inv.id, e);
    }
  }
  return result;
}
