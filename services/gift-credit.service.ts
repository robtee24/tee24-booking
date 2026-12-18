/**
 * The balance of a gift certificate that was put toward an existing membership.
 *
 * When someone who is already a member redeems a gift, its value (what the buyer paid before tax)
 * sits on the certificate as `creditCents`. Each renewal takes what it needs from that balance
 * before the card is charged, oldest gift first, until nothing is left. Then the card is charged
 * as usual. Kept apart from gift.service.ts so the billing engine can use it without pulling in
 * the gift page.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { certificateNumber, drawGiftCredit } from "@/lib/gift";

export type GiftCreditUse = { giftId: string; number: string; fromName: string; cents: number };

const withBalance = (memberId: string) => ({ redeemedMemberId: memberId, status: "REDEEMED", redeemedAs: "CREDIT", creditCents: { gt: 0 } });

/** What is left of this member's gifts, in cents before tax. */
export async function giftCreditBalance(memberId: string): Promise<{ cents: number; gifts: Array<{ id: string; number: string; fromName: string; creditCents: number }> }> {
  const rows = await getPrisma().giftCertificate.findMany({ where: withBalance(memberId), orderBy: { redeemedAt: "asc" }, select: { id: true, number: true, buyerName: true, creditCents: true } });
  return { cents: rows.reduce((s, g) => s + g.creditCents, 0), gifts: rows.map((g) => ({ id: g.id, number: certificateNumber(g.number), fromName: g.buyerName, creditCents: g.creditCents })) };
}

/**
 * Take up to `upToCents` off this member's gift balance for a payment that is about to be raised.
 * Each certificate is decremented only if it still holds the amount, so two payments raised at
 * the same moment can never spend the same dollars twice.
 */
export async function takeGiftCredit(memberId: string, upToCents: number): Promise<{ cents: number; uses: GiftCreditUse[] }> {
  if (upToCents <= 0) return { cents: 0, uses: [] };
  const prisma = getPrisma();
  const { gifts } = await giftCreditBalance(memberId);
  const uses: GiftCreditUse[] = [];
  for (const { gift, cents } of drawGiftCredit(gifts, upToCents)) {
    const took = await prisma.giftCertificate.updateMany({ where: { id: gift.id, status: "REDEEMED", creditCents: { gte: cents } }, data: { creditCents: { decrement: cents } } });
    if (took.count === 1) uses.push({ giftId: gift.id, number: gift.number, fromName: gift.fromName, cents });
  }
  return { cents: uses.reduce((s, u) => s + u.cents, 0), uses };
}

/** The payment the credit was taken for was never raised: put it back. */
export async function giveBackGiftCredit(uses: GiftCreditUse[]): Promise<void> {
  const prisma = getPrisma();
  for (const u of uses) await prisma.giftCertificate.update({ where: { id: u.giftId }, data: { creditCents: { increment: u.cents } } }).catch((e) => console.error("[gift-credit] could not give back", u, e));
}

/** Keep a trail of which payment each part of a gift went to. */
export function recordGiftCreditUse(uses: GiftCreditUse[], invoice: { id: string; memberId: string; organizationId: string | null }): void {
  for (const u of uses) {
    void audit({ organizationId: invoice.organizationId, action: "billing.credit-spend", entityType: "GiftCertificate", entityId: u.giftId, metadata: { number: u.number, invoiceId: invoice.id, memberId: invoice.memberId, cents: u.cents } });
  }
}

/** The line shown on the member's invoice for each gift used. */
export function giftCreditLine(u: GiftCreditUse): string {
  return `Gift certificate ${u.number} from ${u.fromName}: $${(u.cents / 100).toFixed(2)} off`;
}
