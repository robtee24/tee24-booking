// Which Square card belongs to which imported card row. Pure logic only (no
// database, no Square). A wrong link would charge someone else's card, so the
// cases that must NOT link matter as much as the ones that do.
import { describe, expect, it } from "vitest";
import type { SquareCard, SquareCustomerRecord } from "@/lib/square";
import { identityMatch, isCardExpired, normalizeName, normalizePhone, pickDefaultAfterLinking, planCardLinks, summarizeCardLinks, type DefaultCandidate, type MatchAccount, type MatchMember, type MatchPaymentMethod } from "@/lib/square-card-match";

const NOW = new Date("2026-12-10T12:00:00Z");
const LOU = "loc_louisville";
const CLK = "loc_clarksville";

const member = (over: Partial<MatchMember> = {}): MatchMember => ({ id: "m1", locationId: LOU, firstName: "Jane", lastName: "Doe", email: "jane@example.com", phone: "(502) 555-0142", ...over });
const pm = (over: Partial<MatchPaymentMethod> = {}): MatchPaymentMethod => ({ id: "pm1", memberId: "m1", last4: "4242", expMonth: 8, expYear: 2028, isDefault: true, status: "ACTIVE", squareCardId: null, ...over });
const card = (over: Partial<SquareCard> = {}): SquareCard => ({ id: "ccof:1", brand: "VISA", last4: "4242", expMonth: 8, expYear: 2028, enabled: true, customerId: "cust1", merchantId: "M_LOU", cardholderName: null, fingerprint: "fp1", ...over });
const customer = (over: Partial<SquareCustomerRecord> = {}): SquareCustomerRecord => ({ id: "cust1", email: "jane@example.com", phone: null, givenName: "Jane", familyName: "Doe", referenceId: null, ...over });
const account = (locationId: string, cards: SquareCard[], customers: SquareCustomerRecord[]): MatchAccount => ({ locationId, slug: locationId === LOU ? "louisville" : "clarksville", merchantId: locationId === LOU ? "M_LOU" : "M_CLK", cards, customers });

const plan = (input: { members?: MatchMember[]; paymentMethods?: MatchPaymentMethod[]; accounts: MatchAccount[]; linkedCardIds?: string[] }) =>
  planCardLinks({ members: input.members ?? [member()], paymentMethods: input.paymentMethods ?? [pm()], accounts: input.accounts, linkedCardIds: input.linkedCardIds, now: NOW });

describe("normalizing", () => {
  it("compares phone numbers by their last ten digits", () => {
    expect(normalizePhone("+1 (502) 555-0142")).toBe("5025550142");
    expect(normalizePhone("502.555.0142")).toBe("5025550142");
    expect(normalizePhone("555-0142")).toBe("");
    expect(normalizePhone(null)).toBe("");
  });

  it("compares names without case, punctuation or extra spaces", () => {
    expect(normalizeName(" Mary-Jane ", "O'Brien")).toBe("maryjane obrien");
    expect(normalizeName("JANE  DOE")).toBe("jane doe");
    expect(normalizeName(null, undefined)).toBe("");
  });

  it("treats a card as good through the end of its expiry month", () => {
    expect(isCardExpired({ expMonth: 12, expYear: 2026 }, NOW)).toBe(false);
    expect(isCardExpired({ expMonth: 11, expYear: 2026 }, NOW)).toBe(true);
    expect(isCardExpired({ expMonth: 1, expYear: 27 }, NOW)).toBe(false);
  });
});

describe("identityMatch", () => {
  it("reports every way the Square customer is the member", () => {
    expect(identityMatch(member(), card({ cardholderName: "JANE DOE" }), customer({ email: "JANE@Example.com ", phone: "+15025550142" }))).toEqual(["email", "phone", "name", "cardholder"]);
  });

  it("does not match on a blank email, phone or name", () => {
    expect(identityMatch(member({ email: null, phone: null, firstName: "", lastName: "" }), card(), customer({ email: null, givenName: null, familyName: null }))).toEqual([]);
  });

  it("does not match on a first name alone", () => {
    expect(identityMatch(member({ email: null, phone: null, lastName: "" }), card({ cardholderName: "Jane" }), customer({ email: null, givenName: "Jane", familyName: null }))).toEqual([]);
  });
});

