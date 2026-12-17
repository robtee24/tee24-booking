/**
 * Links a payment GymDesk took to the Square payment it really is, so it can be
 * refunded to the card. The rules are in lib/gymdesk-payment-match; this file
 * reads Square and the database, and writes the link.
 *
 * Reading Square moves no money. The link is written before the refund is asked
 * for; if the refund then fails the charge simply stays linked to its payment,
 * which is true either way.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { getSquareCreds, listSquareAccounts, squareListLocations, squareListPaymentsOfAmount, type SquareCreds } from "@/lib/square";
import { GYMDESK_PAYMENT_WINDOW_MS, gymDeskPaymentProblem, pickGymDeskPayment, type SquarePaymentSeen } from "@/lib/gymdesk-payment-match";

export class GymDeskPaymentError extends Error {
  status = 409;
  constructor(message: string) {
    super(message);
    this.name = "GymDeskPaymentError";
  }
}

type ChargeToLink = { id: string; memberId: string | null; locationId: string | null; organizationId: string | null; amountCents: number; createdAt: Date };

/** The Square accounts to look in: the charge's own location first, then the others. */
async function accountsToSearch(homeLocationId: string | null): Promise<Array<{ merchantId: string | null; creds: SquareCreds }>> {
  const out: Array<{ merchantId: string | null; creds: SquareCreds }> = [];
  const seen = new Set<string>();
  const add = (merchantId: string | null, creds: SquareCreds) => {
    const key = merchantId ?? creds.accessToken;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ merchantId, creds });
  };
  const home = homeLocationId ? await getSquareCreds(homeLocationId) : null;
  if (home) add(home.merchantId, home);
  for (const a of await listSquareAccounts()) add(a.merchantId, a.creds);
  return out;
}

/**
 * Find the Square payment behind an imported GymDesk charge and record it on the charge.
 * Throws GymDeskPaymentError, with wording for staff, when there is no clear answer.
 */
export async function linkGymDeskCharge(charge: ChargeToLink, needCents: number, actorId?: string | null): Promise<{ squarePaymentId: string; squareMerchantId: string | null }> {
  const prisma = getPrisma();
  const member = charge.memberId
    ? await prisma.member.findUnique({ where: { id: charge.memberId }, select: { squareCustomerId: true, paymentMethods: { select: { squareCustomerId: true } } } })
    : null;
  const customerIds = [member?.squareCustomerId, ...(member?.paymentMethods ?? []).map((p) => p.squareCustomerId)].filter((x): x is string => !!x);
  if (customerIds.length === 0) throw new GymDeskPaymentError(gymDeskPaymentProblem("NO_SQUARE_CUSTOMER"));

  const from = new Date(charge.createdAt.getTime() - GYMDESK_PAYMENT_WINDOW_MS);
  const to = new Date(charge.createdAt.getTime() + GYMDESK_PAYMENT_WINDOW_MS);
  const payments: SquarePaymentSeen[] = [];
  const accounts = await accountsToSearch(charge.locationId);
  if (accounts.length === 0) throw new GymDeskPaymentError("Square is not connected, so this payment cannot be sent back to the card. Issue account credit instead.");
  for (const account of accounts) {
    // A Square account can have more than one location, and Square lists one at a time.
    const locationIds = await squareListLocations(account.creds)
      .then((ls) => ls.map((l) => l.id))
      .catch(() => [account.creds.locationId]);
    for (const locationId of new Set([account.creds.locationId, ...locationIds].filter(Boolean))) {
      const found = await squareListPaymentsOfAmount(account.creds, { from, to, amountCents: charge.amountCents, locationId });
      for (const p of found) payments.push({ id: p.id, status: p.status, amountCents: p.amountCents, refundedCents: p.refundedCents, createdAt: p.createdAt, customerId: p.customerId, merchantId: account.merchantId });
    }
  }

  const mine = payments.filter((p) => p.customerId && customerIds.includes(p.customerId));
  const linked = mine.length
    ? await prisma.charge.findMany({ where: { squarePaymentId: { in: mine.map((p) => p.id) } }, select: { squarePaymentId: true } })
    : [];
  const pick = pickGymDeskPayment({
    chargedAt: charge.createdAt,
    amountCents: charge.amountCents,
    needCents,
    customerIds,
    linkedPaymentIds: linked.map((c) => c.squarePaymentId!).filter(Boolean),
    payments: mine,
  });
  if (!pick.ok) throw new GymDeskPaymentError(gymDeskPaymentProblem(pick.reason));

  // Only a charge that is still unlinked takes the link (two people refunding at once).
  const wrote = await prisma.charge.updateMany({
    where: { id: charge.id, squarePaymentId: null },
    data: { squarePaymentId: pick.payment.id, squareMerchantId: pick.payment.merchantId },
  });
  if (wrote.count === 0) {
    const now = await prisma.charge.findUnique({ where: { id: charge.id }, select: { squarePaymentId: true, squareMerchantId: true } });
    if (now?.squarePaymentId) return { squarePaymentId: now.squarePaymentId, squareMerchantId: now.squareMerchantId };
    throw new GymDeskPaymentError(gymDeskPaymentProblem("NOT_FOUND"));
  }
  void audit({
    organizationId: charge.organizationId,
    actorId: actorId ?? undefined,
    action: "billing.charge",
    entityType: "Charge",
    entityId: charge.id,
    metadata: { linkedGymDeskPayment: true, squarePaymentId: pick.payment.id, squarePaidAt: pick.payment.createdAt },
  });
  return { squarePaymentId: pick.payment.id, squareMerchantId: pick.payment.merchantId };
}
