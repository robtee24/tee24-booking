/**
 * Billing service — invoices, charges, refunds, payment methods, account credit.
 *
 * Source of truth for monetary state. All mutations:
 *  - audit-logged
 *  - emit dashboard notifications + member events on key transitions
 *  - propagate to AccessSync when payment status crosses grace
 *
 * Square interactions:
 *  - Credentials are resolved per location (`getSquareCreds(locationId)`); when a
 *    location has no Square connection only manual (cash/other) collection is possible.
 *  - A card on file is charged through the Square account that holds it
 *    (`PaymentMethod.squareMerchantId`), which is not always the invoice's location:
 *    the other connected accounts are the backup. Refunds follow the account the
 *    payment went through (`Charge.squareMerchantId`).
 *  - All charges/refunds carry an idempotency key derived from invoice/charge id + attempt
 *  - Payment / refund IDs are stored to reconcile against Square webhook events
 *
 * Money model (all integer cents):
 *   subtotal  = Σ line totals
 *   discount  = DiscountApplication(s) on the invoice
 *   tax       = round((subtotal - discount) * Location.taxRateBps / 10_000)
 *   surcharge = round((subtotal - discount + tax) * Location.cardSurchargeBps / 10_000)   (card payments only)
 *   total     = subtotal - discount + tax + surcharge
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { adminNotify } from "@/lib/admin-notify";
import { applyAccessState, computeDesiredAccessState, syncAccessForPayer } from "@/lib/access-sync";
import { emitMemberEvent } from "@/lib/events";
import { sendEmail } from "@/lib/notify";
import { adminRoutes } from "@/lib/admin/routes";
import {
  getSquareCredsForAccount,
  locateSquareCard,
  requireSquare,
  squareCreateCardOnFile,
  squareCreateCustomer,
  squareCreatePayment,
  squareCreateRefund,
  squareDisableCard,
  squareFailureReason,
  squareFindPaymentsByReference,
  squareGetPayment,
  SQUARE_NOT_CONNECTED,
  type SquareCreds,
} from "@/lib/square";
import { isMigrationFrozen } from "@/lib/migration-freeze";
import type { Charge, Invoice, Location, Prisma } from "@prisma/client";
import { memberBaseUrl } from "@/lib/public-url";
import { isRecurringMembership, membershipDisplayName, oneTimeEndDate } from "@/lib/membership-pricing";
import { isSignupInvoice } from "@/lib/signup-invoice";
import { receiptBlockHtml } from "@/lib/system-templates";
import { collectedChargeWhere, sandboxLocationIds, settledRefundWhere } from "@/services/revenue.service";
import { keepAlive } from "@/lib/background";
import { isGuestPlan } from "@/lib/member-standing";
import { refundCentsOffInvoice } from "@/lib/refund-accounting";
import { ABANDONED_ATTEMPT_MS, openChargeAttempt, type AttemptHooks } from "@/services/charge-attempt.service";
import { settleAfterGuestPassStarted } from "@/services/member-standing.service";
import { takenByGymDesk } from "@/lib/gymdesk-payment-match";
import { LAST_CARD_MESSAGE, cardExpired, validCardWhere } from "@/lib/card-health";
import { linkGymDeskCharge } from "@/services/gymdesk-payment-link.service";
import { isDuesInvoice } from "@/lib/dues-invoice";
import { MAX_RETRY_SPAN_DAYS } from "@/lib/retry-rules";

// ---------------------------------------------------------------------------
// Money helpers
// ---------------------------------------------------------------------------

export const PAID_STATUSES = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as const;
export const OVERDUE_STATUSES = ["PAST_DUE", "FAILED"] as const;
export const OPEN_STATUSES = ["SCHEDULED", "PAST_DUE", "FAILED"] as const;

export function bpsOf(cents: number, bps: number): number {
  if (!bps || bps <= 0 || cents <= 0) return 0;
  return Math.round((cents * bps) / 10_000);
}

export type InvoiceMath = {
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  surchargeCents: number;
  totalCents: number;
};

/** Pure money math used by invoice creation and by the UI previews. */
export function computeInvoiceMath(opts: {
  subtotalCents: number;
  discountCents?: number;
  taxRateBps?: number;
  surchargeBps?: number;
  /** Apply the card surcharge (only when the payer uses a card). */
  applySurcharge?: boolean;
}): InvoiceMath {
  const subtotalCents = Math.max(0, Math.round(opts.subtotalCents));
  const discountCents = Math.min(subtotalCents, Math.max(0, Math.round(opts.discountCents ?? 0)));
  const taxable = subtotalCents - discountCents;
  const taxCents = bpsOf(taxable, opts.taxRateBps ?? 0);
  const surchargeCents = opts.applySurcharge ? bpsOf(taxable + taxCents, opts.surchargeBps ?? 0) : 0;
  return { subtotalCents, discountCents, taxCents, surchargeCents, totalCents: taxable + taxCents + surchargeCents };
}

export function invoiceRemainingCents(inv: Pick<Invoice, "totalCents" | "refundedCents">): number {
  return Math.max(0, inv.totalCents - inv.refundedCents);
}

export function publicPayUrl(payToken: string): string {
  return `${memberBaseUrl()}/pay/${encodeURIComponent(payToken)}`;
}

/** Existing rows pre-date the `payToken` column; mint one lazily. */
export async function ensurePayToken(invoiceId: string): Promise<string> {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { payToken: true } });
  if (!inv) throw new Error("Invoice not found");
  if (inv.payToken) return inv.payToken;
  const token = `pay_${crypto.randomUUID().replace(/-/g, "")}`;
  await prisma.invoice.update({ where: { id: invoiceId }, data: { payToken: token } });
  return token;
}

// ---------------------------------------------------------------------------
// Invoice creation
// ---------------------------------------------------------------------------

export type InvoiceLineInput = {
  description: string;
  quantity?: number;
  unitCents: number;
  sortOrder?: number;
};

export type CreateInvoiceInput = {
  organizationId?: string | null;
  locationId: string;
  memberId: string;
  subscriptionId?: string | null;
  description?: string;
  dueDate: Date;
  scheduledFor?: Date | null;
  /** Explicit tax override; otherwise computed from `taxRateBps`. */
  taxCents?: number;
  taxRateBps?: number;
  discountCents?: number;
  /** Explicit surcharge override; otherwise computed from `surchargeBps` when `applySurcharge`. */
  surchargeCents?: number;
  surchargeBps?: number;
  applySurcharge?: boolean;
  lines: InvoiceLineInput[];
  adminNotes?: string;
  status?: "SCHEDULED" | "PAST_DUE";
};

export async function createInvoice(input: CreateInvoiceInput, actorId?: string) {
  const prisma = getPrisma();
  const subtotalCents = input.lines.reduce((sum, l) => sum + l.unitCents * (l.quantity ?? 1), 0);
  const math = computeInvoiceMath({
    subtotalCents,
    discountCents: input.discountCents,
    taxRateBps: input.taxRateBps,
    surchargeBps: input.surchargeBps,
    applySurcharge: input.applySurcharge,
  });
  const taxCents = input.taxCents ?? math.taxCents;
  const surchargeCents = input.surchargeCents ?? math.surchargeCents;
  const totalCents = Math.max(0, math.subtotalCents - math.discountCents + taxCents + surchargeCents);

  const invoice = await prisma.invoice.create({
    data: {
      organizationId: input.organizationId ?? null,
      locationId: input.locationId,
      memberId: input.memberId,
      subscriptionId: input.subscriptionId ?? null,
      description: input.description ?? null,
      status: input.status ?? "SCHEDULED",
      dueDate: input.dueDate,
      scheduledFor: input.scheduledFor ?? null,
      subtotalCents: math.subtotalCents,
      discountCents: math.discountCents,
      taxCents,
      surchargeCents,
      totalCents,
      adminNotes: input.adminNotes ?? null,
      payToken: `pay_${crypto.randomUUID().replace(/-/g, "")}`,
      lineItems: {
        create: input.lines.map((l, i) => ({
          description: l.description,
          quantity: l.quantity ?? 1,
          unitCents: l.unitCents,
          totalCents: (l.quantity ?? 1) * l.unitCents,
          sortOrder: l.sortOrder ?? i,
        })),
      },
    },
  });

  void audit({
    organizationId: input.organizationId ?? null,
    actorId,
    action: "billing.invoice-edit",
    entityType: "Invoice",
    entityId: invoice.id,
    after: invoice,
    metadata: { created: true },
  });

  return invoice;
}

/** Recompute tax/surcharge/total after lines or discount changed. */
export async function recomputeInvoiceTotals(invoiceId: string, opts?: { applySurcharge?: boolean }) {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { lineItems: true, location: { select: { taxRateBps: true, cardSurchargeBps: true } } },
  });
  if (!inv) throw new Error("Invoice not found");
  const subtotalCents = inv.lineItems.reduce((s, l) => s + l.totalCents, 0);
  const applySurcharge = opts?.applySurcharge ?? inv.surchargeCents > 0;
  const math = computeInvoiceMath({
    subtotalCents,
    discountCents: inv.discountCents,
    taxRateBps: inv.location.taxRateBps,
    surchargeBps: inv.location.cardSurchargeBps,
    applySurcharge,
  });
  return prisma.invoice.update({ where: { id: invoiceId }, data: math });
}

export type UpdateInvoiceInput = {
  description?: string | null;
  dueDate?: Date;
  scheduledFor?: Date | null;
  adminNotes?: string | null;
};

export async function updateInvoice(invoiceId: string, patch: UpdateInvoiceInput, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!before) throw new Error("Invoice not found");
  if ((PAID_STATUSES as readonly string[]).includes(before.status) && patch.dueDate) {
    throw new Error("Paid invoices cannot be rescheduled");
  }
  const after = await prisma.invoice.update({
    where: { id: invoiceId },
    data: {
      description: patch.description === undefined ? undefined : patch.description,
      dueDate: patch.dueDate,
      scheduledFor: patch.scheduledFor === undefined ? undefined : patch.scheduledFor,
      adminNotes: patch.adminNotes === undefined ? undefined : patch.adminNotes,
    },
  });
  void audit({
    organizationId: before.organizationId,
    actorId,
    action: "billing.invoice-edit",
    entityType: "Invoice",
    entityId: invoiceId,
    before: { description: before.description, dueDate: before.dueDate, adminNotes: before.adminNotes },
    after: { description: after.description, dueDate: after.dueDate, adminNotes: after.adminNotes },
  });
  return after;
}

export async function addInvoiceLine(invoiceId: string, line: InvoiceLineInput, actorId?: string) {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { lineItems: true } });
  if (!inv) throw new Error("Invoice not found");
  if (!(OPEN_STATUSES as readonly string[]).includes(inv.status)) throw new Error("Only open invoices can be edited");
  await prisma.invoiceLineItem.create({
    data: {
      invoiceId,
      description: line.description,
      quantity: line.quantity ?? 1,
      unitCents: line.unitCents,
      totalCents: (line.quantity ?? 1) * line.unitCents,
      sortOrder: line.sortOrder ?? inv.lineItems.length,
    },
  });
  const updated = await recomputeInvoiceTotals(invoiceId);
  void audit({
    organizationId: inv.organizationId,
    actorId,
    action: "billing.invoice-edit",
    entityType: "Invoice",
    entityId: invoiceId,
    metadata: { addedLine: line },
  });
  return updated;
}

// ---------------------------------------------------------------------------
// Paid / failed transitions (shared by card charges, manual payments, webhooks)
// ---------------------------------------------------------------------------

type InvoiceWithMember = Prisma.InvoiceGetPayload<{
  include: { member: { select: { id: true; firstName: true; lastName: true; email: true; organizationId: true; locationId: true } } };
}>;

async function loadInvoiceWithMember(invoiceId: string): Promise<InvoiceWithMember> {
  const inv = await getPrisma().invoice.findUnique({
    where: { id: invoiceId },
    include: { member: { select: { id: true, firstName: true, lastName: true, email: true, organizationId: true, locationId: true } } },
  });
  if (!inv) throw new Error("Invoice not found");
  return inv;
}

/**
 * Mark an invoice paid and run all side effects:
 *  - subscription activation (PENDING → ACTIVE) or renewal bookkeeping
 *  - access-state recompute
 *  - member events (payment.succeeded, membership.activated / membership.renewed)
 *  - admin inbox notification
 */
