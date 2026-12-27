import { describe, expect, it } from "vitest";
import { canRemoveCard, cardChargeable, cardExpired, cardHealth, hasValidCard, monthsUntilExpiry, validCardWhere, type CardLike } from "./card-health";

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
