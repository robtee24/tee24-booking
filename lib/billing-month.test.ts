import { describe, expect, it } from "vitest";
import { collectionRate, daysOfMonth, monthWindow, notCollectedCents, resolveMonth, summarizeMonth, toComeCents } from "./billing-month";

const NY = "America/New_York";

describe("resolveMonth", () => {
  // 03:30 UTC on Jan 1 is still 10:30 PM on Dec 31 in Louisville.
  const now = new Date("2027-01-01T03:30:00Z");

  it("defaults to this month at the club, not in UTC", () => {
    const m = resolveMonth(undefined, now, NY);
    expect(m).toMatchObject({ month: "2026-12", thisMonth: "2026-12", today: "2026-12-31", isCurrent: true, prev: "2026-11", next: null });
    expect(m.days).toHaveLength(31);
  });

  it("shows an earlier month and can step forward again, across a year", () => {
    expect(resolveMonth("2026-01", now, NY)).toMatchObject({ month: "2026-01", isCurrent: false, prev: "2025-12", next: "2026-02" });
  });

  it("falls back to this month for one still to come or one that is not a month", () => {
    expect(resolveMonth("2027-01", now, NY).month).toBe("2026-12");
    expect(resolveMonth("2026-13", now, NY).month).toBe("2026-12");
    expect(resolveMonth("december", now, NY).month).toBe("2026-12");
  });
});

describe("daysOfMonth", () => {
  it("knows how long each month is", () => {
    expect(daysOfMonth("2026-02")).toHaveLength(28);
    expect(daysOfMonth("2028-02")).toHaveLength(29);
    expect(daysOfMonth("2026-12").at(-1)).toBe("2026-12-31");
  });
});