export async function onInvoicePaid(
  invoiceId: string,
  opts: { paidCents: number; method: string; chargeId?: string | null; actorId?: string | null; receipt?: boolean },
) {
  const prisma = getPrisma();
  const inv = await loadInvoiceWithMember(invoiceId);
  if ((PAID_STATUSES as readonly string[]).includes(inv.status)) return inv;

  const fullyPaid = opts.paidCents >= invoiceRemainingCents(inv);
  const paidAt = new Date();
  await prisma.invoice.update({
    where: { id: invoiceId },
    data: {
      status: fullyPaid ? "PAID" : "PARTIALLY_REFUNDED",
      paidAt: fullyPaid ? paidAt : undefined,
      nextRetryAt: null,
      lastFailureReason: null,
    },
  });

  let activated = false;
  let renewed = false;
  let planName: string | null = null;
  let activatedPlan: { category: string; productType: string } | null = null;
  // Paying the invoice from the signup form is what welcomes the new member: one email
  // (which carries this invoice as the receipt) and one text. So for them the separate
  // receipt and the "door access is active" email and text are left out below.
  const signup = isSignupInvoice(inv);
  let welcomePlanName: string | null = null;
  if (inv.subscriptionId && fullyPaid) {
    const sub = await prisma.membershipSubscription.findUnique({ where: { id: inv.subscriptionId }, include: { plan: { select: { name: true, productType: true, durationDays: true, category: true } } } });
    if (sub) {
      planName = sub.plan.name;
      activatedPlan = sub.plan;
      welcomePlanName = membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType);
      const { advanceByCadence } = await import("./recurring-billing.service");
      const periodStart = inv.scheduledFor ?? inv.dueDate ?? paidAt;
      const paidThrough = advanceByCadence(periodStart, sub.billingCadence);
      const data: Prisma.MembershipSubscriptionUpdateInput = {};
      if (sub.status === "PENDING") {
        data.status = "ACTIVE";
        activated = true;
      } else {
        renewed = true;
      }
      if (isRecurringMembership(sub.billingCadence, sub.plan.productType)) {
        // A renewal that is paid clears a missed one: the door comes back on below.
        if (sub.missedRenewals > 0 && isDuesInvoice(inv)) data.missedRenewals = 0;
        if (!sub.paidThroughDate || sub.paidThroughDate < paidThrough) data.paidThroughDate = paidThrough;
        if (!sub.nextInvoiceDate || sub.nextInvoiceDate <= periodStart) data.nextInvoiceDate = paidThrough;
      } else {
        // A one-time purchase (day pass, punch card, deposit): good for the plan's
        // length from the day it starts, then it lapses. It is never billed again.
        const ends = oneTimeEndDate(periodStart, sub.plan.durationDays);
        if (!sub.paidThroughDate || sub.paidThroughDate < ends) {
          data.paidThroughDate = ends;
          data.endDate = ends;
        }
        data.nextInvoiceDate = null;
        data.autoRenew = false;
      }
      // A family add-on's own (prorated) invoice: it's paid by the account holder, so the
      // family member's first period ends when the holder's does.
      if (sub.familyOfSubscriptionId && sub.billedToMemberId === inv.memberId) {
        const primary = await prisma.membershipSubscription.findUnique({ where: { id: sub.familyOfSubscriptionId }, select: { paidThroughDate: true, nextInvoiceDate: true } });
        if (primary?.paidThroughDate) data.paidThroughDate = primary.paidThroughDate;
        if (primary?.nextInvoiceDate) data.nextInvoiceDate = primary.nextInvoiceDate;
      }
      await prisma.membershipSubscription.update({ where: { id: sub.id }, data });
      if (sub.memberId !== inv.memberId) {
        // Invoice paid by someone else (family add-on): activate the member it's for.
        if (activated) await prisma.member.updateMany({ where: { id: sub.memberId, status: "PENDING" }, data: { status: "ACTIVE" } });
        void keepAlive(computeDesiredAccessState(sub.memberId).then((d) => applyAccessState(sub.memberId, d)).catch((e) => console.warn("[billing] access sync failed", sub.memberId, e)));
        if (activated) {
          const fm = await prisma.member.findUnique({ where: { id: sub.memberId }, select: { firstName: true, locationId: true, organizationId: true } });
          if (fm) {
            await emitMemberEvent("membership.activated", {
              memberId: sub.memberId,
              locationId: fm.locationId,
              organizationId: fm.organizationId,
              refs: { invoiceId: inv.id, subscriptionId: sub.id },
              vars: { planName, firstName: fm.firstName, amount: (opts.paidCents / 100).toFixed(2), invoiceNumber: inv.number, method: opts.method },
            });
          }
          activated = false; // don't tell the payer *they* were activated
          renewed = false;
        }
      }

      // Family add-ons billed on this invoice move with the account holder. One added with only a
      // mobile number is left alone until they have filled in their details (family-invite.service):
      // it is not on this invoice, and finishing is what bills and starts it.
      const familySubs = await prisma.membershipSubscription.findMany({
        where: { familyOfSubscriptionId: sub.id, billedToMemberId: inv.memberId, status: { in: ["PENDING", "ACTIVE", "CANCEL_SCHEDULED"] }, member: { setupRequiredAt: null } },
        select: { id: true, memberId: true, status: true, paidThroughDate: true, nextInvoiceDate: true, member: { select: { locationId: true, organizationId: true, firstName: true } } },
      });
      for (const f of familySubs) {
        const fData: Prisma.MembershipSubscriptionUpdateInput = {};
        const wasPending = f.status === "PENDING";
        if (wasPending) fData.status = "ACTIVE";
        if (!f.paidThroughDate || f.paidThroughDate < paidThrough) fData.paidThroughDate = paidThrough;
        if (!f.nextInvoiceDate || f.nextInvoiceDate <= periodStart) fData.nextInvoiceDate = paidThrough;
        await prisma.membershipSubscription.update({ where: { id: f.id }, data: fData });
        if (wasPending) await prisma.member.updateMany({ where: { id: f.memberId, status: "PENDING" }, data: { status: "ACTIVE" } });
        // A family member who joined on the signup form gets the welcome too, in place of "door access is active".
        const welcomed = wasPending && signup;
        void keepAlive(computeDesiredAccessState(f.memberId).then((d) => applyAccessState(f.memberId, d, { announce: !welcomed })).catch((e) => console.warn("[billing] family access sync failed", f.memberId, e)));
        if (wasPending) {
          await emitMemberEvent("membership.activated", {
            memberId: f.memberId,
            locationId: f.member.locationId,
            organizationId: f.member.organizationId,
            refs: { invoiceId: inv.id, subscriptionId: f.id },
            vars: { planName, firstName: f.member.firstName, amount: "0.00", invoiceNumber: inv.number, method: opts.method },
          });
        }
        if (welcomed) {
          // No receipt for them: the account holder paid, and the invoice is in the holder's email.
          void emitMemberEvent("member.welcome", {
            memberId: f.memberId,
            locationId: f.member.locationId,
            organizationId: f.member.organizationId,
            refs: { subscriptionId: f.id },
          });
        }
      }
    }
  }

  if (activated) {
    if (isGuestPlan(activatedPlan)) {
      // A guest pass (The Gilmore) makes a guest, not a member, unless they also hold a membership.
      await settleAfterGuestPassStarted(inv.memberId, opts.actorId);
    } else {
      // A guest whose monthly membership has just started is a member now.
      const from = activatedPlan?.productType === "RECURRING" ? ["PENDING", "VISITOR"] : ["PENDING"];
      await prisma.member.updateMany({ where: { id: inv.memberId, status: { in: from } }, data: { status: "ACTIVE" } });
    }
  }

  const welcomed = activated && signup;
  const desired = await computeDesiredAccessState(inv.memberId);
  void applyAccessState(inv.memberId, desired, { announce: !welcomed });

  void adminNotify({
    organizationId: inv.organizationId,
    locationId: inv.locationId,
    kind: "billing.payment-succeeded",
    severity: "INFO",
    title: `Payment received from ${inv.member.firstName} ${inv.member.lastName}`,
    body: `Invoice #${inv.number} — $${(opts.paidCents / 100).toFixed(2)} (${opts.method.toLowerCase()})`,
    link: adminRoutes.loc.billing.payments(await locationSlug(inv.locationId)),
    data: { invoiceId: inv.id },
  });

  const vars = {
    amount: (opts.paidCents / 100).toFixed(2),
    invoiceNumber: inv.number,
    method: opts.method,
    planName,
    firstName: inv.member.firstName,
  };
  await emitMemberEvent("payment.succeeded", {
    memberId: inv.memberId,
    locationId: inv.locationId,
    organizationId: inv.organizationId,
    refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined, chargeId: opts.chargeId ?? undefined },
    actorAdminId: opts.actorId ?? null,
    vars,
  });
  if (activated) {
    await emitMemberEvent("membership.activated", {
      memberId: inv.memberId,
      locationId: inv.locationId,
      organizationId: inv.organizationId,
      refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined },
      vars,
    });
  } else if (renewed) {
    await emitMemberEvent("membership.renewed", {
      memberId: inv.memberId,
      locationId: inv.locationId,
      organizationId: inv.organizationId,
      refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined },
      vars,
    });
  }

  if (welcomed) {
    void keepAlive(sendSignupWelcome(inv, { planName: welcomePlanName, receipt: opts.receipt !== false }));
  } else if (opts.receipt !== false) {
    void keepAlive(sendReceiptEmail(inv.id).catch(() => {}));
  }
  return loadInvoiceWithMember(invoiceId);
}

/**
 * The one email and one text a new member gets when their signup payment goes
 * through ("member.welcome"). The email carries the invoice they just paid, so
 * no separate receipt is sent. Nothing was charged (a free pass, a 100% promo):
 * the welcome goes out without a receipt, as no receipt was sent for those before.
 */
async function sendSignupWelcome(
  inv: { id: string; memberId: string; locationId: string; organizationId: string | null; subscriptionId: string | null },
  opts: { planName: string | null; receipt: boolean },
) {
  // A receipt that can't be built must not cost the member their welcome.
  const receipt = opts.receipt ? await signupReceiptBlock(inv.id).catch((e) => { console.warn("[billing] signup receipt block failed", inv.id, e); return ""; }) : "";
  await emitMemberEvent("member.welcome", {
    memberId: inv.memberId,
    locationId: inv.locationId,
    organizationId: inv.organizationId,
    refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined },
    vars: opts.planName ? { planName: opts.planName } : {},
    emailBlocks: receipt ? { receipt } : undefined,
  });
}

const slugCache = new Map<string, string>();
async function locationSlug(locationId: string): Promise<string> {
  const cached = slugCache.get(locationId);
  if (cached) return cached;
  const loc = await getPrisma().location.findUnique({ where: { id: locationId }, select: { slug: true } });
  const slug = loc?.slug ?? locationId;
  slugCache.set(locationId, slug);
  return slug;
}

/**
 * Record a failed attempt and schedule the next retry.
 *
 * Door access comes off straight away, for the member and anyone on their family
 * plan. The member is told once per invoice, by the first failure: that message
 * says the payment failed, door access has been removed and the card will be
 * retried. The retries that follow are silent.
 */
export async function onInvoiceChargeFailed(
  invoiceId: string,
  opts: { reason: string; chargeId?: string | null; actorId?: string | null },
) {
  const prisma = getPrisma();
  const inv = await loadInvoiceWithMember(invoiceId);
  const location = await prisma.location.findUnique({ where: { id: inv.locationId } });
  const { nextRetryAtFor } = await import("./dunning.service");
  const attemptCount = inv.attemptCount + 1;
  const nextRetryAt = location ? nextRetryAtFor(location, attemptCount) : null;

  await prisma.invoice.update({
    where: { id: invoiceId },
    data: {
      status: "PAST_DUE",
      attemptCount,
      lastFailureReason: opts.reason.slice(0, 500),
      nextRetryAt,
    },
  });

  void adminNotify({
    organizationId: inv.organizationId,
    locationId: inv.locationId,
    kind: "billing.payment-failed",
    severity: "ERROR",
    title: `Payment failed for ${inv.member.firstName} ${inv.member.lastName}`,
    body: `Invoice #${inv.number} — ${opts.reason}`,
    link: adminRoutes.loc.billing.invoiceDetail(await locationSlug(inv.locationId), inv.id),
    data: { invoiceId: inv.id, attemptCount },
  });

  // No separate "door access is off" message for the payer: the one below says so.
  await syncAccessForPayer(inv.memberId, { announce: false });

  await emitMemberEvent("payment.failed", {
    memberId: inv.memberId,
    locationId: inv.locationId,
    organizationId: inv.organizationId,
    refs: { invoiceId: inv.id, subscriptionId: inv.subscriptionId ?? undefined, chargeId: opts.chargeId ?? undefined },
    actorAdminId: opts.actorId ?? null,
    channels: await failedPaymentChannels(inv),
    vars: {
      amount: `$${(invoiceRemainingCents(inv) / 100).toFixed(2)}`,
      invoiceNumber: inv.number,
      reason: opts.reason,
      attempt: attemptCount,
      nextRetryAt: nextRetryAt?.toISOString() ?? null,
      payUrl: inv.payToken ? publicPayUrl(inv.payToken) : null,
      firstName: inv.member.firstName,
    },
  });
}