describe("planCardLinks", () => {
  it("links a card found in the member's own location's account", () => {
    const [row] = plan({ accounts: [account(LOU, [card()], [customer()]), account(CLK, [], [])] });
    expect(row).toMatchObject({ outcome: "LINK_HOME", squareCardId: "ccof:1", squareCustomerId: "cust1", merchantId: "M_LOU", accountLocationId: LOU, matchedBy: ["email", "name"] });
    expect(row.alsoInOtherAccount).toBeUndefined();
  });

  it("uses another location's account as the backup when the home account does not have the card", () => {
    const [row] = plan({ accounts: [account(LOU, [], []), account(CLK, [card({ id: "ccof:clk", merchantId: "M_CLK" })], [customer()])] });
    expect(row).toMatchObject({ outcome: "LINK_OTHER", squareCardId: "ccof:clk", merchantId: "M_CLK", accountLocationId: CLK, accountSlug: "clarksville" });
  });

  it("prefers the home account when the card is in both, and says so", () => {
    const [row] = plan({ accounts: [account(LOU, [card()], [customer()]), account(CLK, [card({ id: "ccof:clk", merchantId: "M_CLK" })], [customer()])] });
    expect(row).toMatchObject({ outcome: "LINK_HOME", squareCardId: "ccof:1", alsoInOtherAccount: true });
  });

  it("accepts a two-digit expiry year on the imported row", () => {
    const [row] = plan({ paymentMethods: [pm({ expYear: 28 })], accounts: [account(LOU, [card()], [customer()])] });
    expect(row.outcome).toBe("LINK_HOME");
  });

  it("does not link a card with a different expiry", () => {
    const [row] = plan({ accounts: [account(LOU, [card({ expMonth: 9 })], [customer()])] });
    expect(row.outcome).toBe("NOT_FOUND");
  });

  it("does not link a disabled card", () => {
    const [row] = plan({ accounts: [account(LOU, [card({ enabled: false })], [customer()])] });
    expect(row.outcome).toBe("NOT_FOUND");
  });

  it("does not link an expired card", () => {
    const [row] = plan({ paymentMethods: [pm({ expMonth: 3, expYear: 2026 })], accounts: [account(LOU, [card({ expMonth: 3, expYear: 2026 })], [customer()])] });
    expect(row).toMatchObject({ outcome: "NOT_FOUND", note: "the card Square holds has expired" });
  });

  it("never links the same card number held by a different person", () => {
    const [row] = plan({ accounts: [account(LOU, [card()], [customer({ email: "someone@else.com", givenName: "Sam", familyName: "Smith" })])] });
    expect(row.outcome).toBe("OTHER_PERSON");
    expect(row.squareCardId).toBeUndefined();
  });

  it("links on the name printed on the card when the Square customer has no details", () => {
    const [row] = plan({ accounts: [account(LOU, [card({ cardholderName: "Jane Doe" })], [customer({ email: null, givenName: null, familyName: null })])] });
    expect(row).toMatchObject({ outcome: "LINK_HOME", matchedBy: ["cardholder"] });
  });

  it("needs an email or phone match when the imported row has no expiry", () => {
    const noExpiry = pm({ expMonth: null, expYear: null });
    const byName = plan({ paymentMethods: [noExpiry], accounts: [account(LOU, [card()], [customer({ email: null })])] });
    expect(byName[0].outcome).toBe("AMBIGUOUS");
    const byEmail = plan({ paymentMethods: [noExpiry], accounts: [account(LOU, [card()], [customer()])] });
    expect(byEmail[0].outcome).toBe("LINK_HOME");
  });

  it("treats the same card saved twice as one card", () => {
    const [row] = plan({ accounts: [account(LOU, [card({ id: "ccof:b" }), card({ id: "ccof:a" })], [customer()])] });
    expect(row).toMatchObject({ outcome: "LINK_HOME", squareCardId: "ccof:a" });
  });

  it("refuses to choose between two different cards that both fit", () => {
    const [row] = plan({ accounts: [account(LOU, [card({ id: "ccof:a", fingerprint: "fpA" }), card({ id: "ccof:b", fingerprint: "fpB" })], [customer()])] });
    expect(row.outcome).toBe("AMBIGUOUS");
    expect(row.squareCardId).toBeUndefined();
  });

  it("does not fall back to another account when the home account is unclear", () => {
    const [row] = plan({
      accounts: [
        account(LOU, [card({ id: "ccof:a", fingerprint: "fpA" }), card({ id: "ccof:b", fingerprint: "fpB" })], [customer()]),
        account(CLK, [card({ id: "ccof:clk", merchantId: "M_CLK" })], [customer()]),
      ],
    });
    expect(row.outcome).toBe("AMBIGUOUS");
  });

  it("gives one Square card to one card row only: the surest match, then the default card", () => {
    const rows = plan({
      members: [member(), member({ id: "m2", email: "other@example.com", phone: null })],
      paymentMethods: [pm({ id: "pmA", memberId: "m2" }), pm({ id: "pmB", memberId: "m1" })],
      accounts: [account(LOU, [card({ cardholderName: "Jane Doe" })], [customer()])],
    });
    // m2 matches only by name (customer "Jane Doe"); m1 also matches by email.
    expect(rows.find((r) => r.paymentMethodId === "pmB")!.outcome).toBe("LINK_HOME");
    expect(rows.find((r) => r.paymentMethodId === "pmA")!.outcome).toBe("TAKEN");

    const twins = plan({ paymentMethods: [pm({ id: "pmA", isDefault: false }), pm({ id: "pmB", isDefault: true })], accounts: [account(LOU, [card()], [customer()])] });
    expect(twins.map((r) => [r.paymentMethodId, r.outcome])).toEqual([["pmA", "TAKEN"], ["pmB", "LINK_HOME"]]);
  });

  it("never reuses a Square card that is already linked", () => {
    const [row] = plan({ accounts: [account(LOU, [card()], [customer()])], linkedCardIds: ["ccof:1"] });
    expect(row.outcome).toBe("TAKEN");
  });

  it("leaves alone rows that already have a token, expired rows, and rows with no card number", () => {
    const rows = plan({
      paymentMethods: [pm({ id: "linked", squareCardId: "ccof:x" }), pm({ id: "expired", status: "EXPIRED" }), pm({ id: "blank", last4: null })],
      accounts: [account(LOU, [card()], [customer()])],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paymentMethodId: "blank", outcome: "NOT_FOUND" });
  });

  it("looks only in other accounts when the member's location has no Square connection", () => {
    const [row] = plan({ accounts: [account(CLK, [card({ merchantId: "M_CLK" })], [customer()])] });
    expect(row).toMatchObject({ outcome: "LINK_OTHER", accountLocationId: CLK });
  });
});

