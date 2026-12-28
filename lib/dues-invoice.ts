/**
 * A membership's regular payment: a renewal, or its first payment. Not a fee or
 * an add-on raised against the membership (a freeze fee, an upgrade, a family
 * member joining part way through a month). Those carry the membership too, but
 * paying or missing one says nothing about whether the renewals are being paid.
 */
export function isDuesInvoice(inv: { subscriptionId: string | null; scheduledFor: Date | null; description?: string | null }): boolean {
  if (!inv.subscriptionId || !inv.scheduledFor) return false;
  return !/rest of current period$/i.test(inv.description ?? "");
}