const SILENT = { email: false, sms: false } as const;

/**
 * Which of the "payment failed" messages go out for this failure. Both, the first
 * time this invoice fails; neither after that. Whoever asks first is the one that
 * sends it, so a retry and a staff charge at the same moment still send one.
 *
 * Someone whose first payment is declined on the signup form is looking at the
 * decline, and has no door access to lose or membership to cancel yet, so they get
 * the email (which has the link to try another card) and not the text.
 */
export async function failedPaymentChannels(inv: { id: string; description?: string | null }): Promise<{ email?: boolean; sms?: boolean } | undefined> {
  const first = (await getPrisma().invoice.updateMany({ where: { id: inv.id, failureNoticeAt: null }, data: { failureNoticeAt: new Date() } })).count > 0;
  if (!first) return SILENT;
  return isSignupInvoice(inv) ? { sms: false } : undefined;
}

// ---------------------------------------------------------------------------
// Charges
// ---------------------------------------------------------------------------

const SQUARE_MANUAL_ONLY = "Square is not connected for this location — collect this payment manually (cash/other).";

/**
 * The Square credentials that can charge a card on file, and the customer that
 * owns it there.
 *
 * A card belongs to one Square account. When we know which (`squareMerchantId`)
 * we charge through that account even if the invoice belongs to another location.
 * When it was never recorded we look the card up — the invoice's location first,
 * then every other connected account — and remember the answer. A card that no
 * connected account holds is left to fail at Square exactly as before, so it is
 * recorded as a declined payment and the member is asked for a new card.
 */
async function cardChargeRoute(
  homeLocationId: string,
  pm: { id: string; squareCardId: string | null; squareMerchantId: string | null; squareCustomerId: string | null },
  memberCustomerId: string | null,
): Promise<{ creds: SquareCreds; customerId: string | undefined; viaOtherAccount: boolean }> {
  let merchantId = pm.squareMerchantId;
  let customerId = pm.squareCustomerId;
  if (!merchantId && pm.squareCardId) {
    try {
      const found = await locateSquareCard(pm.squareCardId, homeLocationId);
      if (found?.account.merchantId) {
        merchantId = found.account.merchantId;
        customerId = customerId ?? found.card.customerId ?? null;
        await getPrisma().paymentMethod.update({ where: { id: pm.id }, data: { squareMerchantId: merchantId, squareCustomerId: customerId } });
      }
    } catch (e) {
      // Square can't be asked right now — charge through the invoice's location as before.
      console.warn(`[billing] could not look up which Square account holds card ${pm.id}`, e);
    }
  }
  const route = await getSquareCredsForAccount(homeLocationId, merchantId);
  if (!route.ok) throw new Error(route.reason === SQUARE_NOT_CONNECTED ? SQUARE_MANUAL_ONLY : route.reason);
  // The member's own customer id belongs to their home account: never send it to another one.
  return { creds: route.creds, viaOtherAccount: route.viaOtherAccount, customerId: customerId ?? (route.viaOtherAccount ? undefined : (memberCustomerId ?? undefined)) };
}

/**
 * What became of a charge attempt that never recorded an answer (the request died
 * while Square was working). Square is asked: if it took the money, the charge
 * is recorded and the invoice settled; if it has no payment, the attempt is
 * closed as failed. If Square cannot be asked, nothing is assumed.
 */
async function settleAbandonedAttempt(pending: Charge): Promise<"paid" | "failed" | "unknown"> {
  const prisma = getPrisma();
  if (!pending.invoiceId || !pending.locationId) return "unknown";
  try {
    const route = await getSquareCredsForAccount(pending.locationId, pending.squareMerchantId);
    if (!route.ok) return "unknown";
    const found = pending.squarePaymentId
      ? [await squareGetPayment(route.creds, pending.squarePaymentId)]
      : await squareFindPaymentsByReference(route.creds, {
          referenceId: pending.invoiceId,
          from: new Date(pending.createdAt.getTime() - 60_000),
          to: new Date(pending.createdAt.getTime() + ABANDONED_ATTEMPT_MS),
        });
    // Payments already recorded against another attempt are not this one's.
    const recorded = new Set(
      (await prisma.charge.findMany({ where: { squarePaymentId: { in: found.map((f) => f.id) }, id: { not: pending.id } }, select: { squarePaymentId: true } })).map((c) => c.squarePaymentId),
    );
    const mine = found.filter((f) => !recorded.has(f.id) && f.amountCents === pending.amountCents);
    const taken = mine.find((f) => f.status === "COMPLETED" || f.status === "APPROVED");
    if (taken) {
      const done = await prisma.charge.updateMany({ where: { id: pending.id, status: "PENDING" }, data: { status: "SUCCEEDED", squarePaymentId: taken.id, failureReason: null } });
      if (done.count === 1) {
        void audit({ organizationId: pending.organizationId, action: "billing.charge", entityType: "Charge", entityId: pending.id, metadata: { recovered: true, squarePaymentId: taken.id, note: "attempt never recorded an answer; Square had taken the payment" } });
        await onInvoicePaid(pending.invoiceId, { paidCents: pending.amountCents, method: "CARD", chargeId: pending.id });
      }
      return "paid";
    }
    if (mine.some((f) => f.status === "PENDING")) return "unknown"; // Square is still working on it
    await prisma.charge.updateMany({ where: { id: pending.id, status: "PENDING" }, data: { status: "FAILED", failureReason: "The attempt never finished and Square has no payment for it" } });
    return "failed";
  } catch (e) {
    console.warn("[billing] could not find out what became of charge attempt", pending.id, e);
    return "unknown";
  }
}

const CHARGE_ATTEMPT_HOOKS: AttemptHooks = {
  settleAbandoned: settleAbandonedAttempt,
  // A successful charge covers the invoice but the invoice was never marked paid (the request died in
  // between). Settle it now; a charge from the last two minutes is still being settled by its own request.
  onAlreadyCollected: async (charge) => {
    if (!charge.invoiceId || Date.now() - charge.updatedAt.getTime() < 120_000) return;
    await onInvoicePaid(charge.invoiceId, { paidCents: charge.amountCents, method: "CARD", chargeId: charge.id });
  },
};

export type RunChargeInput = {
  invoiceId: string;
  paymentMethodId: string;
  /** Optional override of amount; default = invoice remaining */
  amountCents?: number;
  note?: string;
  actorId?: string;
  /**
   * The payer is at a checkout and sees a decline on screen (website reservation).
   * A failed attempt is still recorded, but it doesn't start dunning, mark the
   * invoice past due or send "payment failed" notices — the caller voids the
   * invoice or asks for another card.
   */
  interactive?: boolean;
};

/**
 * Run a charge against a member's card on file.
 * Persists a Charge row with the result of the Square call.
 *
 * Idempotency key: invoiceId + attempt count. Only one attempt per invoice can be
 * in flight at a time, so two requests can never both send a payment to Square.
 */
export async function runCharge(input: RunChargeInput) {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({
    where: { id: input.invoiceId },
    include: { member: { select: { id: true, firstName: true, lastName: true, email: true, organizationId: true, locationId: true, squareCustomerId: true } } },
  });
  if (!inv) throw new Error("Invoice not found");
  if ((PAID_STATUSES as readonly string[]).includes(inv.status)) throw new Error("Invoice already paid");
  if (inv.status === "CANCELLED") throw new Error("Invoice was written off");

  const pm = await prisma.paymentMethod.findUnique({ where: { id: input.paymentMethodId } });
  if (!pm || !pm.squareCardId) throw new Error("Payment method not found or has no Square card token");
  if (pm.memberId !== inv.memberId) throw new Error("Payment method belongs to a different member");
  if (pm.status === "EXPIRED") throw new Error("Card on file has expired");

  const amountCents = input.amountCents ?? invoiceRemainingCents(inv);
  if (amountCents <= 0) throw new Error("Nothing to charge");

  // The card's own Square account, which is not always the invoice's location.
  const { creds: square, customerId, viaOtherAccount } = await cardChargeRoute(inv.locationId, pm, inv.member.squareCustomerId);

  // Hold the invoice: only one charge at a time may go to Square for it (see charge-attempt.service).
  const charge = await openChargeAttempt(
    {
      invoiceId: inv.id,
      memberId: inv.memberId,
      subscriptionId: inv.subscriptionId,
      paymentMethodId: pm.id,
      organizationId: inv.organizationId,
      locationId: inv.locationId,
      squareMerchantId: square.merchantId,
      amountCents,
    },
    CHARGE_ATTEMPT_HOOKS,
  );
  const idempotencyKey = charge.idempotencyKey!;

  try {
    const result = await squareCreatePayment(square, {
      amountCents,
      sourceId: pm.squareCardId,
      customerId,
      idempotencyKey,
      note: input.note ?? `Invoice #${inv.number}`,
      referenceId: inv.id,
    });

    const succeeded = result.status === "COMPLETED" || result.status === "APPROVED";
    const updated = await prisma.charge.update({
      where: { id: charge.id },
      data: {
        squarePaymentId: result.id,
        status: succeeded ? "SUCCEEDED" : result.status,
        failureReason: succeeded ? null : `Square status ${result.status}`,
      },
    });

    void audit({
      organizationId: inv.organizationId,
      actorId: input.actorId,
      action: "billing.charge",
      entityType: "Charge",
      entityId: charge.id,
      after: updated,
      metadata: viaOtherAccount ? { viaOtherSquareAccount: square.merchantId } : undefined,
    });

    if (succeeded) {
      if (pm.status === "FAILING") await prisma.paymentMethod.update({ where: { id: pm.id }, data: { status: "ACTIVE" } });
      await onInvoicePaid(inv.id, { paidCents: amountCents, method: "CARD", chargeId: charge.id, actorId: input.actorId });
    } else if (input.interactive) {
      throw new InteractiveChargeDeclined(`The card was not approved (${result.status}).`);
    } else {
      await onInvoiceChargeFailed(inv.id, { reason: `Square status ${result.status}`, chargeId: charge.id, actorId: input.actorId });
    }

    return updated;
  } catch (err: unknown) {
    if (err instanceof InteractiveChargeDeclined) throw err;
    const reason = squareFailureReason(err);
    await prisma.charge.update({
      where: { id: charge.id },
      data: { status: "FAILED", failureReason: reason.slice(0, 500) },
    });
    await prisma.paymentMethod.update({ where: { id: pm.id }, data: { status: "FAILING" } }).catch(() => {});
    void audit({
      organizationId: inv.organizationId,
      actorId: input.actorId,
      action: "billing.charge",
      entityType: "Charge",
      entityId: charge.id,
      metadata: { failed: true, error: reason },
    });
    if (input.interactive) throw new InteractiveChargeDeclined(reason);
    await onInvoiceChargeFailed(inv.id, { reason, chargeId: charge.id, actorId: input.actorId });
    throw err instanceof Error ? err : new Error(reason);
  }
}

/** A decline the payer sees at the checkout (see RunChargeInput.interactive). The message is safe to show. */
export class InteractiveChargeDeclined extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InteractiveChargeDeclined";
  }
}

/**
 * The card an automatic charge or a "retry" uses: one Square can charge, the default
 * first, then the newest. One rule, shared by the charge and by the screens that say
 * which card a retry will use, so the two cannot disagree.
 */
const CHARGEABLE_CARD = { status: { not: "EXPIRED" }, squareCardId: { not: null } } satisfies Prisma.PaymentMethodWhereInput;
const CHARGEABLE_CARD_ORDER = [{ isDefault: "desc" }, { createdAt: "desc" }] satisfies Prisma.PaymentMethodOrderByWithRelationInput[];

/** Charge the member's default card (used by cron + "retry" actions). */
export async function chargeInvoiceWithDefaultCard(invoiceId: string, actorId?: string) {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { memberId: true } });
  if (!inv) throw new Error("Invoice not found");
  const pm = await prisma.paymentMethod.findFirst({ where: { memberId: inv.memberId, ...CHARGEABLE_CARD }, orderBy: CHARGEABLE_CARD_ORDER });
  if (!pm) throw new Error("No card on file");
  return runCharge({ invoiceId, paymentMethodId: pm.id, actorId });
}

/** The card `chargeInvoiceWithDefaultCard` would charge for this member, or null when they have none that can be charged. */
export async function retryCardForMember(memberId: string): Promise<{ id: string; brand: string | null; last4: string | null } | null> {
  return getPrisma().paymentMethod.findFirst({ where: { memberId, ...CHARGEABLE_CARD }, orderBy: CHARGEABLE_CARD_ORDER, select: { id: true, brand: true, last4: true } });
}

