// Payments lookup: how the one search box is read, and which card the list shows.
// Pure logic only (no database).
import { describe, expect, it } from "vitest";
import { buildInvoiceWhere, parseInvoiceSearch } from "@/services/billing.service";
import { toInvoiceTableRow } from "@/components/admin/billing/invoice-row";

describe("parseInvoiceSearch", () => {
  it("reads letters as name / email words", () => {
    expect(parseInvoiceSearch("Jane Doe")).toEqual({ words: ["Jane", "Doe"], phoneDigits: null, last4: null, number: null });
    expect(parseInvoiceSearch("jane2@example.com").words).toEqual(["jane2@example.com"]);
  });

  it("reads a phone number however it is typed", () => {
    for (const typed of ["(502) 555-0142", "502-555-0142", "502.555.0142", "5025550142", "+1 502 555 0142", "1 (502) 555-0142"]) {
      expect(parseInvoiceSearch(typed), typed).toMatchObject({ words: [], phoneDigits: "5025550142" });
    }
  });

  it("reads four digits as a card last 4, the end of a phone number, or an invoice number", () => {
    expect(parseInvoiceSearch("4242")).toEqual({ words: [], phoneDigits: "4242", last4: "4242", number: 4242 });
  });

  it("reads a short number as an invoice number only", () => {
    expect(parseInvoiceSearch("12")).toEqual({ words: [], phoneDigits: null, last4: null, number: 12 });
  });

  it("ignores an empty search", () => {
    for (const blank of [undefined, null, "", "   "]) expect(parseInvoiceSearch(blank)).toEqual({ words: [], phoneDigits: null, last4: null, number: null });
  });
});

describe("buildInvoiceWhere", () => {
  it("always stays inside the location", () => {
    expect(buildInvoiceWhere({ locationId: "loc_1", q: "jane" }).locationId).toBe("loc_1");
    expect(buildInvoiceWhere({ locationId: "loc_1" })).toEqual({ locationId: "loc_1", AND: [] });
  });

  it("requires every word of a name to match", () => {
    const where = buildInvoiceWhere({ locationId: "loc_1", q: "jane doe" });
    expect(where.AND).toHaveLength(2);
  });

  it("looks a number up as a phone, a card, and an invoice number at once", () => {
    const where = buildInvoiceWhere({ locationId: "loc_1", q: "4242" }, ["m_1"]);
    expect(where.AND).toEqual([
      {
        OR: [
          { memberId: { in: ["m_1"] } },
          { charges: { some: { paymentMethod: { last4: "4242" } } } },
          { member: { paymentMethods: { some: { last4: "4242" } } } },
          { number: 4242 },
        ],
      },
    ]);
  });

  it("matches a full phone number only against the members found for it", () => {
    expect(buildInvoiceWhere({ locationId: "loc_1", q: "(502) 555-0142" }, ["m_1", "m_2"]).AND).toEqual([{ OR: [{ memberId: { in: ["m_1", "m_2"] } }] }]);
    // nobody has that number: the search finds nothing rather than everything
    expect(buildInvoiceWhere({ locationId: "loc_1", q: "(502) 555-0142" }, []).AND).toEqual([{ OR: [{ memberId: { in: [] } }] }]);
  });

  it("the Card last 4 filter covers the paying card and cards on file", () => {
    expect(buildInvoiceWhere({ locationId: "loc_1", last4: "5454" }).AND).toEqual([
      { OR: [{ charges: { some: { paymentMethod: { last4: "5454" } } } }, { member: { paymentMethods: { some: { last4: "5454" } } } }] },
    ]);
  });
});

