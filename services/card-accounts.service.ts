/**
 * Cards on file by the Square account that holds them.
 *
 * Each location should bill through one Square account: its own. A card saved in
 * another location's account still charges (see `cardChargeRoute` in
 * billing.service.ts), but the money lands in that other account — so those cards
 * are worth seeing. This is the read side: the member profile and the Billing →
 * Card accounts page.
 */
import { getPrisma } from "@/lib/db";
import { listSquareAccounts } from "@/lib/square";
import { breakDownByAccount, describeCardAccount, type AccountBreakdownRow, type CardAccountInfo, type CardAccountRef } from "@/lib/card-account";

/** Every connected Square account, without credentials. */
export async function listCardAccountRefs(): Promise<CardAccountRef[]> {
  return (await listSquareAccounts()).map((a) => ({ locationId: a.locationId, slug: a.slug, name: a.name, merchantId: a.merchantId, merchantName: a.merchantName }));
}

/** Add `account` (which Square account holds it) to each of a member's cards. */
export async function withCardAccounts<T extends { squareCardId: string | null; squareMerchantId: string | null }>(cards: T[], homeLocationId: string): Promise<(T & { account: CardAccountInfo })[]> {
  // Nothing to look up for a member with no Square-backed card.
  const accounts = cards.some((c) => c.squareCardId) ? await listCardAccountRefs() : [];
  return cards.map((c) => ({ ...c, account: describeCardAccount(c, homeLocationId, accounts) }));
}

export type MisplacedCard = {
  id: string;
  memberId: string;
  memberName: string;
  memberStatus: string;
  /** The member's own location (where their profile lives). */
  memberLocationSlug: string;
  memberLocationName: string;
  brand: string | null;
  last4: string | null;
  isDefault: boolean;
  account: CardAccountInfo;
};

export type CardAccountBreakdown = {
  /** This location's own Square account, if it has one. */
  own: CardAccountRef | null;
  rows: AccountBreakdownRow[];
  /** This location's members' cards that are not in this location's account. */
  elsewhere: MisplacedCard[];
  /** Other locations' members' cards that are in this location's account. */
  visiting: MisplacedCard[];
  totals: { cards: number; chargeable: number; inOwnAccount: number };
};

const CARD_SELECT = {
  id: true,
  memberId: true,
  brand: true,
  last4: true,
  isDefault: true,
  squareCardId: true,
  squareMerchantId: true,
  member: { select: { firstName: true, lastName: true, status: true, locationId: true, location: { select: { slug: true, name: true } } } },
} as const;

/** Expired cards are left out: they bill nobody. */
export async function getCardAccountBreakdown(locationId: string): Promise<CardAccountBreakdown> {
  const prisma = getPrisma();
  const accounts = await listCardAccountRefs();
  const own = accounts.find((a) => a.locationId === locationId) ?? null;

  const [cards, visitingCards] = await Promise.all([
    prisma.paymentMethod.findMany({ where: { member: { locationId }, status: { not: "EXPIRED" } }, select: CARD_SELECT }),
    own?.merchantId
      ? prisma.paymentMethod.findMany({ where: { squareMerchantId: own.merchantId, status: { not: "EXPIRED" }, member: { locationId: { not: locationId } } }, select: CARD_SELECT })
      : Promise.resolve([]),
  ]);

  const toRow = (c: (typeof cards)[number]): MisplacedCard => ({
    id: c.id,
    memberId: c.memberId,
    memberName: `${c.member.firstName} ${c.member.lastName}`.trim(),
    memberStatus: String(c.member.status),
    memberLocationSlug: c.member.location.slug,
    memberLocationName: c.member.location.name,
    brand: c.brand,
    last4: c.last4,
    isDefault: c.isDefault,
    account: describeCardAccount(c, c.member.locationId, accounts),
  });
  const byName = (a: MisplacedCard, b: MisplacedCard) => a.memberName.localeCompare(b.memberName) || a.id.localeCompare(b.id);

  const described = cards.map(toRow);
  const rows = breakDownByAccount(
    cards.map((c) => ({ id: c.id, memberId: c.memberId, memberActive: String(c.member.status) === "ACTIVE", isDefault: c.isDefault, squareCardId: c.squareCardId, squareMerchantId: c.squareMerchantId })),
    locationId,
    accounts,
  );
  return {
    own,
    rows,
    elsewhere: described.filter((c) => c.account.kind === "OTHER" || c.account.kind === "DISCONNECTED").sort(byName),
    // A location sharing this Square account is not "visiting": only cards that are away from home.
    visiting: visitingCards.map(toRow).filter((c) => c.account.kind === "OTHER").sort(byName),
    totals: {
      cards: cards.length,
      chargeable: cards.filter((c) => c.squareCardId).length,
      inOwnAccount: described.filter((c) => c.account.kind === "HOME").length,
    },
  };
}