/** For each member, the card `chargeInvoiceWithDefaultCard` would charge. Members with no chargeable card are left out. */
export async function retryCardsForMembers(memberIds: string[]): Promise<Map<string, { brand: string | null; last4: string | null }>> {
  const ids = [...new Set(memberIds)];
  const out = new Map<string, { brand: string | null; last4: string | null }>();
  if (ids.length === 0) return out;
  const cards = await getPrisma().paymentMethod.findMany({
    where: { memberId: { in: ids }, ...CHARGEABLE_CARD },
    orderBy: CHARGEABLE_CARD_ORDER,
    select: { memberId: true, brand: true, last4: true },
  });
  // Sorted best first, so the first card seen for a member is the one that gets charged.
  for (const c of cards) if (!out.has(c.memberId)) out.set(c.memberId, { brand: c.brand, last4: c.last4 });
  return out;
}

/**
 * Charge a one-time Web Payments SDK nonce (hosted pay page, day pass, signup
 * without vaulting). Does NOT store a card.
 */
export async function chargeInvoiceWithSource(input: {
  invoiceId: string;
  sourceId: string;
  verificationToken?: string | null;
  buyerEmail?: string | null;
  actorId?: string | null;
  note?: string;
  /** See RunChargeInput.interactive. */
  interactive?: boolean;
}) {
  const prisma = getPrisma();
  const inv = await loadInvoiceWithMember(input.invoiceId);
  const square = await requireSquare(inv.locationId, "Online payments are not available right now.");
  if ((PAID_STATUSES as readonly string[]).includes(inv.status)) throw new Error("Invoice already paid");
  if (inv.status === "CANCELLED") throw new Error("Invoice was cancelled");
  const amountCents = invoiceRemainingCents(inv);
  if (amountCents <= 0) throw new Error("Nothing to charge");

  const charge = await openChargeAttempt(
    {
      invoiceId: inv.id,
      memberId: inv.memberId,
      subscriptionId: inv.subscriptionId,
      organizationId: inv.organizationId,
      locationId: inv.locationId,
      squareMerchantId: square.merchantId,
      amountCents,
    },
    CHARGE_ATTEMPT_HOOKS,
  );
  const idempotencyKey = charge.idempotencyKey!;

  try {
    const result = await squareCreatePayment(square, {
      amountCents,
      sourceId: input.sourceId,
      idempotencyKey,
      verificationToken: input.verificationToken,
      buyerEmailAddress: input.buyerEmail ?? inv.member.email,
      note: input.note ?? `Invoice #${inv.number}`,
      referenceId: inv.id,
    });
    const succeeded = result.status === "COMPLETED" || result.status === "APPROVED";
    const updated = await prisma.charge.update({
      where: { id: charge.id },
      data: { squarePaymentId: result.id, status: succeeded ? "SUCCEEDED" : result.status },
    });
    void audit({ organizationId: inv.organizationId, actorId: input.actorId ?? undefined, action: "billing.charge", entityType: "Charge", entityId: charge.id, after: updated, metadata: { source: "nonce" } });
    if (succeeded) {
      await onInvoicePaid(inv.id, { paidCents: amountCents, method: "CARD", chargeId: charge.id, actorId: input.actorId });
    } else if (input.interactive) {
      throw new InteractiveChargeDeclined(`The card was not approved (${result.status}).`);
    } else {
      await onInvoiceChargeFailed(inv.id, { reason: `Square status ${result.status}`, chargeId: charge.id, actorId: input.actorId });
    }
    return { charge: updated, succeeded, receiptUrl: result.receiptUrl ?? null, card: { brand: result.cardBrand ?? null, last4: result.last4 ?? null } };
  } catch (err: unknown) {
    if (err instanceof InteractiveChargeDeclined) throw err;
    const reason = squareFailureReason(err);
    await prisma.charge.update({ where: { id: charge.id }, data: { status: "FAILED", failureReason: reason.slice(0, 500) } });
    if (input.interactive) throw new InteractiveChargeDeclined(reason);
    await onInvoiceChargeFailed(inv.id, { reason, chargeId: charge.id, actorId: input.actorId });
    throw err instanceof Error ? err : new Error(reason);
  }
}

/**
 * True for the first invoice of a membership that renews, bought on the signup form. Paying it
 * with a card entered by hand (the second try at signup, or the emailed pay link) keeps that card,
 * because the renewals need one. The pay page says so before the card is entered.
 */
export function keepsCardWhenPaid(inv: { description?: string | null; subscription?: { billingCadence?: string | null; plan?: { productType?: string | null } | null } | null }): boolean {
  return isSignupInvoice(inv) && inv.subscription != null && isRecurringMembership(inv.subscription.billingCadence, inv.subscription.plan?.productType);
}

/**
 * A new member has just paid their first invoice with a card entered by hand. Keep that card on
 * file and make it the one their renewals are charged to, as it would have been had the payment
 * on the signup form gone through first time.
 *
 * The card is saved from the payment Square has just taken, so nothing is charged again and the
 * member does not enter it twice. The payment stands whatever happens here: when the card cannot
 * be saved, the team is told so they can ask the member for one before the first renewal.
 */
export async function keepCardFromSignupPayment(input: { invoiceId: string; squarePaymentId: string | null; card?: { brand: string | null; last4: string | null } | null }): Promise<"saved" | "already-on-file" | "not-needed" | "failed"> {
  const prisma = getPrisma();
  const inv = await prisma.invoice.findUnique({
    where: { id: input.invoiceId },
    select: {
      id: true, number: true, description: true, locationId: true, organizationId: true,
      subscription: { select: { billingCadence: true, plan: { select: { productType: true } } } },
      member: { select: { id: true, firstName: true, lastName: true, locationId: true } },
    },
  });
  if (!inv || !keepsCardWhenPaid(inv)) return "not-needed";
  const name = `${inv.member.firstName} ${inv.member.lastName}`.trim();
  try {
    // A member whose record lives at another club has a separate card vault: nothing to save here.
    if (!input.squarePaymentId || inv.member.locationId !== inv.locationId) throw new Error("The payment was taken in a different Square account from the member's.");
    // The same card may already be on file (it was saved, then declined, then went through on the second try).
    const same = input.card?.last4
      ? await prisma.paymentMethod.findFirst({ where: { memberId: inv.member.id, last4: input.card.last4, ...(input.card.brand ? { brand: input.card.brand } : {}), ...validCardWhere() }, select: { id: true, isDefault: true } })
      : null;
    if (same) {
      if (!same.isDefault) await setDefaultPaymentMethod(inv.member.id, same.id);
      return "already-on-file";
    }
    // collectOpenInvoices: false — the invoice was paid a moment ago; nothing else is swept onto the new card.
    await vaultCard({ memberId: inv.member.id, sourceId: input.squarePaymentId, setDefault: true, source: "signup", collectOpenInvoices: false });
    return "saved";
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.warn("[billing] could not keep the card from a signup payment", inv.id, reason);
    void adminNotify({
      organizationId: inv.organizationId,
      locationId: inv.locationId,
      kind: "billing.card-not-saved",
      severity: "WARN",
      title: `${name} joined and paid, but their card was not saved`,
      body: `Invoice #${inv.number} is paid. The card could not be kept on file (${reason}), so there is nothing to charge when the membership renews. Ask them to add a card, or add it on their Payments tab.`,
      link: adminRoutes.loc.members.detailTab(await locationSlug(inv.locationId), inv.member.id, "payments"),
      data: { invoiceId: inv.id, memberId: inv.member.id },
    });
    return "failed";
  }
}

export type ManualPaymentMethod = "CASH" | "CHECK" | "OTHER" | "CREDIT";

/**
 * Record an offline payment (cash/check/other) or apply account credit.
 * Creates a SUCCEEDED Charge row without a Square id so it shows in the ledger.
 */
export async function markInvoicePaidManually(input: {
  invoiceId: string;
  method: ManualPaymentMethod;
  amountCents?: number;
  note?: string;
  actorId?: string;
}) {
  const prisma = getPrisma();
  const inv = await loadInvoiceWithMember(input.invoiceId);
  if ((PAID_STATUSES as readonly string[]).includes(inv.status)) throw new Error("Invoice already paid");
  if (inv.status === "CANCELLED") throw new Error("Invoice was written off");

  // Manual/cash payment should not carry a card surcharge
  let amountCents = input.amountCents ?? invoiceRemainingCents(inv);
  if (input.amountCents == null && inv.surchargeCents > 0 && input.method !== "CREDIT") {
    await prisma.invoice.update({ where: { id: inv.id }, data: { surchargeCents: 0, totalCents: inv.totalCents - inv.surchargeCents } });
    amountCents -= inv.surchargeCents;
  }
  if (amountCents <= 0) throw new Error("Nothing to record");

  if (input.method === "CREDIT") {
    const balance = await getCreditBalanceCents(inv.memberId);
    if (balance < amountCents) throw new Error(`Insufficient credit (balance $${(balance / 100).toFixed(2)})`);
    await addCredit({ memberId: inv.memberId, amountCents: -amountCents, type: "ADJUSTMENT", reason: `Applied to invoice #${inv.number}`, actorId: input.actorId });
  }

  const attemptCount = await prisma.charge.count({ where: { invoiceId: inv.id } });
  const charge = await prisma.charge.create({
    data: {
      invoiceId: inv.id,
      memberId: inv.memberId,
      subscriptionId: inv.subscriptionId,
      organizationId: inv.organizationId,
      locationId: inv.locationId,
      amountCents,
      status: "SUCCEEDED",
      idempotencyKey: `manual_${inv.id}_${attemptCount + 1}`,
      attempt: attemptCount + 1,
      failureReason: null,
    },
  });
  void audit({
    organizationId: inv.organizationId,
    actorId: input.actorId,
    action: "billing.charge",
    entityType: "Charge",
    entityId: charge.id,
    after: charge,
    metadata: { manual: true, method: input.method, note: input.note },
  });
  if (input.note) {
    await prisma.invoice.update({
      where: { id: inv.id },
      data: { adminNotes: [inv.adminNotes, `[${input.method}] ${input.note}`].filter(Boolean).join("\n") },
    });
  }
  await onInvoicePaid(inv.id, { paidCents: amountCents, method: input.method, chargeId: charge.id, actorId: input.actorId });
  return charge;
}

export async function writeOffInvoice(invoiceId: string, opts: { reason?: string; actorId?: string; /** The caller recomputes door access once itself (batch write-offs). */ skipAccessSync?: boolean }) {
  const prisma = getPrisma();
  const inv = await loadInvoiceWithMember(invoiceId);
  if ((PAID_STATUSES as readonly string[]).includes(inv.status)) throw new Error("Paid invoices cannot be written off — refund instead");
  const after = await prisma.invoice.update({
    where: { id: invoiceId },
    data: {
      status: "CANCELLED",
      nextRetryAt: null,
      adminNotes: [inv.adminNotes, `Written off${opts.reason ? `: ${opts.reason}` : ""}`].filter(Boolean).join("\n"),
    },
  });
  void audit({
    organizationId: inv.organizationId,
    actorId: opts.actorId,
    action: "billing.write-off",
    entityType: "Invoice",
    entityId: invoiceId,
    before: { status: inv.status },
    after: { status: "CANCELLED" },
    metadata: { reason: opts.reason },
  });
  if (!opts.skipAccessSync) {
    const desired = await computeDesiredAccessState(inv.memberId);
    void applyAccessState(inv.memberId, desired);
  }
  return after;
}

// ---------------------------------------------------------------------------
// Cancelled members owe nothing further
// ---------------------------------------------------------------------------

/**
 * Fees raised because the member cancelled (the promotional early-cancellation
 * fee, or a cancellation fee staff added while cancelling). They are charged for
 * leaving, so cancelling does not clear them.
 */
export const EARLY_CANCEL_FEE_PREFIX = "Early cancellation — ";
export const CANCELLATION_FEE_PREFIX = "Cancellation fee — ";

export type ClearedInvoices = { count: number; totalCents: number; invoiceIds: string[] };

function openInvoicesToClearWhere(scope: { memberId: string; subscriptionId?: string | null }): Prisma.InvoiceWhereInput {
  return {
    memberId: scope.memberId,
    ...(scope.subscriptionId ? { subscriptionId: scope.subscriptionId } : {}),
    status: { in: [...OPEN_STATUSES] },
    // `description` is nullable, and NOT(startsWith) alone would drop the null rows.
    OR: [{ description: null }, { NOT: [{ description: { startsWith: EARLY_CANCEL_FEE_PREFIX } }, { description: { startsWith: CANCELLATION_FEE_PREFIX } }] }],
  };
}

/** What `clearOpenInvoicesOnCancel` would void, without changing anything. */
export async function previewOpenInvoicesToClear(scope: { memberId: string; subscriptionId?: string | null }): Promise<{ count: number; totalCents: number }> {
  const rows = await getPrisma().invoice.findMany({ where: openInvoicesToClearWhere(scope), select: { totalCents: true, refundedCents: true } });
  return { count: rows.length, totalCents: rows.reduce((sum, r) => sum + invoiceRemainingCents(r), 0) };
}

