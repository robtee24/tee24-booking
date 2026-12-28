/**
 * "Does this person have a card we can actually charge?" One rule for the member
 * list, the member profile and the Members → Alerts page.
 *
 * A card is valid when Square holds it (it has a Square token) and it has not
 * expired. A card that only carries a brand and last four (imported, never found
 * in Square) cannot be charged, so it does not count.
 *
 * Pure and client-safe: no database or server imports.
 */
export type CardLike = {
  status: string; // ACTIVE | EXPIRED | FAILING
  squareCardId: string | null;
  expMonth: number | null;
  expYear: number | null;
};

/** OK = chargeable. Everything else is a reason the member needs attention. */
export type CardHealth = "OK" | "FAILING" | "NOT_LINKED" | "EXPIRED" | "NONE";

/** Cards are good through the last day of their expiry month. */
export function cardExpired(card: Pick<CardLike, "status" | "expMonth" | "expYear">, now = new Date()): boolean {
  if (card.status === "EXPIRED") return true;
  if (!card.expYear) return false;
  const year = now.getUTCFullYear();
  if (card.expYear !== year) return card.expYear < year;
  return card.expMonth != null && card.expMonth < now.getUTCMonth() + 1;
}

export function cardChargeable(card: CardLike, now = new Date()): boolean {
  return !!card.squareCardId && !cardExpired(card, now);
}

export function cardHealth(cards: CardLike[], now = new Date()): CardHealth {
  if (cards.length === 0) return "NONE";
  const chargeable = cards.filter((c) => cardChargeable(c, now));
  if (chargeable.some((c) => c.status !== "FAILING")) return "OK";
  if (chargeable.length) return "FAILING";
  if (cards.some((c) => !cardExpired(c, now))) return "NOT_LINKED";
  return "EXPIRED";
}

/** True when the member can be charged (a declining card is still a card on file). */
export function hasValidCard(health: CardHealth): boolean {
  return health === "OK" || health === "FAILING";
}

/**
 * A member always keeps a card that can be charged, so a card can be removed only
 * when another chargeable card stays behind. To change cards, the new one is added
 * first. The same rule for members and for staff; the server enforces it
 * (`removePaymentMethod`) and the screens use this to say so before anyone tries.
 */
export function canRemoveCard(cards: (CardLike & { id: string })[], cardId: string, now = new Date()): boolean {
  return cards.some((c) => c.id !== cardId && cardChargeable(c, now));
}

export const LAST_CARD_MESSAGE = "This is the only card on file that can be charged, so it can't be removed. Add the new card first, then remove this one.";

/**
 * Whole months of validity left on a card: 0 = expires at the end of this month,
 * 1 = next month. Null when the card has no expiry on record.
 */
export function monthsUntilExpiry(card: Pick<CardLike, "expMonth" | "expYear">, now = new Date()): number | null {
  if (!card.expYear || !card.expMonth) return null;
  return (card.expYear - now.getUTCFullYear()) * 12 + (card.expMonth - (now.getUTCMonth() + 1));
}

export const CARD_HEALTH_LABEL: Record<CardHealth, string> = {
  OK: "Valid card on file",
  FAILING: "Card is being declined",
  NOT_LINKED: "Card must be re-entered",
  EXPIRED: "Card expired",
  NONE: "No card on file",
};

/** A card as it is named to staff: "VISA •••• 7368". */
export type NamedCard = CardLike & { brand: string | null; last4: string | null; isDefault?: boolean };

function cardName(card: NamedCard): string {
  return `${card.brand || "Card"} •••• ${card.last4 || "????"}`;
}

/**
 * Why a payment could not even be tried, for someone with no card that can be
 * charged. "No card on file" is said only when there is none: a card that has
 * expired, or one that is listed but not stored with Square, is named, so staff
 * (and the member) are not told a card is missing when they can see one.
 */
export function noChargeableCardReason(cards: NamedCard[], now = new Date()): string {
  const health = cardHealth(cards, now);
  // The member's own choice of card first, then the one that lasts (or lasted) longest.
  const order = (a: NamedCard, b: NamedCard) =>
    Number(!!b.isDefault) - Number(!!a.isDefault) || (b.expYear ?? 0) * 12 + (b.expMonth ?? 0) - ((a.expYear ?? 0) * 12 + (a.expMonth ?? 0));
  if (health === "EXPIRED") {
    const c = [...cards].sort(order)[0];
    const when = c.expMonth && c.expYear ? `, ${c.expMonth}/${c.expYear}` : "";
    return `${CARD_HEALTH_LABEL.EXPIRED} (${cardName(c)}${when})`;
  }
  if (health === "NOT_LINKED") {
    const c = cards.filter((x) => !cardExpired(x, now)).sort(order)[0];
    return `${CARD_HEALTH_LABEL.NOT_LINKED} (${cardName(c)})`;
  }
  return CARD_HEALTH_LABEL.NONE;
}

/**
 * Banks reissue a card with a new expiry date and Square picks that up; our copy
 * of the date can be behind. Before a card Square holds is treated as expiring or
 * expired, Square's date is read. Returns Square's date when it is later than ours
 * (and the card is still enabled there), otherwise null.
 */
export function laterExpiryAtSquare(
  ours: Pick<CardLike, "expMonth" | "expYear">,
  square: { expMonth: number; expYear: number; enabled: boolean } | null,
): { expMonth: number; expYear: number } | null {
  if (!square || !square.enabled || !square.expMonth || !square.expYear) return null;
  const mine = (ours.expYear ?? 0) * 12 + (ours.expMonth ?? 0);
  return square.expYear * 12 + square.expMonth > mine ? { expMonth: square.expMonth, expYear: square.expYear } : null;
}

/** Longer wording for tooltips and the member profile. */
export const CARD_HEALTH_HELP: Record<CardHealth, string> = {
  OK: "This member has a card that can be charged.",
  FAILING: "The card on file was declined on its last charge.",
  NOT_LINKED: "A card is listed for this member but it is not stored with Square, so it cannot be charged. They need to enter it again.",
  EXPIRED: "Every card on file has expired.",
  NONE: "This member has no card on file.",
};

/** Prisma `where` for a PaymentMethod that can be charged today. */
export function validCardWhere(now = new Date()) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return {
    squareCardId: { not: null },
    status: { not: "EXPIRED" },
    OR: [{ expYear: null }, { expYear: { gt: year } }, { expYear: year, OR: [{ expMonth: null }, { expMonth: { gte: month } }] }],
  };
}
