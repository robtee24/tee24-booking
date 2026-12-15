import { describe, expect, it } from "vitest";
import { invoiceRefundedTotal, refundCentsOffInvoice } from "./refund-accounting";

describe("refundCentsOffInvoice", () => {
  it("takes an ordinary refund off the invoice", () => {
    expect(refundCentsOffInvoice({ refundCents: 10600, invoiceTotalCents: 10600, invoiceRefundedCents: 0, collectedNetCents: 10600 })).toBe(10600);
    expect(refundCentsOffInvoice({ refundCents: 5000, invoiceTotalCents: 10600, invoiceRefundedCents: 0, collectedNetCents: 10600 })).toBe(5000);
    expect(refundCentsOffInvoice({ refundCents: 5600, invoiceTotalCents: 10600, invoiceRefundedCents: 5000, collectedNetCents: 5600 })).toBe(5600);
  });

  it("leaves the invoice paid when a duplicate charge is given back", () => {
    // $106 signup charged twice; one of the two refunded.
    expect(refundCentsOffInvoice({ refundCents: 10600, invoiceTotalCents: 10600, invoiceRefundedCents: 0, collectedNetCents: 21200 })).toBe(0);
  });

  it("takes off the invoice only what is refunded beyond the extra payment", () => {
    // Charged twice, $50 already given back, then a full $106 refund: $56 of it was extra, $50 comes off the invoice.
    expect(refundCentsOffInvoice({ refundCents: 10600, invoiceTotalCents: 10600, invoiceRefundedCents: 0, collectedNetCents: 16200 })).toBe(5000);
    // Both payments refunded in turn: the second one is a real refund.
    expect(refundCentsOffInvoice({ refundCents: 10600, invoiceTotalCents: 10600, invoiceRefundedCents: 0, collectedNetCents: 10600 })).toBe(10600);
  });

  it("treats an invoice with no recorded payment like before", () => {
    expect(refundCentsOffInvoice({ refundCents: 3000, invoiceTotalCents: 6000, invoiceRefundedCents: 0, collectedNetCents: 0 })).toBe(3000);
  });
});

describe("invoiceRefundedTotal", () => {
  it("matches the refunds on an invoice paid once", () => {
    expect(invoiceRefundedTotal({ invoiceTotalCents: 10600, collectedCents: 10600, refundedCents: 0 })).toBe(0);
    expect(invoiceRefundedTotal({ invoiceTotalCents: 10600, collectedCents: 10600, refundedCents: 5000 })).toBe(5000);
    expect(invoiceRefundedTotal({ invoiceTotalCents: 10600, collectedCents: 10600, refundedCents: 10600 })).toBe(10600);
  });

  it("is zero when a duplicate charge was given back", () => {
    expect(invoiceRefundedTotal({ invoiceTotalCents: 10600, collectedCents: 21200, refundedCents: 10600 })).toBe(0);
  });

  it("counts both refunds when both payments were given back", () => {
    expect(invoiceRefundedTotal({ invoiceTotalCents: 10600, collectedCents: 21200, refundedCents: 21200 })).toBe(10600);
  });
});
