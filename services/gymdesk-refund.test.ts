// Refunding a payment GymDesk took: the money goes back to the card through Square.
// Before, such a refund was refused on the member's Payments tab ("not taken by
// card") and, from the invoice page, written down with no money moving.
import { beforeEach, describe, expect, it, vi } from "vitest";

type ChargeRow = { id: string; memberId: string; locationId: string; organizationId: string; invoiceId: string; amountCents: number; status: string; squarePaymentId: string | null; squareMerchantId: string | null; idempotencyKey: string; createdAt: Date };
type SquarePayment = { id: string; status: string; amountCents: number; refundedCents: number; createdAt: string; customerId: string | null; locationId: string | null };

const db = {
  charges: [] as ChargeRow[],
  refunds: [] as { id: string; chargeId: string; amountCents: number; status: string; squareRefundId: string | null }[],
  invoice: { id: "inv1", number: 10937, totalCents: 9500, refundedCents: 0, status: "PAID" },
  customerIds: ["CUST"] as string[],
};
const square = {
  payments: [] as SquarePayment[],
  refundsAsked: [] as { paymentId: string; amountCents: number }[],
  credits: [] as number[],
};
const told: string[] = [];

vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    charge: {
      findUnique: async ({ where, include }: { where: { id: string }; include?: unknown }) => {
        const c = db.charges.find((x) => x.id === where.id);
        if (!c) return null;
        return include ? { ...c, invoice: { ...db.invoice }, member: { firstName: "Pat", lastName: "Member" }, refunds: db.refunds.filter((r) => r.chargeId === c.id) } : { ...c };
      },
      findMany: async ({ where }: { where: { invoiceId?: string; squarePaymentId?: { in: string[] } } }) => {
        if (where.squarePaymentId) return db.charges.filter((c) => c.squarePaymentId && where.squarePaymentId!.in.includes(c.squarePaymentId)).map((c) => ({ squarePaymentId: c.squarePaymentId }));
        return db.charges.filter((c) => c.invoiceId === where.invoiceId).map((c) => ({ amountCents: c.amountCents, refunds: db.refunds.filter((r) => r.chargeId === c.id) }));
      },
      updateMany: async ({ where, data }: { where: { id: string; squarePaymentId: null }; data: Partial<ChargeRow> }) => {
        const c = db.charges.find((x) => x.id === where.id && x.squarePaymentId === null);
        if (!c) return { count: 0 };
        Object.assign(c, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<ChargeRow> }) => Object.assign(db.charges.find((x) => x.id === where.id)!, data),
    },
    member: { findUnique: async () => ({ squareCustomerId: db.customerIds[0] ?? null, paymentMethods: db.customerIds.slice(1).map((id) => ({ squareCustomerId: id })) }) },
    refund: {
      create: async ({ data }: { data: { chargeId: string; amountCents: number; status: string; squareRefundId: string | null } }) => {
        const r = { id: `r${db.refunds.length + 1}`, ...data };
        db.refunds.push(r);
        return r;
      },
    },
    invoice: { update: async ({ data }: { data: Partial<typeof db.invoice> }) => Object.assign(db.invoice, data) },
    location: { findUnique: async () => ({ slug: "louisville" }) },
    memberCredit: { create: async ({ data }: { data: { amountCents: number } }) => (square.credits.push(data.amountCents), { id: "cr1", ...data }) },
  }),
}));

const creds = { accessToken: "t", applicationId: null, locationId: "SQLOC", env: "production", webhookSignatureKey: null, source: "location", merchantId: "M1" };
vi.mock("@/lib/square", async (original) => ({
  ...(await original<typeof import("@/lib/square")>()),
  getSquareCreds: async () => creds,
  listSquareAccounts: async () => [{ locationId: "loc1", slug: "louisville", name: "Louisville", merchantId: "M1", merchantName: null, creds }],
  getSquareCredsForAccount: async () => ({ ok: true, creds, viaOtherAccount: false }),
  squareListLocations: async () => [{ id: "SQLOC" }],
  squareListPaymentsOfAmount: async (_c: unknown, input: { from: Date; to: Date; amountCents: number }) =>
    square.payments.filter((p) => p.amountCents === input.amountCents && new Date(p.createdAt) >= input.from && new Date(p.createdAt) <= input.to),
  squareCreateRefund: async (_c: unknown, input: { paymentId: string; amountCents: number }) => {
    square.refundsAsked.push({ paymentId: input.paymentId, amountCents: input.amountCents });
    return { id: `sqr${square.refundsAsked.length}`, status: "PENDING" };
  },
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string, payload: { vars?: { amount?: string } }) => {
    told.push(`${kind} ${payload.vars?.amount ?? ""}`.trim());
  },
}));
vi.mock("@/lib/access-sync", () => ({ applyAccessState: async () => undefined, computeDesiredAccessState: async () => ({ enabled: true, reason: "signup_success" }) }));

