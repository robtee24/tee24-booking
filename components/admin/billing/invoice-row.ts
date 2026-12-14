// Plain module (no "use client") so server pages can call toInvoiceTableRow().
// It used to live in InvoiceTable.tsx, a client file, and server pages crashed calling it.

export type InvoiceTableRow = {
  id: string;
  number: number;
  status: string;
  description: string | null;
  totalCents: number;
  refundedCents: number;
  dueDate: string;
  paidAt: string | null;
  attemptCount: number;
  nextRetryAt: string | null;
  lastFailureReason: string | null;
  member: { id: string; firstName: string; lastName: string; email: string; phone: string | null; status: string };
  planName: string | null;
  card: string | null; // "VISA •••• 4242"
  /** True when `card` is the member's card on file rather than the card recorded on the payment. */
  cardOnFile: boolean;
  squarePaymentId: string | null;
  /** Overdue invoices only: the card a retry would charge ("VISA •••• 4242"), or null when the member has no card that can be charged. */
  retryCard: string | null;
  /** The last attempt on this invoice was declined on that same card. */
  retryCardDeclined: boolean;
};

/** Invoices whose payment failed or is past due: the ones a retry applies to. */
export const RETRY_STATUSES = ["PAST_DUE", "FAILED"];
type Card = { brand: string | null; last4: string | null };

type CardOnFile = { brand: string | null; last4: string | null; isDefault: boolean; status: string };

const cardLabel = (c: { brand: string | null; last4: string | null }) => `${c.brand ?? "Card"} •••• ${c.last4 ?? ""}`;

/**
 * Serialize a `queryInvoices()` row for the client table.
 *
 * Card column: the card recorded on the payment when there is one. Payments
 * imported from GymDesk carry no card, so those fall back to the member's card
 * on file — the one matching `last4` when the list was searched by card,
 * otherwise their default.
 */
export function toInvoiceTableRow(
  r: {
    id: string;
    number: number;
    status: string;
    description: string | null;
    totalCents: number;
    refundedCents: number;
    dueDate: Date;
    paidAt: Date | null;
    attemptCount: number;
    nextRetryAt: Date | null;
    lastFailureReason: string | null;
    member: { id: string; firstName: string; lastName: string; email: string; phone?: string | null; status: string; paymentMethods?: CardOnFile[] };
    subscription: { plan: { name: string } } | null;
    charges: Array<{ squarePaymentId: string | null; status?: string; paymentMethod: { brand: string | null; last4: string | null } | null }>;
  },
  opts: {
    last4?: string | null;
    /** By member id, the card a retry would charge (see `retryCardsForMembers`). */
    retryCards?: Map<string, Card>;
  } = {},
): InvoiceTableRow {
  const c = r.charges[0];
  const paidWith = c?.paymentMethod?.last4 ? c.paymentMethod : null;
  const onFile = r.member.paymentMethods ?? [];
  // The card the list was searched by, when it isn't the one that paid this invoice.
  const searched = opts.last4 && paidWith?.last4 !== opts.last4 ? onFile.find((p) => p.last4 === opts.last4) : undefined;
  const shown = searched ?? paidWith ?? onFile.find((p) => p.isDefault && p.last4) ?? onFile.find((p) => p.last4) ?? null;
  const retry = RETRY_STATUSES.includes(r.status) ? opts.retryCards?.get(r.member.id) ?? null : null;
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    description: r.description,
    totalCents: r.totalCents,
    refundedCents: r.refundedCents,
    dueDate: r.dueDate.toISOString(),
    paidAt: r.paidAt ? r.paidAt.toISOString() : null,
    attemptCount: r.attemptCount,
    nextRetryAt: r.nextRetryAt ? r.nextRetryAt.toISOString() : null,
    lastFailureReason: r.lastFailureReason,
    member: { id: r.member.id, firstName: r.member.firstName, lastName: r.member.lastName, email: r.member.email, phone: r.member.phone ?? null, status: r.member.status },
    planName: r.subscription?.plan.name ?? null,
    card: shown ? cardLabel(shown) : null,
    cardOnFile: Boolean(shown) && shown !== paidWith,
    squarePaymentId: c?.squarePaymentId ?? null,
    retryCard: retry ? cardLabel(retry) : null,
    retryCardDeclined: Boolean(retry && c?.status === "FAILED" && paidWith && paidWith.last4 === retry.last4 && paidWith.brand === retry.brand),
  };
}