/**
 * We do not collect from members who cancel. Voids every unpaid invoice
 * (scheduled, past due, failed) on the member's account — or, with
 * `subscriptionId`, only the ones for that membership, for a member who keeps
 * another membership. The invoices stay on record as Cancelled with the reason
 * in their notes; paid invoices and cancellation fees are left alone.
 */
export async function clearOpenInvoicesOnCancel(input: { memberId: string; subscriptionId?: string | null; reason: string; actorId?: string }): Promise<ClearedInvoices> {
  const prisma = getPrisma();
  const open = await prisma.invoice.findMany({
    where: openInvoicesToClearWhere(input),
    orderBy: { dueDate: "asc" },
    select: { id: true, totalCents: true, refundedCents: true },
  });
  const cleared: ClearedInvoices = { count: 0, totalCents: 0, invoiceIds: [] };
  for (const inv of open) {
    try {
      await writeOffInvoice(inv.id, { reason: input.reason, actorId: input.actorId, skipAccessSync: true });
      cleared.count++;
      cleared.totalCents += invoiceRemainingCents(inv);
      cleared.invoiceIds.push(inv.id);
    } catch (e) {
      console.warn("[billing] could not clear invoice for cancelled member", inv.id, e);
    }
  }
  if (cleared.count > 0) {
    const desired = await computeDesiredAccessState(input.memberId);
    void applyAccessState(input.memberId, desired);
  }
  return cleared;
}

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

export type RefundInput = {
  chargeId: string;
  amountCents: number;
  reason?: string;
  actorId?: string;
  /** Issue as account credit instead of back to the card. */
  asCredit?: boolean;
};

export async function refundCharge(input: RefundInput) {
  const prisma = getPrisma();
  const charge = await prisma.charge.findUnique({
    where: { id: input.chargeId },
    include: { invoice: true, member: true, refunds: true },
  });
  if (!charge) throw new Error("Charge not found");
  if (charge.status !== "SUCCEEDED" && charge.status !== "PARTIALLY_REFUNDED") throw new Error("Only successful charges can be refunded");

  const alreadyRefunded = charge.refunds.reduce((s, r) => s + r.amountCents, 0);
  if (input.amountCents <= 0 || input.amountCents > charge.amountCents - alreadyRefunded) {
    throw new Error("Invalid refund amount");
  }

  // What the invoice has collected so far across all its charges, less refunds already given.
  const collectedNetBefore = charge.invoiceId
    ? (await prisma.charge.findMany({ where: { invoiceId: charge.invoiceId, status: { in: ["SUCCEEDED", "PARTIALLY_REFUNDED"] } }, select: { amountCents: true, refunds: { select: { amountCents: true, status: true } } } }))
        .reduce((s, c) => s + c.amountCents - c.refunds.filter((r) => r.status !== "FAILED" && r.status !== "REJECTED").reduce((x, r) => x + r.amountCents, 0), 0)
    : 0;

  // A payment GymDesk took is a payment in the club's Square account. Find it there
  // first, so the money goes back to the card instead of the refund being a record only.
  if (!input.asCredit && takenByGymDesk(charge)) {
    const link = await linkGymDeskCharge(charge, input.amountCents, input.actorId);
    charge.squarePaymentId = link.squarePaymentId;
    charge.squareMerchantId = link.squareMerchantId;
  }

  let squareRefundId: string | null = null;
  let status = "COMPLETED";
  if (input.asCredit) {
    await addCredit({ memberId: charge.memberId!, amountCents: input.amountCents, type: "REFUND_AS_CREDIT", reason: input.reason ?? `Refund of charge ${charge.id}`, actorId: input.actorId });
  } else if (charge.squarePaymentId) {
    // A refund goes back through the account that took the payment.
    const route = charge.locationId ? await getSquareCredsForAccount(charge.locationId, charge.squareMerchantId) : null;
    if (!route?.ok) throw new Error("Square is not connected for this location — issue the refund as account credit or record it manually");
    const square = route.creds;
    const idempotencyKey = `refund_${charge.id}_${alreadyRefunded + input.amountCents}`;
    const sq = await squareCreateRefund(square, {
      paymentId: charge.squarePaymentId,
      amountCents: input.amountCents,
      idempotencyKey,
      reason: input.reason,
    });
    squareRefundId = sq.id;
    status = sq.status;
  } else {
    status = "MANUAL"; // cash/other charge — refund recorded offline
  }

  const refund = await prisma.refund.create({
    data: {
      chargeId: charge.id,
      invoiceId: charge.invoiceId,
      amountCents: input.amountCents,
      reason: input.reason ?? null,
      squareRefundId,
      status,
      refundedById: input.actorId ?? null,
    },
  });

  const totalRefundedOnCharge = alreadyRefunded + input.amountCents;
  await prisma.charge.update({
    where: { id: charge.id },
    data: { status: totalRefundedOnCharge >= charge.amountCents ? "REFUNDED" : "PARTIALLY_REFUNDED" },
  });

  // An invoice collected twice and refunded once is paid, not refunded: only what is given
  // back beyond the extra payment comes off the invoice (see lib/refund-accounting).
  const offInvoice = charge.invoice
    ? refundCentsOffInvoice({ refundCents: input.amountCents, invoiceTotalCents: charge.invoice.totalCents, invoiceRefundedCents: charge.invoice.refundedCents, collectedNetCents: collectedNetBefore })
    : 0;
  if (charge.invoice && offInvoice > 0) {
    const totalRefunded = charge.invoice.refundedCents + offInvoice;
    await prisma.invoice.update({
      where: { id: charge.invoice.id },
      data: {
        refundedCents: totalRefunded,
        status: totalRefunded >= charge.invoice.totalCents ? "REFUNDED" : "PARTIALLY_REFUNDED",
      },
    });
  }

  void audit({
    organizationId: charge.organizationId,
    actorId: input.actorId,
    action: "billing.refund",
    entityType: "Refund",
    entityId: refund.id,
    after: refund,
    metadata: { chargeId: charge.id, asCredit: !!input.asCredit },
  });

  void adminNotify({
    organizationId: charge.organizationId,
    locationId: charge.locationId,
    kind: "billing.refund-issued",
    severity: "WARN",
    title: `Refund issued ($${(input.amountCents / 100).toFixed(2)})`,
    body: `Member: ${charge.member?.firstName ?? "?"} ${charge.member?.lastName ?? ""}. Reason: ${input.reason ?? "—"}`,
    link: charge.locationId ? adminRoutes.loc.billing.payments(await locationSlug(charge.locationId)) : undefined,
    data: { refundId: refund.id, chargeId: charge.id },
  });

  if (charge.memberId) {
    await emitMemberEvent("payment.refunded", {
      memberId: charge.memberId,
      locationId: charge.locationId,
      organizationId: charge.organizationId,
      refs: { invoiceId: charge.invoiceId ?? undefined, chargeId: charge.id },
      actorAdminId: input.actorId ?? null,
      vars: { amount: (input.amountCents / 100).toFixed(2), reason: input.reason ?? null, invoiceNumber: charge.invoice?.number ?? null, asCredit: input.asCredit ? 1 : 0 },
    });
  }

  return refund;
}

// ---------------------------------------------------------------------------
// Account credit ledger
// ---------------------------------------------------------------------------

/**
 * Add credit to member. amountCents is positive for additions; pass negative
 * to record a spend.
 */
export async function addCredit(opts: {
  memberId: string;
  amountCents: number;
  type: "REFERRAL" | "COMP" | "REFUND_AS_CREDIT" | "ADJUSTMENT";
  reason?: string;
  actorId?: string;
}) {
  const prisma = getPrisma();
  const credit = await prisma.memberCredit.create({
    data: {
      memberId: opts.memberId,
      amountCents: opts.amountCents,
      type: opts.type,
      reason: opts.reason ?? null,
      createdById: opts.actorId ?? null,
    },
  });
  void audit({
    actorId: opts.actorId,
    action: opts.amountCents >= 0 ? "billing.credit-add" : "billing.credit-spend",
    entityType: "MemberCredit",
    entityId: credit.id,
    after: credit,
  });
  return credit;
}

export async function getCreditBalanceCents(memberId: string): Promise<number> {
  const prisma = getPrisma();
  const credits = await prisma.memberCredit.aggregate({
    where: { memberId },
    _sum: { amountCents: true },
  });
  return credits._sum.amountCents ?? 0;
}

// ---------------------------------------------------------------------------
// Payment methods (Square cards on file)
// ---------------------------------------------------------------------------

export async function listPaymentMethods(memberId: string) {
  return getPrisma().paymentMethod.findMany({ where: { memberId }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] });
}

export async function setDefaultPaymentMethod(memberId: string, paymentMethodId: string, actorId?: string) {
  const prisma = getPrisma();
  await prisma.$transaction([
    prisma.paymentMethod.updateMany({ where: { memberId }, data: { isDefault: false } }),
    prisma.paymentMethod.update({ where: { id: paymentMethodId }, data: { isDefault: true } }),
  ]);
  void audit({
    actorId,
    action: "billing.payment-method-default",
    entityType: "PaymentMethod",
    entityId: paymentMethodId,
  });
}

/** Create the Square customer for a member if we don't have one yet. */
export async function ensureSquareCustomer(memberId: string): Promise<string> {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId } });
  if (!member) throw new Error("Member not found");
  if (member.squareCustomerId) return member.squareCustomerId;
  const square = await requireSquare(member.locationId);
  const customer = await squareCreateCustomer(square, {
    emailAddress: member.email,
    givenName: member.firstName,
    familyName: member.lastName,
    phoneNumber: member.phone || undefined,
    referenceId: member.id,
  });
  await prisma.member.update({ where: { id: memberId }, data: { squareCustomerId: customer.id } });
  return customer.id;
}

/**
 * Should saving a new default card immediately charge the member's overdue invoices?
 *
 * Normally yes, unless the caller said no. While the migration freeze is on, the
 * overdue invoices in the console are copies of ones GymDesk is still collecting,
 * so charging them here would bill the member twice: then it only happens when
 * the caller asked for it outright (staff ticking "charge the overdue balance").
 */
export function shouldCollectOnCardSave(requested: boolean | undefined, migrationFrozen: boolean): boolean {
  if (requested !== undefined) return requested;
  return !migrationFrozen;
}

/**
 * Vault a tokenized card as a PaymentMethod on the member (admin, portal, signup).
 * The first card (or `setDefault`) becomes the default.
 */
export async function vaultCard(input: {
  memberId: string;
  sourceId: string;
  verificationToken?: string | null;
  setDefault?: boolean;
  actorId?: string | null;
  source?: "admin" | "portal" | "signup";
  /**
   * When the card becomes the default, charge the member's overdue invoices to it
   * straight away. On by default (a member adding a card is fixing a declined
   * payment); staff adding a card for a member choose explicitly. While the
   * migration freeze is on the default is off — see `shouldCollectOnCardSave`.
   */
  collectOpenInvoices?: boolean;
}) {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: input.memberId }, select: { firstName: true, lastName: true, organizationId: true, locationId: true } });
  if (!member) throw new Error("Member not found");
  const square = await requireSquare(member.locationId);
  const customerId = await ensureSquareCustomer(input.memberId);
  const card = await squareCreateCardOnFile(square, {
    customerId,
    sourceId: input.sourceId,
    verificationToken: input.verificationToken,
    // Square caps idempotency_key at 45 chars — a bare UUID (36) is enough.
    idempotencyKey: crypto.randomUUID(),
    cardholderName: member ? `${member.firstName} ${member.lastName}` : null,
    referenceId: input.memberId,
  });

  const existingCount = await prisma.paymentMethod.count({ where: { memberId: input.memberId, status: { not: "EXPIRED" } } });
  const makeDefault = input.setDefault ?? existingCount === 0;

  const pm = await prisma.paymentMethod.upsert({
    where: { squareCardId: card.id },
    create: {
      memberId: input.memberId,
      squareCardId: card.id,
      // The account the card was just saved into, and its owner there.
      squareMerchantId: card.merchantId ?? square.merchantId,
      squareCustomerId: customerId,
      source: "CARD",
      brand: card.brand,
      last4: card.last4,
      expMonth: card.expMonth,
      expYear: card.expYear,
      isDefault: false,
      status: "ACTIVE",
    },
    update: { squareMerchantId: card.merchantId ?? square.merchantId, squareCustomerId: customerId, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear, status: "ACTIVE" },
  });
  if (makeDefault) await setDefaultPaymentMethod(input.memberId, pm.id, input.actorId ?? undefined);
  // Tidying up must never undo a card that was just saved.
  await removeExpiredCards(input.memberId, pm.id, input.actorId).catch((e) => console.warn("[billing] clearing expired cards failed", e));

  // A fresh default card is the member fixing a declined payment — collect right away
  // instead of waiting for the next dunning retry (which may already be exhausted).
  if (makeDefault && shouldCollectOnCardSave(input.collectOpenInvoices, isMigrationFrozen())) {
    void keepAlive(retryOpenInvoicesForMember(input.memberId, input.actorId ?? undefined).catch((e) => console.warn("[billing] retry after card add failed", e)));
  }

  void audit({
    organizationId: member?.organizationId ?? null,
    actorId: input.actorId ?? undefined,
    action: "billing.payment-method-add",
    entityType: "PaymentMethod",
    entityId: pm.id,
    after: { brand: pm.brand, last4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear, isDefault: makeDefault },
    metadata: { source: input.source ?? "admin" },
  });
  return prisma.paymentMethod.findUniqueOrThrow({ where: { id: pm.id } });
}

