/**
 * Matching the cards the console lists for a member to the cards Square already
 * holds for that person.
 *
 * GymDesk billed through Square, so members' customers and cards on file already
 * exist in the Square accounts. The console imported the cards as display-only
 * rows (brand, last 4, expiry) with no Square token, which means it cannot charge
 * them. This module decides, for each such row, which Square card it is.
 *
 * Pure: no database, no network. `services/square-card-link.service.ts` does the I/O.
 *
 * A Square card is the member's card when BOTH hold:
 *   1. it is the same card — same last 4 and same expiry, enabled, not expired;
 *   2. it belongs to the same person — the Square customer has the member's email
 *      or phone or full name, or the name on the card is the member's name.
 *
 * Where it is looked for: the member's own location's account first; every other
 * connected account is the backup, for members who joined at the other location,
 * moved, or were merged across locations.
 *
 * Anything short of one clear answer is left unlinked and reported, never guessed:
 * a wrong link would charge someone else's card.
 */
import type { SquareCard, SquareCustomerRecord } from "@/lib/square";

export type MatchMember = {
  id: string;
  locationId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
};

export type MatchPaymentMethod = {
  id: string;
  memberId: string;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  status: string;
  squareCardId: string | null;
};

export type MatchAccount = {
  /** The Tee24 location this Square account is connected to. */
  locationId: string;
  slug: string;
  merchantId: string | null;
  cards: SquareCard[];
  customers: SquareCustomerRecord[];
};

export type MatchedBy = "email" | "phone" | "name" | "cardholder";

export type CardLinkOutcome =
  /** Found in the member's own location's account. */
  | "LINK_HOME"
  /** Found only in another connected account (the backup). */
  | "LINK_OTHER"
  /** Square has no enabled, unexpired card with this number and expiry. */
  | "NOT_FOUND"
  /** Square has this card, but under a different person. */
  | "OTHER_PERSON"
  /** More than one different card fits; cannot tell which. */
  | "AMBIGUOUS"
  /** The matching Square card is already linked to another card row. */
  | "TAKEN";

export type CardLinkPlanRow = {
  paymentMethodId: string;
  memberId: string;
  homeLocationId: string;
  isDefault: boolean;
  outcome: CardLinkOutcome;
  /** For LINK_HOME / LINK_OTHER (and TAKEN, to show what it collided with). */
  squareCardId?: string;
  squareCustomerId?: string | null;
  merchantId?: string | null;
  accountLocationId?: string;
  accountSlug?: string;
  matchedBy?: MatchedBy[];
  /** LINK_HOME only: the card also exists in another account. */
  alsoInOtherAccount?: boolean;
  note?: string;
};

const STRENGTH: Record<MatchedBy, number> = { email: 3, phone: 3, name: 2, cardholder: 1 };

export function normalizeEmail(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase();
}