describe("toInvoiceTableRow", () => {
  const base = {
    id: "inv_1",
    number: 1001,
    status: "PAID",
    description: "Monthly",
    totalCents: 10000,
    refundedCents: 0,
    dueDate: new Date("2026-11-01T00:00:00Z"),
    paidAt: new Date("2026-11-01T00:00:00Z"),
    attemptCount: 1,
    nextRetryAt: null,
    lastFailureReason: null,
    subscription: { plan: { name: "The Tin Cup" } },
  };
  const visa = { brand: "VISA", last4: "4242", isDefault: true, status: "ACTIVE" };
  const mc = { brand: "MASTERCARD", last4: "5454", isDefault: false, status: "ACTIVE" };
  const member = { id: "m_1", firstName: "Jane", lastName: "Doe", email: "jane@example.com", phone: "(502) 555-0142", status: "ACTIVE", paymentMethods: [mc, visa] };

  it("shows the card the payment was taken on", () => {
    const row = toInvoiceTableRow({ ...base, member, charges: [{ squarePaymentId: "sq_1", paymentMethod: { brand: "AMEX", last4: "0005" } }] });
    expect(row).toMatchObject({ card: "AMEX •••• 0005", cardOnFile: false, squarePaymentId: "sq_1", planName: "The Tin Cup" });
    expect(row.member.phone).toBe("(502) 555-0142");
  });

  it("falls back to the default card on file when the payment has no card (GymDesk imports)", () => {
    expect(toInvoiceTableRow({ ...base, member, charges: [{ squarePaymentId: null, paymentMethod: null }] })).toMatchObject({ card: "VISA •••• 4242", cardOnFile: true });
    expect(toInvoiceTableRow({ ...base, member, charges: [] })).toMatchObject({ card: "VISA •••• 4242", cardOnFile: true });
  });

  it("shows the card that was searched for", () => {
    expect(toInvoiceTableRow({ ...base, member, charges: [] }, { last4: "5454" })).toMatchObject({ card: "MASTERCARD •••• 5454", cardOnFile: true });
    // …unless the searched card is the one that paid
    const paid = toInvoiceTableRow({ ...base, member, charges: [{ squarePaymentId: "sq_1", paymentMethod: { brand: "MASTERCARD", last4: "5454" } }] }, { last4: "5454" });
    expect(paid).toMatchObject({ card: "MASTERCARD •••• 5454", cardOnFile: false });
  });

  it("shows no card when there is none", () => {
    expect(toInvoiceTableRow({ ...base, member: { ...member, paymentMethods: [] }, charges: [] })).toMatchObject({ card: null, cardOnFile: false });
  });

  describe("the card a retry would charge", () => {
    const overdue = { ...base, status: "PAST_DUE", paidAt: null, lastFailureReason: "PAN_FAILURE" };
    const retryCards = new Map([["m_1", { brand: "VISA", last4: "4242" }]]);
    const declinedOn = (card: { brand: string; last4: string }) => [{ squarePaymentId: null, status: "FAILED", paymentMethod: card }];

    it("is named on an overdue invoice, and is not the declined card when the default has since changed", () => {
      const row = toInvoiceTableRow({ ...overdue, member, charges: declinedOn(mc) }, { retryCards });
      // The Card column still shows the card that was declined; the retry goes to the default.
      expect(row).toMatchObject({ card: "MASTERCARD •••• 5454", retryCard: "VISA •••• 4242", retryCardDeclined: false });
    });

    it("is flagged when it is the same card that was just declined", () => {
      expect(toInvoiceTableRow({ ...overdue, member, charges: declinedOn(visa) }, { retryCards })).toMatchObject({ retryCard: "VISA •••• 4242", retryCardDeclined: true });
      // Same last four on a different brand is a different card.
      expect(toInvoiceTableRow({ ...overdue, member, charges: declinedOn({ brand: "MASTERCARD", last4: "4242" }) }, { retryCards }).retryCardDeclined).toBe(false);
    });

    it("is missing when the member has no card that can be charged", () => {
      expect(toInvoiceTableRow({ ...overdue, member, charges: [] }, { retryCards: new Map() })).toMatchObject({ card: "VISA •••• 4242", retryCard: null, retryCardDeclined: false });
      expect(toInvoiceTableRow({ ...overdue, status: "FAILED", member, charges: [] })).toMatchObject({ retryCard: null });
    });

    it("is not offered on an invoice that is not overdue", () => {
      for (const status of ["PAID", "SCHEDULED", "REFUNDED", "CANCELLED"]) expect(toInvoiceTableRow({ ...base, status, member, charges: [] }, { retryCards }).retryCard).toBeNull();
    });
  });
});