describe("monthWindow", () => {
  it("runs from the first midnight to the next month's first midnight on the club's clock", () => {
    const w = monthWindow("2026-12", NY);
    expect(w.start.toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(w.end.toISOString()).toBe("2027-01-01T05:00:00.000Z");
  });

  it("follows the clocks changing inside the month", () => {
    const w = monthWindow("2026-03", NY);
    expect(w.start.toISOString()).toBe("2026-03-01T05:00:00.000Z");
    expect(w.end.toISOString()).toBe("2026-04-01T04:00:00.000Z");
  });
});

describe("summarizeMonth", () => {
  const days = daysOfMonth("2026-12");
  const paid = (dueDay: string, totalCents: number) => ({ dueDay, status: "PAID", totalCents, paidCents: totalCents, refundedCents: 0 });
  const summary = summarizeMonth({
    days,
    today: "2026-12-13",
    invoices: [
      paid("2026-12-01", 10000),
      paid("2026-12-01", 6000),
      { dueDay: "2026-12-05", status: "PAST_DUE", totalCents: 10000, paidCents: 0, refundedCents: 0 },
      { dueDay: "2026-12-05", status: "CANCELLED", totalCents: 6000, paidCents: 0, refundedCents: 0 },
      { dueDay: "2026-12-08", status: "PARTIALLY_REFUNDED", totalCents: 10000, paidCents: 10000, refundedCents: 4000 },
      { dueDay: "2026-12-08", status: "REFUNDED", totalCents: 6000, paidCents: 6000, refundedCents: 6000 },
      paid("2026-12-13", 10000),
      // Not a real renewal: nothing to collect.
      { dueDay: "2026-12-13", status: "PAID", totalCents: 0, paidCents: 0, refundedCents: 0 },
      // Due outside the month: ignored.
      paid("2026-11-30", 10000),
    ],
    toBill: [
      { day: "2026-12-13", cents: 6000 },
      { day: "2026-12-20", cents: 10000 },
      { day: "2026-12-31", cents: 10000 },
    ],
    money: [
      { day: "2026-12-01", cents: 16000 },
      { day: "2026-12-01", cents: 4000 }, // a day pass: taken, never expected
      { day: "2026-12-09", cents: 16000 },
      { day: "2026-12-10", cents: -10000 }, // the refunds
      { day: "2026-12-13", cents: 10000 },
    ],
  });
  const line = (day: string) => summary.days.find((d) => d.day === day)!;

  it("puts each renewal on the day it was due and counts what was kept", () => {
    expect(line("2026-12-01")).toMatchObject({ due: 2, dueCents: 16000, expectedCents: 16000, collectedCents: 16000, owedCents: 0, takenCents: 20000 });
    expect(line("2026-12-02")).toMatchObject({ due: 0, dueCents: 0, expectedCents: 0, collectedCents: 0, takenCents: 0 });
  });

  it("tells unpaid from written off from refunded", () => {
    expect(line("2026-12-05")).toMatchObject({ due: 2, dueCents: 16000, collectedCents: 0, owed: 1, owedCents: 10000, writtenOff: 1, writtenOffCents: 6000, refundedCents: 0 });
    expect(line("2026-12-08")).toMatchObject({ due: 2, dueCents: 16000, collectedCents: 6000, owed: 0, writtenOff: 0, refundedCents: 10000 });
  });

  it("never expects a renewal that is past due, was written off or was refunded", () => {
    // A past due renewal and a written-off one: nothing to count on that day.
    expect(line("2026-12-05")).toMatchObject({ dueCents: 16000, expectedCents: 0, failedCents: 10000 });
    // Only what was kept after the refunds.
    expect(line("2026-12-08")).toMatchObject({ dueCents: 16000, expectedCents: 6000 });
    expect(summary.month.expectedCents).toBe(summary.month.collectedCents + toComeCents(summary.month));
    expect(summary.month.expectedCents).toBe(summary.month.dueCents - notCollectedCents(summary.month));
  });

  it("counts a renewal paid late against the day it was due, and the cash on the day it arrived", () => {
    expect(line("2026-12-08").takenCents).toBe(0);
    expect(line("2026-12-09").takenCents).toBe(16000);
    expect(line("2026-12-10").takenCents).toBe(-10000);
  });

  it("expects renewals that have not been invoiced yet, today and on the days to come", () => {
    expect(line("2026-12-13")).toMatchObject({ isToday: true, future: false, due: 2, dueCents: 16000, expectedCents: 16000, collectedCents: 10000, toBill: 1, toBillCents: 6000 });
    expect(line("2026-12-20")).toMatchObject({ future: true, due: 1, dueCents: 10000, expectedCents: 10000, collectedCents: 0, toBill: 1, toBillCents: 10000 });
  });

  it("totals the month to date and the whole month", () => {
    expect(summary.toDate).toMatchObject({ due: 8, dueCents: 64000, expectedCents: 38000, collectedCents: 32000, owedCents: 10000, failedCents: 10000, writtenOffCents: 6000, refundedCents: 10000, toBillCents: 6000, takenCents: 36000 });
    expect(summary.month).toMatchObject({ due: 10, dueCents: 84000, expectedCents: 58000, collectedCents: 32000, toBill: 3, toBillCents: 26000, takenCents: 36000 });
  });

  it("accounts for every cent that was due: collected, owed, written off, refunded or still to bill", () => {
    for (const f of [summary.toDate, summary.month]) expect(f.collectedCents + f.owedCents + f.writtenOffCents + f.refundedCents + f.toBillCents).toBe(f.dueCents);
  });

  it("counts a payment that failed apart from one that has simply not been charged yet", () => {
    expect(line("2026-12-05")).toMatchObject({ owed: 1, failed: 1, failedCents: 10000 });
    const s = summarizeMonth({
      days,
      today: "2026-12-13",
      invoices: [
        { dueDay: "2026-12-13", status: "SCHEDULED", totalCents: 10000, paidCents: 0, refundedCents: 0 },
        { dueDay: "2026-12-10", status: "FAILED", totalCents: 6000, paidCents: 0, refundedCents: 0 },
        // Part paid, the rest declined: only the rest is failed.
        { dueDay: "2026-12-11", status: "PAST_DUE", totalCents: 10000, paidCents: 4000, refundedCents: 0 },
        // Written off or paid: not a failed payment any more.
        { dueDay: "2026-12-11", status: "CANCELLED", totalCents: 6000, paidCents: 0, refundedCents: 0 },
        paid("2026-12-12", 10000),
      ],
      toBill: [],
      money: [],
    });
    expect(s.month).toMatchObject({ owed: 3, owedCents: 22000, failed: 2, failedCents: 12000, writtenOffCents: 6000 });
    // Expected: the 4,000 and 10,000 that came in, and the 10,000 waiting to be charged. Not the 12,000 past due.
    expect(s.month).toMatchObject({ dueCents: 42000, expectedCents: 24000 });
    expect(toComeCents(s.month)).toBe(10000);
    expect(notCollectedCents(s.month)).toBe(18000);
  });

  it("never counts more collected than was due", () => {
    const s = summarizeMonth({ days, today: "2026-12-13", invoices: [{ dueDay: "2026-12-02", status: "PAID", totalCents: 10000, paidCents: 20000, refundedCents: 0 }], toBill: [], money: [] });
    expect(s.month).toMatchObject({ dueCents: 10000, expectedCents: 10000, collectedCents: 10000 });
  });
});

describe("a new member's first payment", () => {
  const days = daysOfMonth("2026-12");
  const first = (dueDay: string, totalCents: number, paidCents: number, refundedCents = 0, status = "PAID") => ({ dueDay, status, totalCents, paidCents, refundedCents, first: true });

  it("counts as membership dues collected on the day they joined, and so as expected", () => {
    const s = summarizeMonth({
      days,
      today: "2026-12-13",
      invoices: [
        { dueDay: "2026-12-02", status: "PAID", totalCents: 10000, paidCents: 10000, refundedCents: 0 },
        first("2026-12-05", 12500, 12500),
        first("2026-12-05", 6000, 6000),
      ],
      toBill: [{ day: "2026-12-20", cents: 10000 }],
      money: [],
    });
    expect(s.days.find((d) => d.day === "2026-12-05")).toMatchObject({ due: 2, collectedCents: 18500, expectedCents: 18500, firstPayments: 2, firstPaymentCents: 18500 });
    expect(s.month).toMatchObject({ due: 4, dueCents: 38500, collectedCents: 28500, expectedCents: 38500, firstPayments: 2, firstPaymentCents: 18500 });
    expect(toComeCents(s.month)).toBe(10000);
  });

  it("is left out when the sign-up was never paid or was refunded in full: nobody was expecting it", () => {
    const s = summarizeMonth({
      days,
      today: "2026-12-13",
      invoices: [first("2026-12-05", 12500, 0, 0, "FAILED"), first("2026-12-06", 12500, 0, 0, "SCHEDULED"), first("2026-12-07", 12500, 12500, 12500, "REFUNDED"), first("2026-12-08", 12500, 0, 0, "CANCELLED")],
      toBill: [],
      money: [],
    });
    expect(s.month).toMatchObject({ due: 0, dueCents: 0, expectedCents: 0, collectedCents: 0, failed: 0, failedCents: 0, owed: 0, writtenOffCents: 0, refundedCents: 0, firstPayments: 0 });
  });

  it("is counted once when the card was charged twice and one charge was sent back", () => {
    const s = summarizeMonth({ days, today: "2026-12-13", invoices: [first("2026-12-12", 10600, 21200, 10600)], toBill: [], money: [] });
    expect(s.month).toMatchObject({ due: 1, collectedCents: 10600, expectedCents: 10600, firstPaymentCents: 10600, refundedCents: 0 });
  });

  it("counts only what was kept of a part refund", () => {
    const s = summarizeMonth({ days, today: "2026-12-13", invoices: [first("2026-12-12", 10000, 10000, 4000, "PARTIALLY_REFUNDED")], toBill: [], money: [] });
    expect(s.month).toMatchObject({ due: 1, dueCents: 6000, collectedCents: 6000, expectedCents: 6000, refundedCents: 0 });
  });
});

describe("a renewal charged twice", () => {
  it("is still collected once the second charge has been sent back", () => {
    const s = summarizeMonth({ days: daysOfMonth("2026-12"), today: "2026-12-13", invoices: [{ dueDay: "2026-12-02", status: "PAID", totalCents: 10000, paidCents: 20000, refundedCents: 10000 }], toBill: [], money: [] });
    expect(s.month).toMatchObject({ dueCents: 10000, collectedCents: 10000, expectedCents: 10000, refundedCents: 0 });
  });
});

describe("collectionRate", () => {
  it("is collected over everything charged or tried, and nothing when nothing has been", () => {
    expect(collectionRate({ collectedCents: 32000, failedCents: 10000, writtenOffCents: 6000, refundedCents: 16000 })).toBe(50);
    expect(collectionRate({ collectedCents: 0, failedCents: 0, writtenOffCents: 0, refundedCents: 0 })).toBeNull();
  });

  it("is about renewals: first payments are paid on the spot and are left out", () => {
    expect(collectionRate({ collectedCents: 52000, firstPaymentCents: 20000, failedCents: 10000, writtenOffCents: 6000, refundedCents: 16000 })).toBe(50);
    expect(collectionRate({ collectedCents: 20000, firstPaymentCents: 20000, failedCents: 0, writtenOffCents: 0, refundedCents: 0 })).toBeNull();
  });
});
