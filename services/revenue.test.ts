// Revenue as every admin screen reports it: payments taken minus refunds sent
// back, each on its own day. Pure logic only (no database).
import { describe, expect, it } from "vitest";
import { bucketByMonth, collectedChargeWhere, settledRefundWhere, sumRevenue } from "@/services/revenue.service";

describe("what counts as revenue", () => {
  it("counts successful charges, including ones refunded later", () => {
    expect(collectedChargeWhere().status).toEqual({ in: ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED"] });
  });

  it("ignores $0 charges (invoices settled from account balance)", () => {
    expect(collectedChargeWhere().amountCents).toEqual({ gt: 0 });
  });

  it("ignores card payments taken on a sandbox Square connection, but keeps cash recorded there", () => {
    expect(collectedChargeWhere(["loc_test"]).NOT).toEqual({ AND: [{ locationId: { in: ["loc_test"] } }, { squarePaymentId: { not: null } }] });
    expect(collectedChargeWhere([]).NOT).toBeUndefined();
  });

  it("subtracts refunds that went back to the customer, not pending, failed or account-balance ones", () => {
    const where = settledRefundWhere(["loc_a"]);
    expect(where.status).toEqual({ in: ["COMPLETED", "SUCCEEDED", "MANUAL"] });
    for (const skipped of ["PENDING", "FAILED", "REJECTED", "ACCOUNT_CREDIT"]) expect((where.status as { in: string[] }).in).not.toContain(skipped);
    expect(where.charge).toEqual({ locationId: { in: ["loc_a"] } });
  });
});

describe("sumRevenue", () => {
  const charges = [
    { locationId: "lou", amountCents: 12500 },
    { locationId: "lou", amountCents: 9500 },
    { locationId: "clk", amountCents: 10300 },
  ];
  const refunds = [{ amountCents: 6000, charge: { locationId: "lou" } }];

  it("nets refunds off payments, overall and per location", () => {
    const { total, byLocation } = sumRevenue(charges, refunds);
    expect(total).toEqual({ grossCents: 32300, refundedCents: 6000, netCents: 26300, payments: 3, refunds: 1 });
    expect(byLocation.get("lou")).toEqual({ grossCents: 22000, refundedCents: 6000, netCents: 16000, payments: 2, refunds: 1 });
    expect(byLocation.get("clk")).toEqual({ grossCents: 10300, refundedCents: 0, netCents: 10300, payments: 1, refunds: 0 });
  });

  it("is zero when nothing happened", () => {
    expect(sumRevenue([], []).total).toEqual({ grossCents: 0, refundedCents: 0, netCents: 0, payments: 0, refunds: 0 });
  });
});

describe("bucketByMonth", () => {
  const month = (y: number, m: number) => ({ iso: `${y}-${String(m).padStart(2, "0")}`, label: `${m}/${y}`, start: new Date(y, m - 1, 1), end: new Date(y, m, 1) });
  const months = [month(2026, 11), month(2026, 12)];

  it("puts a refund in the month it was sent back, not the month of the payment", () => {
    // Paid Nov 27, refunded Dec 10: November keeps the payment, December carries the refund.
    const out = bucketByMonth(months, [{ amountCents: 6180, createdAt: new Date(2026, 10, 27, 12) }, { amountCents: 10300, createdAt: new Date(2026, 11, 10, 12) }], [{ amountCents: 6180, createdAt: new Date(2026, 11, 10, 12) }]);
    expect(out.map((m) => [m.iso, m.grossCents, m.refundedCents, m.netCents])).toEqual([
      ["2026-11", 6180, 0, 6180],
      ["2026-12", 10300, 6180, 4120],
    ]);
  });

  it("drops anything outside the months asked for", () => {
    const out = bucketByMonth(months, [{ amountCents: 5000, createdAt: new Date(2026, 9, 31, 12) }], [{ amountCents: 5000, createdAt: new Date(2027, 0, 2, 12) }]);
    expect(out.every((m) => m.netCents === 0)).toBe(true);
  });
});

describe("dashboard revenue (a refund comes off the payment it reverses)", () => {
  it("dates a refund on its payment, so last year's payment refunded this year lowers last year", async () => {
    const { refundsOnPaymentDate, REVERSING_REFUND_STATUSES } = await import("@/services/revenue.service");
    const paidDec = new Date(2025, 11, 20, 12);
    const payments = [
      { locationId: "lou", amountCents: 12500, createdAt: paidDec, refunds: [{ amountCents: 12500 }] },
      { locationId: "lou", amountCents: 9500, createdAt: new Date(2026, 0, 5, 12), refunds: [] },
    ];
    const refunds = refundsOnPaymentDate(payments);
    expect(refunds).toEqual([{ amountCents: 12500, createdAt: paidDec, charge: { locationId: "lou" } }]);
    expect(sumRevenue(payments, refunds).total.netCents).toBe(9500);
    // Refunds to account balance count here (they do not on the accounting screens).
    expect(REVERSING_REFUND_STATUSES).toContain("ACCOUNT_CREDIT");
    expect(REVERSING_REFUND_STATUSES).not.toContain("PENDING");
  });
});
