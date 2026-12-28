import { describe, expect, it } from "vitest";
import { canRemoveCard, cardChargeable, cardExpired, cardHealth, hasValidCard, laterExpiryAtSquare, monthsUntilExpiry, noChargeableCardReason, validCardWhere, type CardLike, type NamedCard } from "./card-health";

const NOW = new Date("2026-12-10T12:00:00Z");
const card = (over: Partial<CardLike> = {}): CardLike => ({ status: "ACTIVE", squareCardId: "ccof:1", expMonth: 6, expYear: 2028, ...over });

describe("cardExpired", () => {
  it("is good through the end of its expiry month", () => {
    expect(cardExpired(card({ expMonth: 12, expYear: 2026 }), NOW)).toBe(false);
    expect(cardExpired(card({ expMonth: 11, expYear: 2026 }), NOW)).toBe(true);
    expect(cardExpired(card({ expMonth: 1, expYear: 2027 }), NOW)).toBe(false);
    expect(cardExpired(card({ expMonth: 12, expYear: 2025 }), NOW)).toBe(true);
  });
  it("trusts an EXPIRED status and tolerates a missing expiry", () => {
    expect(cardExpired(card({ status: "EXPIRED" }), NOW)).toBe(true);
    expect(cardExpired(card({ expMonth: null, expYear: null }), NOW)).toBe(false);
  });
});

describe("cardHealth", () => {
  it("has no card", () => expect(cardHealth([], NOW)).toBe("NONE"));
  it("is fine with one chargeable card among bad ones", () => {
    expect(cardHealth([card({ status: "EXPIRED" }), card({ squareCardId: null }), card()], NOW)).toBe("OK");
  });
  it("does not count a card Square does not hold", () => {
    expect(cardChargeable(card({ squareCardId: null }), NOW)).toBe(false);
    expect(cardHealth([card({ squareCardId: null })], NOW)).toBe("NOT_LINKED");
  });
  it("reports expired when every card is out of date", () => {
    expect(cardHealth([card({ expMonth: 3, expYear: 2025 }), card({ status: "EXPIRED", squareCardId: null })], NOW)).toBe("EXPIRED");
  });
  it("prefers 're-enter' over 'expired' when one card is merely unlinked", () => {
    expect(cardHealth([card({ expMonth: 3, expYear: 2025 }), card({ squareCardId: null })], NOW)).toBe("NOT_LINKED");
  });
  it("flags a card that is only failing, but still counts it as on file", () => {
    expect(cardHealth([card({ status: "FAILING" })], NOW)).toBe("FAILING");
    expect(hasValidCard("FAILING")).toBe(true);
    expect(hasValidCard("NOT_LINKED")).toBe(false);
    expect(cardHealth([card({ status: "FAILING" }), card()], NOW)).toBe("OK");
  });
});

describe("monthsUntilExpiry", () => {
  it("counts whole months", () => {
    expect(monthsUntilExpiry({ expMonth: 12, expYear: 2026 }, NOW)).toBe(0);
    expect(monthsUntilExpiry({ expMonth: 2, expYear: 2027 }, NOW)).toBe(2);
    expect(monthsUntilExpiry({ expMonth: null, expYear: null }, NOW)).toBeNull();
  });
});

describe("validCardWhere", () => {
  it("asks for a Square token and an unexpired date", () => {
    const w = validCardWhere(NOW);
    expect(w.squareCardId).toEqual({ not: null });
    expect(w.status).toEqual({ not: "EXPIRED" });
    expect(w.OR).toEqual([{ expYear: null }, { expYear: { gt: 2026 } }, { expYear: 2026, OR: [{ expMonth: null }, { expMonth: { gte: 12 } }] }]);
  });
});

describe("canRemoveCard", () => {
  const withId = (id: string, over: Partial<CardLike> = {}) => ({ id, ...card(over) });
  it("keeps the only card", () => expect(canRemoveCard([withId("a")], "a", NOW)).toBe(false));
  it("lets either of two good cards go", () => {
    const cards = [withId("a"), withId("b")];
    expect(canRemoveCard(cards, "a", NOW)).toBe(true);
    expect(canRemoveCard(cards, "b", NOW)).toBe(true);
  });
  it("keeps the one good card among cards that cannot be charged", () => {
    const cards = [withId("good"), withId("expired", { status: "EXPIRED" }), withId("record", { squareCardId: null }), withId("old", { expMonth: 11, expYear: 2026 })];
    expect(canRemoveCard(cards, "good", NOW)).toBe(false);
    expect(canRemoveCard(cards, "expired", NOW)).toBe(true);
    expect(canRemoveCard(cards, "record", NOW)).toBe(true);
    expect(canRemoveCard(cards, "old", NOW)).toBe(true);
  });
  it("counts a card that is being declined as still on file", () => {
    expect(canRemoveCard([withId("a"), withId("b", { status: "FAILING" })], "a", NOW)).toBe(true);
  });
});

