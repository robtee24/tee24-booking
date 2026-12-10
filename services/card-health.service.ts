/**
 * Card-on-file status for a set of members, using the one rule in
 * lib/card-health.ts. A family member who is not the payer is covered by the
 * payer's card, so they are not reported as missing one.
 */
import { getPrisma } from "@/lib/db";
import { cardHealth, hasValidCard, type CardHealth } from "@/lib/card-health";

export type MemberCard = {
  id: string;
  memberId: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  status: string;
  squareCardId: string | null;
};

export type MemberCardStatus = {
  health: CardHealth;
  /** Set when the member has no valid card of their own but their family's payer does. */
  coveredBy: { id: string; name: string } | null;
  /** What to flag: null when the member (or their family payer) can be charged without trouble. */
  issue: Exclude<CardHealth, "OK"> | null;
  cards: MemberCard[];
};

const CARD_SELECT = { id: true, memberId: true, brand: true, last4: true, expMonth: true, expYear: true, isDefault: true, status: true, squareCardId: true } as const;

export async function getMemberCardStatus(memberIds: string[], now = new Date()): Promise<Map<string, MemberCardStatus>> {
  const out = new Map<string, MemberCardStatus>();
  if (memberIds.length === 0) return out;
  const prisma = getPrisma();

  const [cards, familyRows] = await Promise.all([
    prisma.paymentMethod.findMany({ where: { memberId: { in: memberIds } }, select: CARD_SELECT, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] }),
    prisma.familyMember.findMany({ where: { memberId: { in: memberIds }, isPrimary: false }, select: { memberId: true, family: { select: { primaryMemberId: true } } } }),
  ]);
  const byMember = new Map<string, MemberCard[]>();
  for (const c of cards) byMember.set(c.memberId, [...(byMember.get(c.memberId) ?? []), c]);

  // Payers who are not in the requested set: look their cards up separately.
  const payerOf = new Map<string, string>();
  for (const f of familyRows) if (f.family.primaryMemberId && f.family.primaryMemberId !== f.memberId) payerOf.set(f.memberId, f.family.primaryMemberId);
  const payerIds = [...new Set(payerOf.values())];
  const [payers, payerCards] = payerIds.length
    ? await Promise.all([
        prisma.member.findMany({ where: { id: { in: payerIds } }, select: { id: true, firstName: true, lastName: true } }),
        prisma.paymentMethod.findMany({ where: { memberId: { in: payerIds } }, select: CARD_SELECT }),
      ])
    : [[], []];
  const payerName = new Map(payers.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()]));
  const payerHealth = new Map<string, CardHealth>();
  for (const id of payerIds) payerHealth.set(id, cardHealth(payerCards.filter((c) => c.memberId === id), now));

  for (const id of memberIds) {
    const mine = byMember.get(id) ?? [];
    const health = cardHealth(mine, now);
    const payerId = payerOf.get(id);
    const covered = !hasValidCard(health) && payerId && hasValidCard(payerHealth.get(payerId) ?? "NONE");
    out.set(id, {
      health,
      coveredBy: covered ? { id: payerId, name: payerName.get(payerId) ?? "the family payer" } : null,
      issue: health === "OK" || covered ? null : health,
      cards: mine,
    });
  }
  return out;
}