/**
 * Try the default card on every open invoice the member owes (oldest first).
 * Stops at the first decline so one bad card doesn't burn through the whole
 * retry budget. Returns the number of invoices recovered.
 */
export async function retryOpenInvoicesForMember(memberId: string, actorId?: string): Promise<{ attempted: number; recovered: number }> {
  const prisma = getPrisma();
  const open = await prisma.invoice.findMany({
    where: { memberId, status: { in: [...OPEN_STATUSES] }, totalCents: { gt: 0 }, dueDate: { lte: new Date() } },
    orderBy: { dueDate: "asc" },
    select: { id: true },
  });
  let attempted = 0;
  let recovered = 0;
  for (const inv of open) {
    attempted++;
    try {
      await chargeInvoiceWithDefaultCard(inv.id, actorId);
      recovered++;
    } catch {
      break;
    }
  }
  return { attempted, recovered };
}

/** Thrown when removing a card would leave the member with no card that can be charged. */
export class LastCardError extends Error {
  constructor() {
    super(LAST_CARD_MESSAGE);
    this.name = "LastCardError";
  }
}

type CardReader = Pick<Prisma.TransactionClient, "membershipSubscription" | "invoice">;

/**
 * Whether this person has to keep a card on file: they have a membership or pass that has not
 * ended (their own, or a family member's that is billed to them), or an invoice that is not paid.
 * Someone with neither (a former member, a past visitor) has nothing left to charge, so staff may
 * remove their last card when they ask for it to be deleted.
 */
export async function mustKeepCard(memberId: string, db: CardReader = getPrisma()): Promise<boolean> {
  const [memberships, unpaid] = await Promise.all([
    db.membershipSubscription.count({ where: { status: { not: "CANCELLED" }, OR: [{ memberId }, { billedToMemberId: memberId }] } }),
    db.invoice.count({ where: { memberId, status: { in: [...OPEN_STATUSES] }, totalCents: { gt: 0 } } }),
  ]);
  return memberships > 0 || unpaid > 0;
}

/** Take a card off Square (best effort) once it is gone here. */
async function disableCardAtSquare(pm: { squareCardId: string | null; squareMerchantId: string | null }, locationId: string) {
  if (!pm.squareCardId) return;
  // Disable it in the account that holds it (not always the member's location).
  const route = await getSquareCredsForAccount(locationId, pm.squareMerchantId);
  if (route.ok) await squareDisableCard(route.creds, pm.squareCardId).catch((e) => console.warn("[billing] square disable card failed", e));
}

/**
 * Remove a card locally and disable it at Square (promotes another card to default).
 *
 * Refused when it would leave the member with no card that can be charged: a card is changed
 * by adding the new one first. The one exception is staff (`byStaff`) removing the last card
 * of someone who has no membership and owes nothing (`mustKeepCard`); a member can never
 * remove their own last card. Nothing is touched at Square when the removal is refused.
 */
export async function removePaymentMethod(paymentMethodId: string, actorId?: string | null, opts: { byStaff?: boolean } = {}) {
  const prisma = getPrisma();
  const pm = await prisma.paymentMethod.findUnique({ where: { id: paymentMethodId }, include: { member: { select: { locationId: true } } } });
  if (!pm) throw new Error("Payment method not found");
  let lastCard = false;
  await prisma.$transaction(async (tx) => {
    // One removal at a time per member, so two cards removed in the same moment cannot both pass the check.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payment-methods:${pm.memberId}`}))`;
    const stays = await tx.paymentMethod.findFirst({
      where: { memberId: pm.memberId, id: { not: paymentMethodId }, ...validCardWhere() },
      orderBy: CHARGEABLE_CARD_ORDER,
      select: { id: true },
    });
    if (!stays) {
      if (!opts.byStaff || (await mustKeepCard(pm.memberId, tx))) throw new LastCardError();
      lastCard = true;
    }
    await tx.paymentMethod.delete({ where: { id: paymentMethodId } });
    if (pm.isDefault && stays) await tx.paymentMethod.update({ where: { id: stays.id }, data: { isDefault: true } });
  });
  await disableCardAtSquare(pm, pm.member.locationId);
  void audit({
    actorId: actorId ?? undefined,
    action: "billing.payment-method-remove",
    entityType: "PaymentMethod",
    entityId: paymentMethodId,
    before: { brand: pm.brand, last4: pm.last4 },
    metadata: { memberId: pm.memberId, ...(lastCard ? { lastCard: true, reason: "no membership and nothing owed" } : {}) },
  });
}

/**
 * Once a new card is on file, the member's expired cards are cleared out: they cannot be
 * charged and only clutter the list. `keepId` is the card that was just added. A card counts
 * as expired when it is marked so (Square disabled it) or its expiry month has passed.
 * If the default card was one of them, the best card left becomes the default.
 */
async function removeExpiredCards(memberId: string, keepId: string, actorId?: string | null): Promise<number> {
  const prisma = getPrisma();
  const cards = await prisma.paymentMethod.findMany({ where: { memberId, id: { not: keepId } }, include: { member: { select: { locationId: true } } } });
  const expired = cards.filter((c) => cardExpired(c));
  if (!expired.length) return 0;
  await prisma.paymentMethod.deleteMany({ where: { id: { in: expired.map((c) => c.id) } } });
  if (expired.some((c) => c.isDefault) && !(await prisma.paymentMethod.count({ where: { memberId, isDefault: true } }))) {
    const next = await prisma.paymentMethod.findFirst({ where: { memberId, ...validCardWhere() }, orderBy: CHARGEABLE_CARD_ORDER, select: { id: true } });
    if (next) await prisma.paymentMethod.update({ where: { id: next.id }, data: { isDefault: true } });
  }
  for (const c of expired) {
    await disableCardAtSquare(c, c.member.locationId);
    void audit({
      actorId: actorId ?? undefined,
      action: "billing.payment-method-remove",
      entityType: "PaymentMethod",
      entityId: c.id,
      before: { brand: c.brand, last4: c.last4, expMonth: c.expMonth, expYear: c.expYear },
      metadata: { memberId, reason: "expired, cleared when a new card was added", replacedBy: keepId },
    });
  }
  return expired.length;
}

// ---------------------------------------------------------------------------
// Receipts / pay links (email via lib/notify)
// ---------------------------------------------------------------------------

function esc(s: string | null | undefined): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

