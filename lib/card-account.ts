/**
 * Which Square account a card on file is attached to, in words staff can read.
 *
 * Pure and free of server imports, so the admin screens (client components) can
 * share the types. The account is named after the Tee24 location it is connected
 * to — the business name set inside Square is shown beside it, because the two do
 * not always agree.
 */

/** A connected Square account, without its credentials. */
export type CardAccountRef = {
  /** The Tee24 location this Square account is connected to. */
  locationId: string;
  slug: string;
  name: string;
  merchantId: string | null;
  /** The business name set in Square. */
  merchantName: string | null;
};

export type CardAccountKind =
  /** The card is in the member's own location's Square account. */
  | "HOME"
  /** The card is in another location's Square account. */
  | "OTHER"
  /** The card has a Square token, but which account holds it was never recorded. */
  | "UNKNOWN"
  /** The card is in a Square account that is not connected to any location. */
  | "DISCONNECTED"
  /** A record only (brand and last 4): there is no Square token to charge. */
  | "NOT_LINKED";

export type CardAccountInfo = {
  kind: CardAccountKind;
  /** Short text for the card row. */
  label: string;
  /** The account's location, for HOME and OTHER. */
  locationId: string | null;
  locationName: string | null;
  merchantId: string | null;
  /** The business name set in Square, for HOME and OTHER. */
  squareName: string | null;
};

export function describeCardAccount(
  card: { squareCardId: string | null; squareMerchantId: string | null },
  homeLocationId: string,
  accounts: CardAccountRef[],
): CardAccountInfo {
  const none = { locationId: null, locationName: null, merchantId: card.squareMerchantId ?? null, squareName: null };
  if (!card.squareCardId) return { kind: "NOT_LINKED", label: "Not linked to Square", ...none, merchantId: null };
  if (!card.squareMerchantId) return { kind: "UNKNOWN", label: "Square account not recorded yet", ...none };
  // The member's own location first: two locations may share one Square account.
  const home = accounts.find((a) => a.locationId === homeLocationId && a.merchantId === card.squareMerchantId);
  const account = home ?? accounts.find((a) => a.merchantId === card.squareMerchantId);
  if (!account) return { kind: "DISCONNECTED", label: "In a Square account that is no longer connected", ...none };
  return {
    kind: home ? "HOME" : "OTHER",
    label: `${account.name} Square account`,
    locationId: account.locationId,
    locationName: account.name,
    merchantId: account.merchantId,
    squareName: account.merchantName,
  };
}

export type AccountBreakdownCard = {
  id: string;
  memberId: string;
  /** Counts as a current member (ACTIVE) for the "members billed" figures. */
  memberActive: boolean;
  isDefault: boolean;
  squareCardId: string | null;
  squareMerchantId: string | null;
};

export type AccountBreakdownRow = {
  /** Stable key: the kind plus the account. */
  key: string;
  kind: CardAccountKind;
  label: string;
  squareName: string | null;
  merchantId: string | null;
  cards: number;
  members: number;
  /** Current members whose default card is in this bucket: who it actually bills. */
  activeDefaultCards: number;
};

const KIND_ORDER: CardAccountKind[] = ["HOME", "OTHER", "DISCONNECTED", "UNKNOWN", "NOT_LINKED"];

/** A location's cards on file, grouped by the Square account that holds them. */
export function breakDownByAccount(cards: AccountBreakdownCard[], homeLocationId: string, accounts: CardAccountRef[]): AccountBreakdownRow[] {
  const rows = new Map<string, AccountBreakdownRow & { memberIds: Set<string> }>();
  for (const card of cards) {
    const info = describeCardAccount(card, homeLocationId, accounts);
    const key = `${info.kind}:${info.merchantId ?? ""}`;
    let row = rows.get(key);
    if (!row) {
      row = { key, kind: info.kind, label: info.label, squareName: info.squareName, merchantId: info.merchantId, cards: 0, members: 0, activeDefaultCards: 0, memberIds: new Set() };
      rows.set(key, row);
    }
    row.cards++;
    row.memberIds.add(card.memberId);
    if (card.isDefault && card.memberActive) row.activeDefaultCards++;
  }
  return [...rows.values()]
    .map(({ memberIds, ...row }) => ({ ...row, members: memberIds.size }))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.cards - a.cards || a.key.localeCompare(b.key));
}
