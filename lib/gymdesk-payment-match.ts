/**
 * Finding, in Square, a payment that GymDesk took.
 *
 * GymDesk billed through the clubs' own Square accounts, so every membership
 * payment it collected is a payment in Square. The console imported those
 * payments as records only (amount and date, no Square payment id), which means
 * it could not send one back to the card: a refund was refused, or recorded with
 * no money moving. This module decides which Square payment an imported charge is,
 * so that it can be refunded like any other card payment.
 *
 * Pure: no database, no network. `services/gymdesk-payment-link.service.ts` does the I/O.
 *
 * A Square payment is the imported charge's payment when ALL hold:
 *   1. it was paid by this member's Square customer;
 *   2. it is for the same amount, and completed;
 *   3. it was taken within a day and a half of the imported date (the import
 *      keeps the day only, at noon UTC);
 *   4. no other charge in the console is already that payment.
 * Where one person paid the same amount twice in that window (two memberships on
 * one card), the nearest in time is taken and the next refund finds the other.
 */

/** Imported GymDesk payments carry this idempotency key prefix. */
export const GYMDESK_PAYMENT_KEY = "gymdesk-pay:";

/** A payment GymDesk took that has not been matched to its Square payment yet. */
export function takenByGymDesk(c: { squarePaymentId: string | null; idempotencyKey: string | null }): boolean {
  return !c.squarePaymentId && Boolean(c.idempotencyKey?.startsWith(GYMDESK_PAYMENT_KEY));
}

/** How far either side of the imported date a Square payment may be. */
export const GYMDESK_PAYMENT_WINDOW_MS = 36 * 60 * 60_000;

export type SquarePaymentSeen = {
  id: string;
  status: string;
  amountCents: number;
  /** Already sent back in Square (from anywhere). */
  refundedCents: number;
  createdAt: string;
  customerId: string | null;
  /** The Square account it was taken in. */
  merchantId: string | null;
};

export type GymDeskPaymentPick =
  | { ok: true; payment: SquarePaymentSeen }
  | { ok: false; reason: "NO_SQUARE_CUSTOMER" | "NOT_FOUND" | "ALREADY_REFUNDED" };

export function pickGymDeskPayment(input: {
  chargedAt: Date;
  amountCents: number;
  /** How much is about to be refunded: the payment must still hold that much. */
  needCents: number;
  /** The member's Square customer ids (their own, and the one each card on file sits under). */
  customerIds: string[];
  /** Square payment ids other charges are already linked to. */
  linkedPaymentIds: string[];
  payments: SquarePaymentSeen[];
}): GymDeskPaymentPick {
  const customers = new Set(input.customerIds.filter(Boolean));
  if (customers.size === 0) return { ok: false, reason: "NO_SQUARE_CUSTOMER" };
  const linked = new Set(input.linkedPaymentIds);
  const at = input.chargedAt.getTime();
  const distance = (p: SquarePaymentSeen) => Math.abs(new Date(p.createdAt).getTime() - at);

  const theirs = input.payments.filter(
    (p) =>
      p.status === "COMPLETED" &&
      p.amountCents === input.amountCents &&
      !!p.customerId &&
      customers.has(p.customerId) &&
      !linked.has(p.id) &&
      distance(p) <= GYMDESK_PAYMENT_WINDOW_MS,
  );
  if (theirs.length === 0) return { ok: false, reason: "NOT_FOUND" };

  const withRoom = theirs.filter((p) => p.amountCents - p.refundedCents >= input.needCents);
  if (withRoom.length === 0) return { ok: false, reason: "ALREADY_REFUNDED" };

  withRoom.sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id));
  return { ok: true, payment: withRoom[0] };
}

/** What staff are told when the payment cannot be sent back to the card. */
export function gymDeskPaymentProblem(reason: "NO_SQUARE_CUSTOMER" | "NOT_FOUND" | "ALREADY_REFUNDED"): string {
  switch (reason) {
    case "NO_SQUARE_CUSTOMER":
      return "This payment was taken by GymDesk and this member has no Square customer on record, so it could not be found in Square. Refund it in the Square dashboard, or issue account credit instead.";
    case "ALREADY_REFUNDED":
      return "Square shows this payment as already refunded. Nothing was sent. Check the payment in the Square dashboard.";
    default:
      return "This payment was taken by GymDesk and could not be found in Square under this member. Nothing was sent. Refund it in the Square dashboard, or issue account credit instead.";
  }
}