function money(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

async function loadInvoiceForEmail(invoiceId: string) {
  return getPrisma().invoice.findUnique({
    where: { id: invoiceId },
    include: {
      lineItems: { orderBy: { sortOrder: "asc" } },
      member: { select: { firstName: true, lastName: true, email: true } },
      location: { select: { name: true, businessName: true, currency: true, timezone: true, addressLine1: true, city: true, state: true, zip: true, email: true, phone: true } },
      charges: { where: { status: { in: ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED"] } }, include: { paymentMethod: true }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
}

/** How an invoice was paid, as printed on a receipt: "VISA •••• 4242", "card" or "cash / other". */
function paidWithLabel(inv: NonNullable<Awaited<ReturnType<typeof loadInvoiceForEmail>>>): string {
  const pm = inv.charges[0]?.paymentMethod;
  return pm ? `${pm.brand} •••• ${pm.last4}` : inv.charges[0]?.squarePaymentId ? "card" : "cash / other";
}

/** The {receipt} block of the welcome email for a signup invoice that has just been paid. */
async function signupReceiptBlock(invoiceId: string): Promise<string> {
  const inv = await loadInvoiceForEmail(invoiceId);
  if (!inv) return "";
  return receiptBlockHtml({
    invoiceNumber: inv.number,
    // The day at the club, not on the server: an evening signup is still "today" there.
    paidOn: (inv.paidAt ?? new Date()).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: inv.location.timezone || undefined }),
    paidWith: paidWithLabel(inv),
    lines: inv.lineItems.map((l) => ({ description: l.description, quantity: l.quantity, totalCents: l.totalCents })),
    discountCents: inv.discountCents,
    taxCents: inv.taxCents,
    surchargeCents: inv.surchargeCents,
    totalCents: inv.totalCents,
    currency: inv.location.currency,
  });
}

function emailShell(location: { name: string; businessName: string | null; addressLine1: string | null; city: string | null; state: string | null; zip: string | null; email: string | null; phone: string | null }, inner: string) {
  const biz = location.businessName ?? location.name;
  const addr = [location.addressLine1, [location.city, location.state].filter(Boolean).join(", "), location.zip].filter(Boolean).join(" · ");
  return `<div style="font-family:-apple-system,Helvetica,sans-serif;color:#0f172a;">
  ${inner}
  <p style="margin-top:24px;font-size:12px;color:#94a3b8;">${esc(biz)}${addr ? ` · ${esc(addr)}` : ""}${location.phone ? ` · ${esc(location.phone)}` : ""}</p>
</div>`;
}

function linesTable(inv: NonNullable<Awaited<ReturnType<typeof loadInvoiceForEmail>>>) {
  const cur = inv.location.currency;
  const rows = inv.lineItems
    .map((l) => `<tr><td style="padding:6px 0;color:#334155;">${esc(l.description)}${l.quantity > 1 ? ` × ${l.quantity}` : ""}</td><td style="padding:6px 0;text-align:right;">${money(l.totalCents, cur)}</td></tr>`)
    .join("");
  const extra = [
    inv.discountCents > 0 ? `<tr><td style="padding:6px 0;color:#16a34a;">Discount</td><td style="padding:6px 0;text-align:right;color:#16a34a;">−${money(inv.discountCents, cur)}</td></tr>` : "",
    inv.taxCents > 0 ? `<tr><td style="padding:6px 0;color:#64748b;">Tax</td><td style="padding:6px 0;text-align:right;">${money(inv.taxCents, cur)}</td></tr>` : "",
    inv.surchargeCents > 0 ? `<tr><td style="padding:6px 0;color:#64748b;">Card surcharge</td><td style="padding:6px 0;text-align:right;">${money(inv.surchargeCents, cur)}</td></tr>` : "",
  ].join("");
  return `<table style="width:100%;border-collapse:collapse;font-size:14px;">${rows}${extra}
  <tr><td style="padding:10px 0;border-top:1px solid #e2e8f0;font-weight:600;">Total</td><td style="padding:10px 0;border-top:1px solid #e2e8f0;text-align:right;font-weight:600;">${money(inv.totalCents, cur)}</td></tr></table>`;
}

export async function sendReceiptEmail(invoiceId: string, opts: { to?: string } = {}) {
  const inv = await loadInvoiceForEmail(invoiceId);
  const to = opts.to ?? inv?.member.email;
  if (!inv || !to) return false;
  const paidWith = paidWithLabel(inv);
  const html = emailShell(
    inv.location,
    `<h1 style="margin:0 0 8px;font-size:20px;">Receipt — Invoice #${inv.number}</h1>
  <p style="margin:0 0 16px;color:#475569;">Hi ${esc(inv.member.firstName)}, thanks for your payment${inv.paidAt ? ` on ${inv.paidAt.toLocaleDateString()}` : ""}. Paid with ${esc(paidWith)}.</p>
  ${linesTable(inv)}`,
  );
  await sendEmail({
    to,
    subject: `${opts.to ? "[TEST] " : ""}Receipt from ${inv.location.businessName ?? inv.location.name} — #${inv.number}`,
    html,
    // Re-sends to another address (admin tests) are not the member's record of delivery.
    ledger: opts.to ? false : { memberId: inv.memberId, locationId: inv.locationId, source: "billing.receipt" },
  });
  return true;
}

export async function sendPayLinkEmail(invoiceId: string, opts?: { message?: string }) {
  const inv = await loadInvoiceForEmail(invoiceId);
  if (!inv || !inv.member.email) return null;
  const token = await ensurePayToken(invoiceId);
  const url = publicPayUrl(token);
  const html = emailShell(
    inv.location,
    `<h1 style="margin:0 0 8px;font-size:20px;">Invoice #${inv.number}</h1>
  <p style="margin:0 0 16px;color:#475569;">Hi ${esc(inv.member.firstName)}, ${inv.description ? esc(inv.description) + " — " : ""}${money(inv.totalCents - inv.refundedCents, inv.location.currency)} is due ${inv.dueDate.toLocaleDateString()}.</p>
  ${opts?.message ? `<p style="margin:0 0 16px;color:#334155;">${esc(opts.message)}</p>` : ""}
  ${linesTable(inv)}
  <p style="margin:20px 0;"><a href="${url}" style="display:inline-block;background:#16a34a;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600;">Pay now</a></p>
  <p style="font-size:12px;color:#94a3b8;">Or paste this link in your browser: ${url}</p>`,
  );
  await sendEmail({ to: inv.member.email, subject: `Invoice #${inv.number} from ${inv.location.businessName ?? inv.location.name}`, html, ledger: { memberId: inv.memberId, locationId: inv.locationId, source: "billing.pay-link" } });
  return url;
}

// ---------------------------------------------------------------------------
// Reporting helpers
// ---------------------------------------------------------------------------

export async function getRevenueSummary(opts: {
  locationId?: string;
  organizationId?: string;
  start: Date;
  end: Date;
}) {
  const prisma = getPrisma();
  const where: Prisma.InvoiceWhereInput = { paidAt: { gte: opts.start, lt: opts.end }, status: { in: ["PAID", "PARTIALLY_REFUNDED"] } };
  if (opts.locationId) where.locationId = opts.locationId;
  if (opts.organizationId) where.organizationId = opts.organizationId;

  const invoices = await prisma.invoice.findMany({ where, select: { totalCents: true, refundedCents: true } });
  const grossCents = invoices.reduce((s, i) => s + i.totalCents, 0);
  const refundedCents = invoices.reduce((s, i) => s + i.refundedCents, 0);
  return { grossCents, refundedCents, netCents: grossCents - refundedCents, count: invoices.length };
}

export async function getOverdueSummary(locationId?: string) {
  const prisma = getPrisma();
  const where: Prisma.InvoiceWhereInput = { status: { in: [...OVERDUE_STATUSES] } };
  if (locationId) where.locationId = locationId;
  const invoices = await prisma.invoice.findMany({ where, select: { totalCents: true, refundedCents: true } });
  return {
    count: invoices.length,
    overdueCents: invoices.reduce((s, i) => s + (i.totalCents - i.refundedCents), 0),
  };
}

// ---------------------------------------------------------------------------
// Invoice querying (payments page + CSV export share this)
// ---------------------------------------------------------------------------

export type InvoiceTab = "PAID" | "SCHEDULED" | "OVERDUE" | "REFUNDED" | "CANCELLED" | "ALL";

export const INVOICE_TAB_STATUSES: Record<InvoiceTab, string[] | null> = {
  PAID: ["PAID"],
  SCHEDULED: ["SCHEDULED"],
  OVERDUE: ["PAST_DUE", "FAILED"],
  REFUNDED: ["REFUNDED", "PARTIALLY_REFUNDED", "CHARGEBACK"],
  CANCELLED: ["CANCELLED"],
  ALL: null,
};

export type InvoiceFilter = {
  locationId: string;
  tab?: InvoiceTab;
  q?: string | null; // member name / email / phone, card last 4, or invoice #
  number?: string | null; // invoice #
  txn?: string | null; // square payment id
  last4?: string | null;
  memberId?: string | null;
  memberStatus?: string | null;
  scheduledFrom?: Date | null;
  scheduledTo?: Date | null;
  paidFrom?: Date | null;
  paidTo?: Date | null;
  take?: number;
  skip?: number;
};

/** What the Payments search box was asked for. A query is either words (name / email) or a number. */
export type InvoiceSearch = {
  /** Words that must each appear in the member's name or email. */
  words: string[];
  /** Digits to look for in the member's phone numbers. */
  phoneDigits: string | null;
  /** Four digits that may be the last 4 of a card. */
  last4: string | null;
  /** Digits that may be an invoice number. */
  number: number | null;
};

/**
 * "Jane Doe" → name/email words. "(502) 555-0142", "5550142" → phone. "4242" →
 * card last 4, the last 4 of a phone number, or invoice #4242.
 */
export function parseInvoiceSearch(raw: string | null | undefined): InvoiceSearch {
  const q = (raw ?? "").trim();
  const none: InvoiceSearch = { words: [], phoneDigits: null, last4: null, number: null };
  if (!q) return none;
  if (!/^[\d\s().+-]+$/.test(q) || !/\d/.test(q)) return { ...none, words: q.split(/\s+/).filter(Boolean) };
  let digits = q.replace(/\D/g, "");
  const bare = /^\d+$/.test(q);
  const number = bare && digits.length <= 9 ? Number(digits) : null;
  const last4 = bare && digits.length === 4 ? digits : null;
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1); // +1 country code
  return { words: [], phoneDigits: digits.length >= 4 ? digits : null, last4, number };
}

/**
 * Members whose phone number matches. Phones are stored however they were typed
 * ("(502) 555-0142", "+15025550142", "5025550142"), so both sides are compared
 * digits-only. Four digits match the end of the number; more match anywhere in it.
 * Also honours secondary numbers folded in by member merges.
 */
export async function memberIdsMatchingPhone(digits: string): Promise<string[]> {
  const clean = digits.replace(/\D/g, "");
  if (clean.length < 4) return [];
  const pattern = clean.length === 4 ? `%${clean}` : `%${clean}%`;
  const rows = await getPrisma().$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Member"
    WHERE regexp_replace(COALESCE("phone", ''), '\\D', '', 'g') LIKE ${pattern}
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(
           CASE WHEN jsonb_typeof("secondaryPhones") = 'array' THEN "secondaryPhones" ELSE '[]'::jsonb END
         ) AS sp(num)
         WHERE regexp_replace(sp.num, '\\D', '', 'g') LIKE ${pattern}
       )
    LIMIT 2000`;
  return rows.map((r) => r.id);
}

/** A card matches when it paid the invoice, or when it is one of the member's cards on file. */
function cardLast4Where(last4: string): Prisma.InvoiceWhereInput[] {
  return [{ charges: { some: { paymentMethod: { last4 } } } }, { member: { paymentMethods: { some: { last4 } } } }];
}

/**
 * `phoneMemberIds` is the result of `memberIdsMatchingPhone()` for the search
 * box (it needs a query, so the caller resolves it first). `queryInvoices`,
 * `countInvoices` and `countInvoicesByTab` do that for you.
 */
export function buildInvoiceWhere(f: InvoiceFilter, phoneMemberIds: string[] = []): Prisma.InvoiceWhereInput {
  const and: Prisma.InvoiceWhereInput[] = [];
  const where: Prisma.InvoiceWhereInput = { locationId: f.locationId, AND: and };
  const statuses = INVOICE_TAB_STATUSES[f.tab ?? "ALL"];
  if (statuses) where.status = { in: statuses };
  if (f.memberId) where.memberId = f.memberId;
  if (f.number && /^\d+$/.test(f.number.trim())) where.number = Number(f.number.trim());
  if (f.txn?.trim()) and.push({ charges: { some: { squarePaymentId: { contains: f.txn.trim() } } } });
  if (f.last4?.trim()) and.push({ OR: cardLast4Where(f.last4.trim()) });

  const search = parseInvoiceSearch(f.q);
  for (const word of search.words) {
    and.push({
      member: {
        OR: [
          { firstName: { contains: word, mode: "insensitive" } },
          { lastName: { contains: word, mode: "insensitive" } },
          { fullName: { contains: word, mode: "insensitive" } },
          { email: { contains: word, mode: "insensitive" } },
        ],
      },
    });
  }
  if (search.phoneDigits || search.last4 || search.number != null) {
    const or: Prisma.InvoiceWhereInput[] = [];
    if (search.phoneDigits) or.push({ memberId: { in: phoneMemberIds } });
    if (search.last4) or.push(...cardLast4Where(search.last4));
    if (search.number != null) or.push({ number: search.number });
    and.push({ OR: or });
  }

  if (f.memberStatus) and.push({ member: { status: f.memberStatus } });
  if (f.scheduledFrom || f.scheduledTo) where.dueDate = { gte: f.scheduledFrom ?? undefined, lt: f.scheduledTo ?? undefined };
  if (f.paidFrom || f.paidTo) where.paidAt = { gte: f.paidFrom ?? undefined, lt: f.paidTo ?? undefined };
  return where;
}

async function phoneMemberIdsFor(q: string | null | undefined): Promise<string[]> {
  const { phoneDigits } = parseInvoiceSearch(q);
  return phoneDigits ? memberIdsMatchingPhone(phoneDigits) : [];
}

export async function queryInvoices(f: InvoiceFilter) {
  const prisma = getPrisma();
  const where = buildInvoiceWhere(f, await phoneMemberIdsFor(f.q));
  const tab = f.tab ?? "ALL";
  // `id` breaks ties so paging never repeats or skips a row.
  const orderBy: Prisma.InvoiceOrderByWithRelationInput[] =
    tab === "PAID" || tab === "REFUNDED" ? [{ paidAt: "desc" }, { createdAt: "desc" }, { id: "desc" }] : tab === "SCHEDULED" ? [{ dueDate: "asc" }, { id: "asc" }] : [{ dueDate: "desc" }, { id: "desc" }];
  return prisma.invoice.findMany({
    where,
    orderBy,
    take: f.take ?? 200,
    skip: f.skip ?? 0,
    include: {
      member: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          status: true,
          paymentMethods: { orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], select: { brand: true, last4: true, isDefault: true, status: true } },
        },
      },
      subscription: { select: { id: true, plan: { select: { name: true } } } },
      charges: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, squarePaymentId: true, failureReason: true, paymentMethod: { select: { brand: true, last4: true } } } },
    },
  });
}

/** How many invoices match the filter (ignores take/skip) — the total behind a page of `queryInvoices`. */
export async function countInvoices(f: InvoiceFilter): Promise<number> {
  return getPrisma().invoice.count({ where: buildInvoiceWhere(f, await phoneMemberIdsFor(f.q)) });
}

export async function countInvoicesByTab(locationId: string, base?: Omit<InvoiceFilter, "locationId" | "tab">) {
  const prisma = getPrisma();
  const tabs: InvoiceTab[] = ["PAID", "SCHEDULED", "OVERDUE", "REFUNDED", "CANCELLED"];
  const phoneMemberIds = await phoneMemberIdsFor(base?.q);
  const counts = await Promise.all(tabs.map((tab) => prisma.invoice.count({ where: buildInvoiceWhere({ ...base, locationId, tab }, phoneMemberIds) })));
  return Object.fromEntries(tabs.map((t, i) => [t, counts[i]])) as Record<Exclude<InvoiceTab, "ALL">, number>;
}

export type InvoiceRow = Awaited<ReturnType<typeof queryInvoices>>[number];

export function invoicesToCsv(rows: InvoiceRow[], currency = "USD"): string {
  const header = ["Invoice #", "Member", "Email", "Status", "Description", "Plan", "Subtotal", "Discount", "Tax", "Surcharge", "Total", "Refunded", "Due", "Paid", "Card", "Square payment id", "Decline reason", "Pay link"];
  const lines = rows.map((r) => [
    r.number,
    `${r.member.firstName} ${r.member.lastName}`,
    r.member.email,
    r.status,
    r.description ?? "",
    r.subscription?.plan.name ?? "",
    (r.subtotalCents / 100).toFixed(2),
    (r.discountCents / 100).toFixed(2),
    (r.taxCents / 100).toFixed(2),
    (r.surchargeCents / 100).toFixed(2),
    (r.totalCents / 100).toFixed(2),
    (r.refundedCents / 100).toFixed(2),
    r.dueDate.toISOString().slice(0, 10),
    r.paidAt ? r.paidAt.toISOString().slice(0, 10) : "",
    r.charges[0]?.paymentMethod ? `${r.charges[0].paymentMethod.brand} ${r.charges[0].paymentMethod.last4}` : "",
    r.charges[0]?.squarePaymentId ?? "",
    r.lastFailureReason ?? r.charges[0]?.failureReason ?? "",
    r.payToken ? publicPayUrl(r.payToken) : "",
  ]);
  return toCsv([header, ...lines], currency);
}

export function toCsv(rows: (string | number | null | undefined)[][], _currency?: string): string {
  void _currency;
  return rows
    .map((row) => row.map((v) => {
      let s = v == null ? "" : String(v);
      // Negative numbers are legitimate; anything else starting with a formula
      // trigger (= + - @) is member/admin text and must not execute in Excel.
      if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(","))
    .join("\n");
}

// ---------------------------------------------------------------------------
// Accounting ledger (payments + refunds + POS sales, with GL codes)
// ---------------------------------------------------------------------------

export type LedgerRow = {
  id: string;
  date: Date;
  type: "Payment" | "Refund" | "Sale" | "Sale refund";
  memberId: string | null;
  memberName: string;
  description: string;
  method: string;
  amountCents: number; // net of tax & surcharge
  taxCents: number;
  surchargeCents: number;
  totalCents: number; // signed (refunds negative)
  glCode: string | null;
  incomeCategory: string | null;
  reference: string | null; // square payment / refund id
  invoiceId: string | null;
  invoiceNumber: number | null;
};

export async function buildLedger(opts: { locationId: string; start: Date; end: Date }): Promise<LedgerRow[]> {
  const prisma = getPrisma();
  // Same rule as every revenue total (services/revenue.service.ts), so this list adds up to those numbers.
  const sandbox = await sandboxLocationIds();
  const [charges, refunds, sales] = await Promise.all([
    prisma.charge.findMany({
      where: { locationId: opts.locationId, createdAt: { gte: opts.start, lt: opts.end }, ...collectedChargeWhere(sandbox) },
      include: {
        member: { select: { id: true, firstName: true, lastName: true } },
        paymentMethod: { select: { brand: true, last4: true } },
        invoice: { select: { id: true, number: true, description: true, totalCents: true, taxCents: true, surchargeCents: true, subscription: { select: { plan: { select: { name: true, glCode: true, incomeCategory: true } } } } } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.refund.findMany({
      where: { createdAt: { gte: opts.start, lt: opts.end }, ...settledRefundWhere([opts.locationId], sandbox) },
      include: {
        charge: { include: { member: { select: { id: true, firstName: true, lastName: true } }, paymentMethod: { select: { brand: true, last4: true } } } },
        invoice: { select: { id: true, number: true, description: true, subscription: { select: { plan: { select: { name: true, glCode: true, incomeCategory: true } } } } } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.sale.findMany({
      where: { locationId: opts.locationId, status: { in: ["PAID", "REFUNDED"] }, createdAt: { gte: opts.start, lt: opts.end } },
      include: { lineItems: { include: { product: { select: { glCode: true, incomeCategory: true } } } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const saleMemberIds = Array.from(new Set(sales.map((s) => s.memberId).filter((x): x is string => Boolean(x))));
  const saleMembers = saleMemberIds.length ? await prisma.member.findMany({ where: { id: { in: saleMemberIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
  const saleMemberById = new Map(saleMembers.map((m) => [m.id, m]));

  const rows: LedgerRow[] = [];
  for (const c of charges) {
    const inv = c.invoice;
    const full = inv ? c.amountCents >= inv.totalCents : false;
    const taxCents = inv && full ? inv.taxCents : 0;
    const surchargeCents = inv && full ? inv.surchargeCents : 0;
    rows.push({
      id: `charge_${c.id}`,
      date: c.createdAt,
      type: "Payment",
      memberId: c.member?.id ?? null,
      memberName: c.member ? `${c.member.firstName} ${c.member.lastName}` : "—",
      description: inv?.description ?? inv?.subscription?.plan.name ?? "Payment",
      method: c.squarePaymentId ? (c.paymentMethod ? `${c.paymentMethod.brand} •••• ${c.paymentMethod.last4}` : "Card") : (c.idempotencyKey?.startsWith("manual_") ? "Cash / other" : c.idempotencyKey?.startsWith("gymdesk-pay:") ? "Card (GymDesk)" : "Manual"),
      amountCents: c.amountCents - taxCents - surchargeCents,
      taxCents,
      surchargeCents,
      totalCents: c.amountCents,
      glCode: inv?.subscription?.plan.glCode ?? null,
      incomeCategory: inv?.subscription?.plan.incomeCategory ?? null,
      reference: c.squarePaymentId,
      invoiceId: inv?.id ?? null,
      invoiceNumber: inv?.number ?? null,
    });
  }
  for (const r of refunds) {
    const m = r.charge.member;
    rows.push({
      id: `refund_${r.id}`,
      date: r.createdAt,
      type: "Refund",
      memberId: m?.id ?? null,
      memberName: m ? `${m.firstName} ${m.lastName}` : "—",
      description: `Refund${r.reason ? `: ${r.reason}` : ""}${r.invoice?.description ? ` — ${r.invoice.description}` : ""}`,
      method: r.squareRefundId ? (r.charge.paymentMethod ? `${r.charge.paymentMethod.brand} •••• ${r.charge.paymentMethod.last4}` : "Card") : r.status === "MANUAL" ? "Cash / other" : r.status === "SUCCEEDED" ? "Card (GymDesk)" : "Account credit",
      amountCents: -r.amountCents,
      taxCents: 0,
      surchargeCents: 0,
      totalCents: -r.amountCents,
      glCode: r.invoice?.subscription?.plan.glCode ?? null,
      incomeCategory: r.invoice?.subscription?.plan.incomeCategory ?? null,
      reference: r.squareRefundId,
      invoiceId: r.invoice?.id ?? null,
      invoiceNumber: r.invoice?.number ?? null,
    });
  }
  for (const s of sales) {
    const m = s.memberId ? saleMemberById.get(s.memberId) : null;
    const gl = s.lineItems.find((l) => l.product?.glCode)?.product?.glCode ?? null;
    const cat = s.lineItems.find((l) => l.product?.incomeCategory)?.product?.incomeCategory ?? null;
    const sign = s.status === "REFUNDED" ? -1 : 1;
    rows.push({
      id: `sale_${s.id}`,
      date: s.status === "REFUNDED" && s.refundedAt ? s.refundedAt : s.createdAt,
      type: s.status === "REFUNDED" ? "Sale refund" : "Sale",
      memberId: m?.id ?? null,
      memberName: m ? `${m.firstName} ${m.lastName}` : s.customerName ?? "Walk-in",
      description: `Sale #${s.number}: ${s.lineItems.map((l) => l.description).join(", ").slice(0, 120)}`,
      method: s.paymentKind.replace("_", " ").toLowerCase().replace(/^\w/, (ch) => ch.toUpperCase()),
      amountCents: sign * (s.totalCents - s.taxCents),
      taxCents: sign * s.taxCents,
      surchargeCents: 0,
      totalCents: sign * s.totalCents,
      glCode: gl,
      incomeCategory: cat,
      reference: s.chargeId,
      invoiceId: null,
      invoiceNumber: null,
    });
  }
  rows.sort((a, b) => b.date.getTime() - a.date.getTime());
  return rows;
}