import { refundCharge } from "./billing.service";

const gymDeskCharge = (over: Partial<ChargeRow> = {}): ChargeRow => ({
  id: "c1", memberId: "m1", locationId: "loc1", organizationId: "org1", invoiceId: "inv1", amountCents: 9500, status: "SUCCEEDED",
  squarePaymentId: null, squareMerchantId: null, idempotencyKey: "gymdesk-pay:cl1", createdAt: new Date("2026-11-27T12:00:00Z"), ...over,
});
const squarePayment = (over: Partial<SquarePayment> = {}): SquarePayment => ({ id: "SQPAY", status: "COMPLETED", amountCents: 9500, refundedCents: 0, createdAt: "2026-11-27T11:06:00Z", customerId: "CUST", locationId: "SQLOC", ...over });

beforeEach(() => {
  db.charges = [gymDeskCharge()];
  db.refunds = [];
  db.invoice = { id: "inv1", number: 10937, totalCents: 9500, refundedCents: 0, status: "PAID" };
  db.customerIds = ["CUST"];
  square.payments = [squarePayment()];
  square.refundsAsked = [];
  square.credits = [];
  told.length = 0;
});

describe("refunding a payment GymDesk took", () => {
  it("finds the payment in Square and sends the money back to the card", async () => {
    const refund = await refundCharge({ chargeId: "c1", amountCents: 9500, reason: "Deployed", actorId: "admin1" });
    expect(square.refundsAsked).toEqual([{ paymentId: "SQPAY", amountCents: 9500 }]);
    expect(refund).toMatchObject({ amountCents: 9500, squareRefundId: "sqr1", status: "PENDING" });
    expect(db.charges[0]).toMatchObject({ squarePaymentId: "SQPAY", squareMerchantId: "M1", status: "REFUNDED" });
    expect(db.invoice).toMatchObject({ refundedCents: 9500, status: "REFUNDED" });
    expect(told).toEqual(["payment.refunded 95.00"]);
  });

  it("a part refund, then the rest, both go to the same Square payment", async () => {
    await refundCharge({ chargeId: "c1", amountCents: 4000 });
    await refundCharge({ chargeId: "c1", amountCents: 5500 });
    expect(square.refundsAsked).toEqual([{ paymentId: "SQPAY", amountCents: 4000 }, { paymentId: "SQPAY", amountCents: 5500 }]);
    expect(db.charges[0].status).toBe("REFUNDED");
  });

  it("when Square has no such payment for this member, nothing is sent and nothing is recorded", async () => {
    square.payments = [squarePayment({ customerId: "SOMEONE_ELSE" })];
    await expect(refundCharge({ chargeId: "c1", amountCents: 9500 })).rejects.toThrow(/could not be found in Square.*Nothing was sent/);
    expect(square.refundsAsked).toEqual([]);
    expect(db.refunds).toEqual([]);
    expect(db.charges[0]).toMatchObject({ squarePaymentId: null, status: "SUCCEEDED" });
    expect(db.invoice.status).toBe("PAID");
    expect(told).toEqual([]);
  });

  it("a payment Square already refunded is not refunded twice", async () => {
    square.payments = [squarePayment({ refundedCents: 9500 })];
    await expect(refundCharge({ chargeId: "c1", amountCents: 9500 })).rejects.toThrow(/already refunded/);
    expect(square.refundsAsked).toEqual([]);
    expect(db.refunds).toEqual([]);
  });

  it("two charges for the same amount on the same day are refunded from two different payments", async () => {
    db.charges = [gymDeskCharge(), gymDeskCharge({ id: "c2", idempotencyKey: "gymdesk-pay:cl2" })];
    square.payments = [squarePayment({ id: "SQ_A", createdAt: "2026-11-27T10:05:00Z" }), squarePayment({ id: "SQ_B", createdAt: "2026-11-27T10:06:00Z" })];
    await refundCharge({ chargeId: "c1", amountCents: 9500 });
    await refundCharge({ chargeId: "c2", amountCents: 9500 });
    expect(square.refundsAsked.map((r) => r.paymentId).sort()).toEqual(["SQ_A", "SQ_B"]);
  });

  it("issued as account credit, Square is not touched", async () => {
    await refundCharge({ chargeId: "c1", amountCents: 9500, asCredit: true });
    expect(square.credits).toEqual([9500]);
    expect(square.refundsAsked).toEqual([]);
    expect(db.charges[0].squarePaymentId).toBeNull();
  });

  it("a cash payment is still recorded only, with no call to Square", async () => {
    db.charges = [gymDeskCharge({ idempotencyKey: "manual_inv1_1" })];
    const refund = await refundCharge({ chargeId: "c1", amountCents: 9500 });
    expect(refund.status).toBe("MANUAL");
    expect(square.refundsAsked).toEqual([]);
  });
});