describe("pickDefaultAfterLinking", () => {
  const c = (id: string, over: Partial<DefaultCandidate> = {}): DefaultCandidate => ({ id, isDefault: false, status: "ACTIVE", chargeable: false, linkedNow: null, ...over });

  it("leaves a default card that can be charged alone", () => {
    expect(pickDefaultAfterLinking([c("a", { isDefault: true, chargeable: true, linkedNow: "HOME" }), c("b", { chargeable: true, linkedNow: "HOME" })])).toBeNull();
    expect(pickDefaultAfterLinking([c("a", { isDefault: true, chargeable: true }), c("b", { chargeable: true, linkedNow: "HOME" })])).toBeNull();
  });

  it("moves the default to a card linked in this run when the default cannot be charged", () => {
    expect(pickDefaultAfterLinking([c("a", { isDefault: true }), c("b", { chargeable: true, linkedNow: "HOME" })])).toBe("b");
  });

  it("prefers the card in the member's own location's account", () => {
    expect(pickDefaultAfterLinking([c("a", { isDefault: true }), c("b", { chargeable: true, linkedNow: "OTHER" }), c("c", { chargeable: true, linkedNow: "HOME" })])).toBe("c");
  });

  it("picks a linked card when the member has no default, or only an expired one", () => {
    expect(pickDefaultAfterLinking([c("a"), c("b", { chargeable: true, linkedNow: "OTHER" })])).toBe("b");
    expect(pickDefaultAfterLinking([c("a", { isDefault: true, status: "EXPIRED", chargeable: true }), c("b", { chargeable: true, linkedNow: "HOME" })])).toBe("b");
  });

  it("does nothing when no card was linked in this run", () => {
    expect(pickDefaultAfterLinking([c("a", { isDefault: true }), c("b", { chargeable: true })])).toBeNull();
    expect(pickDefaultAfterLinking([c("a", { isDefault: true }), c("b", { chargeable: true, linkedNow: "HOME", status: "EXPIRED" })])).toBeNull();
  });
});

describe("summarizeCardLinks", () => {
  it("counts outcomes and the strongest evidence behind each link", () => {
    const rows = plan({
      members: [member(), member({ id: "m2", firstName: "Sam", lastName: "Smith", email: null, phone: null }), member({ id: "m3", firstName: "Al", lastName: "Jones", email: "al@example.com", phone: null })],
      paymentMethods: [pm(), pm({ id: "pm2", memberId: "m2", last4: "1111" }), pm({ id: "pm3", memberId: "m3", last4: "9999" })],
      accounts: [
        account(LOU, [card(), card({ id: "ccof:2", last4: "1111", customerId: "cust2", fingerprint: "fp2" })], [customer(), customer({ id: "cust2", email: null, givenName: "Sam", familyName: "Smith" })]),
        account(CLK, [card({ id: "ccof:clk", merchantId: "M_CLK" })], [customer()]),
      ],
    });
    expect(summarizeCardLinks(rows)).toEqual({ total: 3, LINK_HOME: 2, LINK_OTHER: 0, NOT_FOUND: 1, OTHER_PERSON: 0, AMBIGUOUS: 0, TAKEN: 0, alsoInOtherAccount: 1, byMatch: { email: 1, phone: 0, name: 1, cardholder: 0 } });
  });
});