export function ledgerToCsv(rows: LedgerRow[]): string {
  const header = ["Date", "Type", "Member", "Description", "Method", "Amount", "Tax", "Surcharge", "Total", "GL code", "Income category", "Reference", "Invoice #"];
  return toCsv([
    header,
    ...rows.map((r) => [
      r.date.toISOString(),
      r.type,
      r.memberName,
      r.description,
      r.method,
      (r.amountCents / 100).toFixed(2),
      (r.taxCents / 100).toFixed(2),
      (r.surchargeCents / 100).toFixed(2),
      (r.totalCents / 100).toFixed(2),
      r.glCode ?? "",
      r.incomeCategory ?? "",
      r.reference ?? "",
      r.invoiceNumber ?? "",
    ]),
  ]);
}

/** Outstanding (open invoices) and credit balances per member for the "Member balances" tab. */
export async function memberBalances(locationId: string) {
  const prisma = getPrisma();
  const [open, credits] = await Promise.all([
    prisma.invoice.groupBy({ by: ["memberId"], where: { locationId, status: { in: [...OPEN_STATUSES] } }, _sum: { totalCents: true, refundedCents: true }, _count: true }),
    prisma.memberCredit.groupBy({ by: ["memberId"], where: { member: { locationId } }, _sum: { amountCents: true } }),
  ]);
  const ids = Array.from(new Set([...open.map((o) => o.memberId), ...credits.map((c) => c.memberId)]));
  const members = ids.length ? await prisma.member.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, status: true } }) : [];
  const byId = new Map(members.map((m) => [m.id, m]));
  const openById = new Map(open.map((o) => [o.memberId, o]));
  const creditById = new Map(credits.map((c) => [c.memberId, c._sum.amountCents ?? 0]));
  return ids
    .map((id) => {
      const m = byId.get(id);
      const o = openById.get(id);
      const outstanding = o ? (o._sum.totalCents ?? 0) - (o._sum.refundedCents ?? 0) : 0;
      const credit = creditById.get(id) ?? 0;
      return { memberId: id, name: m ? `${m.firstName} ${m.lastName}` : "—", status: m?.status ?? "—", openInvoices: o?._count ?? 0, outstandingCents: outstanding, creditCents: credit, netCents: outstanding - credit };
    })
    .filter((r) => r.outstandingCents !== 0 || r.creditCents !== 0)
    .sort((a, b) => b.netCents - a.netCents);
}

// ---------------------------------------------------------------------------
// Location billing settings
// ---------------------------------------------------------------------------

export type UnpaidRenewalAction = "CANCEL" | "KEEP_OPEN";

export type BillingSettings = {
  currency: string;
  taxRateBps: number;
  cardSurchargeBps: number;
  dunningRetryDays: number[];
  lateFeeCents: number;
  overdueBlockDays: number | null;
  /** Still unpaid when the next renewal comes due: void it + cancel, or keep it open and stack the next invoice. */
  unpaidRenewalAction: UnpaidRenewalAction;
};

/** The first charge on the due date, then 3 retries: 3, 7 and 10 days apart, so on days 3, 10 and 20. */
export const DEFAULT_DUNNING_RETRY_DAYS = [3, 7, 10];

export function parseUnpaidRenewalAction(v: unknown): UnpaidRenewalAction {
  return v === "KEEP_OPEN" ? "KEEP_OPEN" : "CANCEL";
}

export function parseDunningRetryDays(v: unknown): number[] {
  if (!Array.isArray(v)) return DEFAULT_DUNNING_RETRY_DAYS;
  const days = v.map((x) => Math.floor(Number(x))).filter((n) => Number.isFinite(n) && n > 0);
  return days.length ? days : DEFAULT_DUNNING_RETRY_DAYS;
}

export function billingSettingsOf(loc: Pick<Location, "currency" | "taxRateBps" | "cardSurchargeBps" | "dunningRetryDays" | "lateFeeCents" | "overdueBlockDays" | "unpaidRenewalAction">): BillingSettings {
  return {
    currency: loc.currency,
    taxRateBps: loc.taxRateBps,
    cardSurchargeBps: loc.cardSurchargeBps,
    dunningRetryDays: parseDunningRetryDays(loc.dunningRetryDays),
    lateFeeCents: loc.lateFeeCents,
    overdueBlockDays: loc.overdueBlockDays,
    unpaidRenewalAction: parseUnpaidRenewalAction(loc.unpaidRenewalAction),
  };
}

export async function updateBillingSettings(locationId: string, patch: Partial<BillingSettings>, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.location.findUnique({ where: { id: locationId } });
  if (!before) throw new Error("Location not found");
  const data: Prisma.LocationUpdateInput = {};
  if (patch.currency !== undefined) data.currency = String(patch.currency).toUpperCase().slice(0, 3) || "USD";
  if (patch.taxRateBps !== undefined) data.taxRateBps = clampInt(patch.taxRateBps, 0, 5000);
  if (patch.cardSurchargeBps !== undefined) data.cardSurchargeBps = clampInt(patch.cardSurchargeBps, 0, 1000);
  if (patch.dunningRetryDays !== undefined) {
    const days = parseDunningRetryDays(patch.dunningRetryDays);
    const span = days.reduce((sum, d) => sum + d, 0);
    if (span > MAX_RETRY_SPAN_DAYS) {
      throw new Error(`Retries have to finish within ${MAX_RETRY_SPAN_DAYS} days of the first decline, so they are over before the next renewal. These add up to ${span} days.`);
    }
    data.dunningRetryDays = days;
  }
  if (patch.lateFeeCents !== undefined) data.lateFeeCents = clampInt(patch.lateFeeCents, 0, 100_000);
  if (patch.overdueBlockDays !== undefined) data.overdueBlockDays = patch.overdueBlockDays == null ? null : clampInt(patch.overdueBlockDays, 0, 365);
  if (patch.unpaidRenewalAction !== undefined) data.unpaidRenewalAction = parseUnpaidRenewalAction(patch.unpaidRenewalAction);
  const after = await prisma.location.update({ where: { id: locationId }, data });
  void audit({
    organizationId: before.organizationId,
    actorId,
    action: "settings.update",
    entityType: "Location",
    entityId: locationId,
    before: billingSettingsOf(before),
    after: billingSettingsOf(after),
    metadata: { section: "billing" },
  });
  return billingSettingsOf(after);
}

function clampInt(v: unknown, min: number, max: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}