/** Last ten digits, or "" when there are not ten. */
export function normalizePhone(s: string | null | undefined): string {
  const d = (s ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

/** Lower-case letters and single spaces only: "O'Brien-Smith, Jr." → "obriensmith jr". */
export function normalizeName(...parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (p ?? "").toLowerCase().replace(/[^a-z\s]/g, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Square returns four-digit years; imported rows sometimes hold two. */
function sameExpiry(pm: MatchPaymentMethod, card: SquareCard): boolean {
  return Number(card.expMonth) === Number(pm.expMonth) && Number(card.expYear) % 100 === Number(pm.expYear) % 100;
}

export function isCardExpired(card: Pick<SquareCard, "expMonth" | "expYear">, now: Date): boolean {
  if (!card.expMonth || !card.expYear) return false;
  const year = card.expYear < 100 ? 2000 + card.expYear : card.expYear;
  return year < now.getFullYear() || (year === now.getFullYear() && card.expMonth < now.getMonth() + 1);
}

/** How (if at all) a Square card's owner is the member. */
export function identityMatch(member: MatchMember, card: SquareCard, customer: SquareCustomerRecord | undefined): MatchedBy[] {
  const by: MatchedBy[] = [];
  const email = normalizeEmail(member.email);
  const phone = normalizePhone(member.phone);
  const name = normalizeName(member.firstName, member.lastName);
  if (customer) {
    if (email && normalizeEmail(customer.email) === email) by.push("email");
    if (phone && normalizePhone(customer.phone) === phone) by.push("phone");
    if (name && name.includes(" ") && normalizeName(customer.givenName, customer.familyName) === name) by.push("name");
  }
  if (name && name.includes(" ") && normalizeName(card.cardholderName) === name) by.push("cardholder");
  return by;
}

const strengthOf = (by: MatchedBy[]) => by.reduce((m, b) => Math.max(m, STRENGTH[b]), 0);

type Candidate = { card: SquareCard; by: MatchedBy[] };

/** What one account holds for one card row. */
function lookInAccount(
  member: MatchMember,
  pm: MatchPaymentMethod,
  account: MatchAccount,
  customers: Map<string, SquareCustomerRecord>,
  now: Date,
): { kind: "none" } | { kind: "other-person" } | { kind: "expired" } | { kind: "ambiguous"; why: string } | { kind: "match"; pick: Candidate } {
  const hasExpiry = Boolean(pm.expMonth && pm.expYear);
  let sameCardOtherPerson = false;
  let sameCardExpired = false;
  let tooWeak = false;
  const candidates: Candidate[] = [];
  for (const card of account.cards) {
    if (!card.enabled || card.last4 !== pm.last4) continue;
    if (hasExpiry && !sameExpiry(pm, card)) continue;
    const by = identityMatch(member, card, card.customerId ? customers.get(card.customerId) : undefined);
    if (!by.length) {
      sameCardOtherPerson = true;
      continue;
    }
    // Without an expiry on record the last 4 alone is weak evidence that it is the
    // same card: a name is not enough then, it takes the member's email or phone.
    if (!hasExpiry && strengthOf(by) < STRENGTH.email) {
      tooWeak = true;
      continue;
    }
    if (isCardExpired(card, now)) {
      sameCardExpired = true;
      continue;
    }
    candidates.push({ card, by });
  }
  if (!candidates.length) return tooWeak ? { kind: "ambiguous", why: "only the name matches and there is no expiry on record to confirm it is the same card" } : sameCardExpired ? { kind: "expired" } : sameCardOtherPerson ? { kind: "other-person" } : { kind: "none" };
  // The same physical card saved more than once has one fingerprint: any copy will do.
  const distinct = new Set(candidates.map((c) => c.card.fingerprint || c.card.id));
  if (distinct.size > 1) return { kind: "ambiguous", why: "more than one different card fits" };
  const pick = [...candidates].sort((a, b) => strengthOf(b.by) - strengthOf(a.by) || a.card.id.localeCompare(b.card.id))[0];
  return { kind: "match", pick };
}

/**
 * Decide what to do with every card row that has no Square token yet.
 *
 * `linkedCardIds` are Square card ids already attached to some card row; they are
 * never handed out again (the column is unique).
 */
export function planCardLinks(input: {
  members: MatchMember[];
  paymentMethods: MatchPaymentMethod[];
  accounts: MatchAccount[];
  linkedCardIds?: Iterable<string>;
  now?: Date;
}): CardLinkPlanRow[] {
  const now = input.now ?? new Date();
  const members = new Map(input.members.map((m) => [m.id, m]));
  const customersByAccount = new Map(input.accounts.map((a) => [a.locationId, new Map(a.customers.map((c) => [c.id, c]))]));
  const rows: CardLinkPlanRow[] = [];

  for (const pm of input.paymentMethods) {
    if (pm.squareCardId || pm.status === "EXPIRED") continue;
    const member = members.get(pm.memberId);
    if (!member) continue;
    const base = { paymentMethodId: pm.id, memberId: pm.memberId, homeLocationId: member.locationId, isDefault: pm.isDefault };
    if (!pm.last4) {
      rows.push({ ...base, outcome: "NOT_FOUND", note: "no card number on record" });
      continue;
    }

    const looks = input.accounts.map((account) => ({ account, look: lookInAccount(member, pm, account, customersByAccount.get(account.locationId)!, now) }));
    const home = looks.find((l) => l.account.locationId === member.locationId);
    const others = looks.filter((l) => l.account.locationId !== member.locationId);
    const otherMatches = others.filter((l) => l.look.kind === "match");
    const link = (l: (typeof looks)[number], outcome: "LINK_HOME" | "LINK_OTHER", extra: Partial<CardLinkPlanRow> = {}): CardLinkPlanRow => {
      const { pick } = l.look as { kind: "match"; pick: Candidate };
      return {
        ...base,
        outcome,
        squareCardId: pick.card.id,
        squareCustomerId: pick.card.customerId ?? null,
        merchantId: l.account.merchantId ?? pick.card.merchantId ?? null,
        accountLocationId: l.account.locationId,
        accountSlug: l.account.slug,
        matchedBy: pick.by,
        ...extra,
      };
    };

    if (home?.look.kind === "match") rows.push(link(home, "LINK_HOME", otherMatches.length ? { alsoInOtherAccount: true } : {}));
    else if (home?.look.kind === "ambiguous") rows.push({ ...base, outcome: "AMBIGUOUS", note: `${home.look.why} (${home.account.slug} account)` });
    else if (otherMatches.length === 1) rows.push(link(otherMatches[0], "LINK_OTHER"));
    else if (otherMatches.length > 1) rows.push({ ...base, outcome: "AMBIGUOUS", note: "found in more than one other account" });
    else if (others.some((l) => l.look.kind === "ambiguous")) {
      const l = others.find((o) => o.look.kind === "ambiguous")!;
      rows.push({ ...base, outcome: "AMBIGUOUS", note: `${(l.look as { why: string }).why} (${l.account.slug} account)` });
    }
    else if (looks.some((l) => l.look.kind === "expired")) rows.push({ ...base, outcome: "NOT_FOUND", note: "the card Square holds has expired" });
    else if (looks.some((l) => l.look.kind === "other-person")) rows.push({ ...base, outcome: "OTHER_PERSON" });
    else rows.push({ ...base, outcome: "NOT_FOUND" });
  }

  // One Square card can back only one card row. When several rows want it, the
  // surest identity wins, then the member's default card; the rest are reported.
  const taken = new Set(input.linkedCardIds ?? []);
  const isLink = (r: CardLinkPlanRow) => r.outcome === "LINK_HOME" || r.outcome === "LINK_OTHER";
  const claims = new Map<string, CardLinkPlanRow[]>();
  for (const r of rows) if (isLink(r)) claims.set(r.squareCardId!, [...(claims.get(r.squareCardId!) ?? []), r]);
  for (const [cardId, claimants] of claims) {
    const ordered = [...claimants].sort(
      (a, b) => strengthOf(b.matchedBy ?? []) - strengthOf(a.matchedBy ?? []) || Number(b.isDefault) - Number(a.isDefault) || a.paymentMethodId.localeCompare(b.paymentMethodId),
    );
    const losers = taken.has(cardId) ? ordered : ordered.slice(1);
    for (const r of losers) {
      r.outcome = "TAKEN";
      r.note = taken.has(cardId) ? "that Square card is already linked to another card on file" : `that Square card is being linked to another card on file (${ordered[0].paymentMethodId})`;
    }
  }
  return rows;
}

/** One of a member's cards as it stands once the links are stored. */
export type DefaultCandidate = {
  id: string;
  isDefault: boolean;
  status: string;
  /** Has a Square token. */
  chargeable: boolean;
  /** Linked in this run: in the member's own location's account, in another account, or not at all. */
  linkedNow: "HOME" | "OTHER" | null;
};

/**
 * Which card should become the member's default after linking, or null to leave
 * things as they are. Only when the default card cannot be charged and a card
 * linked in this run can: the home-account card first, then one in another account.
 * A default that can be charged is never replaced.
 */
export function pickDefaultAfterLinking(cards: DefaultCandidate[]): string | null {
  const live = cards.filter((c) => c.status !== "EXPIRED");
  if (live.some((c) => c.isDefault && c.chargeable)) return null;
  const linked = live.filter((c) => c.linkedNow && c.chargeable);
  if (!linked.length) return null;
  return [...linked].sort((a, b) => Number(b.linkedNow === "HOME") - Number(a.linkedNow === "HOME") || a.id.localeCompare(b.id))[0].id;
}

export type CardLinkSummary = Record<CardLinkOutcome, number> & { total: number; alsoInOtherAccount: number; byMatch: Record<MatchedBy, number> };

/** Counts for a set of plan rows; `byMatch` counts links by their strongest evidence. */
export function summarizeCardLinks(rows: CardLinkPlanRow[]): CardLinkSummary {
  const s: CardLinkSummary = { total: rows.length, LINK_HOME: 0, LINK_OTHER: 0, NOT_FOUND: 0, OTHER_PERSON: 0, AMBIGUOUS: 0, TAKEN: 0, alsoInOtherAccount: 0, byMatch: { email: 0, phone: 0, name: 0, cardholder: 0 } };
  for (const r of rows) {
    s[r.outcome]++;
    if (r.alsoInOtherAccount) s.alsoInOtherAccount++;
    if ((r.outcome === "LINK_HOME" || r.outcome === "LINK_OTHER") && r.matchedBy?.length) {
      const best = (["email", "phone", "name", "cardholder"] as const).find((k) => r.matchedBy!.includes(k))!;
      s.byMatch[best]++;
    }
  }
  return s;
}
