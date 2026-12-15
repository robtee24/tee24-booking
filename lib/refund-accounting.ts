/**
 * What a refund does to its invoice.
 *
 * Normally a refund comes off the invoice: $106 paid, $106 refunded, the invoice
 * is refunded. But when an invoice was collected more than once (a duplicate
 * charge), giving the extra payment back leaves the invoice exactly as it should
 * be: paid once. Money collected beyond what the invoice is for is returned
 * first, and only what is refunded past that comes off the invoice.
 */

/**
 * For one new refund: how many cents of it come off the invoice.
 * `collectedNetCents` is what has been collected on the invoice so far, less
 * earlier refunds, before this one.
 */
export function refundCentsOffInvoice(input: { refundCents: number; invoiceTotalCents: number; invoiceRefundedCents: number; collectedNetCents: number }): number {
  const owed = Math.max(0, input.invoiceTotalCents - input.invoiceRefundedCents);
  const extra = Math.max(0, input.collectedNetCents - owed);
  return Math.max(0, input.refundCents - extra);
}

/**
 * The invoice's refunded total worked out from scratch: `collectedCents` is every
 * successful charge on the invoice (before refunds), `refundedCents` every refund.
 */
export function invoiceRefundedTotal(input: { invoiceTotalCents: number; collectedCents: number; refundedCents: number }): number {
  const kept = input.collectedCents - input.refundedCents;
  return Math.max(0, Math.min(input.refundedCents, input.invoiceTotalCents - kept));
}