describe("noChargeableCardReason", () => {
  const named = (over: Partial<NamedCard> = {}): NamedCard => ({ ...card(), brand: "VISA", last4: "7368", ...over });

  it("names a card that has expired instead of saying there is none", () => {
    // A member's only card, imported from the old system, ran out the month before his renewal.
    expect(noChargeableCardReason([named({ status: "EXPIRED", squareCardId: null, expMonth: 11, expYear: 2026 })], NOW)).toBe("Card expired (VISA •••• 7368, 11/2026)");
    // Expired by its date, before the nightly job has marked it.
    expect(noChargeableCardReason([named({ expMonth: 11, expYear: 2026 })], NOW)).toBe("Card expired (VISA •••• 7368, 11/2026)");
  });
  it("names the member's default card, or else the one that lasted longest", () => {
    const old = named({ status: "EXPIRED", last4: "1111", expMonth: 3, expYear: 2025 });
    const recent = named({ status: "EXPIRED", last4: "2222", expMonth: 10, expYear: 2026 });
    expect(noChargeableCardReason([old, recent], NOW)).toBe("Card expired (VISA •••• 2222, 10/2026)");
    expect(noChargeableCardReason([{ ...old, isDefault: true }, recent], NOW)).toBe("Card expired (VISA •••• 1111, 3/2025)");
  });
  it("says a listed card that Square does not hold must be entered again", () => {
    expect(noChargeableCardReason([named({ squareCardId: null, brand: "MASTERCARD", last4: "8191", expMonth: 1, expYear: 2030 })], NOW)).toBe("Card must be re-entered (MASTERCARD •••• 8191)");
    // An expired card beside it does not change the answer: the live one is the one to fix.
    expect(noChargeableCardReason([named({ status: "EXPIRED" }), named({ squareCardId: null, last4: "5217" })], NOW)).toBe("Card must be re-entered (VISA •••• 5217)");
  });
  it("says no card on file only when there is none", () => {
    expect(noChargeableCardReason([], NOW)).toBe("No card on file");
  });
  it("copes with a card that has no brand, number or date on record", () => {
    expect(noChargeableCardReason([named({ status: "EXPIRED", brand: null, last4: null, expMonth: null, expYear: null })], NOW)).toBe("Card expired (Card •••• ????)");
  });
});

describe("laterExpiryAtSquare", () => {
  it("takes Square's date when the bank has reissued the card", () => {
    expect(laterExpiryAtSquare({ expMonth: 12, expYear: 2026 }, { expMonth: 12, expYear: 2030, enabled: true })).toEqual({ expMonth: 12, expYear: 2030 });
    expect(laterExpiryAtSquare({ expMonth: 11, expYear: 2026 }, { expMonth: 12, expYear: 2026, enabled: true })).toEqual({ expMonth: 12, expYear: 2026 });
    expect(laterExpiryAtSquare({ expMonth: null, expYear: null }, { expMonth: 1, expYear: 2031, enabled: true })).toEqual({ expMonth: 1, expYear: 2031 });
  });
  it("changes nothing when Square has the same date, an earlier one, a disabled card or no answer", () => {
    expect(laterExpiryAtSquare({ expMonth: 11, expYear: 2026 }, { expMonth: 11, expYear: 2026, enabled: true })).toBeNull();
    expect(laterExpiryAtSquare({ expMonth: 11, expYear: 2026 }, { expMonth: 6, expYear: 2026, enabled: true })).toBeNull();
    expect(laterExpiryAtSquare({ expMonth: 12, expYear: 2026 }, { expMonth: 12, expYear: 2030, enabled: false })).toBeNull();
    expect(laterExpiryAtSquare({ expMonth: 12, expYear: 2026 }, { expMonth: 0, expYear: 0, enabled: true })).toBeNull();
    expect(laterExpiryAtSquare({ expMonth: 12, expYear: 2026 }, null)).toBeNull();
  });
});
