// The pay page a new member lands on when their card was declined at signup (the second try on
// the signup form, and the link in the email). Paying there used to charge the card once and
// keep nothing, so the first renewal had no card to charge.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = {
  invoice: null as Record<string, unknown> | null,
  charged: [] as Array<{ invoiceId: string; sourceId: string }>,
  kept: [] as Array<{ invoiceId: string; squarePaymentId: string | null; card?: unknown }>,
  keepResult: "saved" as "saved" | "already-on-file" | "failed" | Error,
  vaulted: [] as string[],
  approved: true,
};

vi.mock("@/lib/db", () => ({ getPrisma: () => ({ invoice: { findUnique: async () => state.invoice } }) }));
vi.mock("@/lib/square", async (original) => ({
  ...(await original<typeof import("@/lib/square")>()),
  isSquareConfigured: async () => true,
  getSquarePublicConfig: async () => ({ configured: true }),
}));
vi.mock("@/services/discount.service", () => ({ applyDiscountCodeToInvoice: async () => ({}) }));
vi.mock("@/services/billing.service", async (original) => ({
  ...(await original<typeof import("@/services/billing.service")>()),
  chargeInvoiceWithSource: async (input: { invoiceId: string; sourceId: string }) => {
    state.charged.push({ invoiceId: input.invoiceId, sourceId: input.sourceId });
    if (state.invoice && state.approved) state.invoice.status = "PAID";
    return { succeeded: state.approved, receiptUrl: "https://squareup.com/receipt/1", charge: { squarePaymentId: "pay_1" }, card: { brand: "VISA", last4: "4242" } };
  },
  keepCardFromSignupPayment: async (input: { invoiceId: string; squarePaymentId: string | null; card?: unknown }) => {
    state.kept.push(input);
    if (state.keepResult instanceof Error) throw state.keepResult;
    return state.keepResult;
  },
  vaultCard: async (input: { sourceId: string }) => {
    state.vaulted.push(input.sourceId);
    return { brand: "MASTERCARD", last4: "5555" };
  },
}));

import { GET, POST } from "./route";

const invoice = (over: Record<string, unknown> = {}) => ({
  id: "inv1", number: 1234, status: "FAILED", description: "McAvoy — signup", dueDate: new Date(), paidAt: null, memberId: "m1", locationId: "loc1",
  subtotalCents: 9900, discountCents: 0, taxCents: 0, surchargeCents: 0, totalCents: 9900, refundedCents: 0,
  lineItems: [],
  member: { id: "m1", firstName: "Jay", lastName: "Kelly", email: "jay@example.com", phone: null, zip: null },
  location: { id: "loc1", name: "Louisville", businessName: null, slug: "louisville", currency: "USD", logoUrl: null, phone: null, email: null },
  subscription: { billingCadence: "MONTHLY", plan: { name: "McAvoy", productType: "RECURRING" } },
  ...over,
});
const ctx = { params: Promise.resolve({ token: "tok_12345678" }) };
const pay = (body: Record<string, unknown> = { sourceId: "cnon:card" }) =>
  POST(new NextRequest("https://booking.test/api/pay/tok_12345678", { method: "POST", body: JSON.stringify(body) }), ctx);

beforeEach(() => {
  state.invoice = invoice();
  state.charged.length = 0;
  state.kept.length = 0;
  state.vaulted.length = 0;
  state.keepResult = "saved";
  state.approved = true;
});

describe("paying an invoice from its link", () => {
  it("tells the page when paying will keep the card", async () => {
    const first = await (await GET(new NextRequest("https://booking.test/api/pay/tok_12345678"), ctx)).json();
    expect(first.invoice.savesCard).toBe(true);
    state.invoice = invoice({ description: "McAvoy" });
    const renewal = await (await GET(new NextRequest("https://booking.test/api/pay/tok_12345678"), ctx)).json();
    expect(renewal.invoice.savesCard).toBe(false);
  });

  it("a new member's first payment keeps the card, from the payment just taken", async () => {
    const res = await pay();
    expect(res.status).toBe(200);
    expect(state.charged).toEqual([{ invoiceId: "inv1", sourceId: "cnon:card" }]);
    expect(state.kept).toEqual([{ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } }]);
    expect((await res.json()).savedCard).toEqual({ brand: "VISA", last4: "4242" });
  });

  it.each([
    ["Square would not save the card", "failed" as const],
    ["saving the card blew up", new Error("boom")],
  ])("the payment still goes through when %s", async (_what, result) => {
    state.keepResult = result;
    const res = await pay();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.invoice.status).toBe("PAID");
    expect(body.savedCard).toBeNull();
  });

  it("keeps nothing when the payment was not approved", async () => {
    state.approved = false;
    const res = await pay();
    expect(res.status).toBe(402);
    expect(state.kept).toEqual([]);
  });

  it.each([
    ["a renewal", { description: "McAvoy" }],
    ["a day pass bought at signup", { description: "Day Pass — signup", subscription: { billingCadence: "ONE_OFF", plan: { name: "Day Pass", productType: "DAY_PASS" } } }],
    ["an invoice with no membership", { description: "Lesson", subscription: null }],
  ])("%s is still a one-time payment", async (_what, over) => {
    state.invoice = invoice(over);
    const res = await pay();
    expect(res.status).toBe(200);
    expect(state.kept).toEqual([]);
    expect(state.vaulted).toEqual([]);
    expect((await res.json()).savedCard).toBeNull();
  });

  it("a renewal can still keep the card when the payer asks for it", async () => {
    state.invoice = invoice({ description: "McAvoy" });
    const res = await pay({ sourceId: "cnon:card", saveCard: true, saveCardSourceId: "cnon:second" });
    expect(state.vaulted).toEqual(["cnon:second"]);
    expect(state.kept).toEqual([]);
    expect((await res.json()).savedCard).toEqual({ brand: "MASTERCARD", last4: "5555" });
  });
});
