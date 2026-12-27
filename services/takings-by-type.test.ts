// The overview's "What came in, by type of charge": this month so far beside the year so far.
// Months and years are the club's own calendar, and each payment is sorted by the same rule
// as Billing → Today and Month.
import { beforeEach, describe, expect, it, vi } from "vitest";

type ChargeRow = {
  id: string; locationId: string; createdAt: Date; amountCents: number; status: string; squarePaymentId: string | null; invoiceId: string | null;
  invoice: { id: string; description: string | null; adminNotes: string | null; subscription: { startDate: Date; plan: { name: string; productType: string } } | null; lineItems: Array<{ description: string; totalCents: number }> } | null;
};
type RefundRow = { createdAt: Date; amountCents: number; status: string; charge: { locationId: string; squarePaymentId: string | null } };

const db = { charges: [] as ChargeRow[], refunds: [] as RefundRow[], sales: [] as Array<{ chargeId: string }>, guestBookings: [] as Array<{ guestInvoiceId: string }> };
const asked = { windows: [] as Array<{ gte: Date; lt: Date }> };

const between = (at: Date, w: { gte: Date; lt: Date }) => at >= w.gte && at < w.lt;
const prisma = {
  charge: {
    findMany: async ({ where }: { where: { locationId: { in: string[] }; createdAt: { gte: Date; lt: Date }; status: { in: string[] }; amountCents: { gt: number } } }) => {
      asked.windows.push(where.createdAt);
      return db.charges.filter((c) => where.locationId.in.includes(c.locationId) && between(c.createdAt, where.createdAt) && where.status.in.includes(c.status) && c.amountCents > where.amountCents.gt);
    },
  },
  refund: {
    findMany: async ({ where }: { where: { createdAt: { gte: Date; lt: Date }; charge: { locationId: { in: string[] } } } }) =>
      db.refunds.filter((r) => where.charge.locationId.in.includes(r.charge.locationId) && between(r.createdAt, where.createdAt)),
  },
  sale: { findMany: async ({ where }: { where: { chargeId: { in: string[] } } }) => db.sales.filter((s) => where.chargeId.in.includes(s.chargeId)) },
  booking: { findMany: async ({ where }: { where: { guestInvoiceId: { in: string[] } } }) => db.guestBookings.filter((b) => where.guestInvoiceId.in.includes(b.guestInvoiceId)) },
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/services/revenue.service", async (original) => ({
  ...(await original<typeof import("@/services/revenue.service")>()),
  sandboxLocationIds: async () => [],
}));

import { getTakingsByType } from "./billing-day.service";

const LOUISVILLE = { id: "lou", timezone: "America/New_York" };
const DENVER = { id: "den", timezone: "America/Denver" };
/** Sunday 27 December 2026, 6:30 PM in Louisville. */
const NOW = new Date("2026-12-27T23:30:00Z");

let seq = 0;
function charge(at: string, amountCents: number, what: { description?: string; plan?: string; productType?: string; started?: string; locationId?: string; status?: string } = {}): ChargeRow {
  const id = `ch${++seq}`;
  return {
    id, locationId: what.locationId ?? "lou", createdAt: new Date(at), amountCents, status: what.status ?? "SUCCEEDED", squarePaymentId: `sq_${id}`, invoiceId: `inv_${id}`,
    invoice: {
      id: `inv_${id}`, description: what.description ?? null, adminNotes: null, lineItems: [],
      subscription: what.plan ? { startDate: new Date(what.started ?? "2025-03-01T15:00:00Z"), plan: { name: what.plan, productType: what.productType ?? "RECURRING" } } : null,
    },
  };
}
const line = (r: Awaited<ReturnType<typeof getTakingsByType>>, category: string) => r.lines.find((l) => l.category === category)!;

beforeEach(() => {
  db.charges = [];
  db.refunds = [];
  db.sales = [];
  db.guestBookings = [];
  asked.windows.length = 0;
  seq = 0;
});

describe("payments by type of charge, month to date and year to date", () => {
  it("reads the club's year: from midnight on January 1 to the end of the month in progress", async () => {
    await getTakingsByType([LOUISVILLE], NOW);
    expect(asked.windows).toEqual([{ gte: new Date("2026-01-01T05:00:00Z"), lt: new Date("2027-01-01T05:00:00Z") }]);
  });

  it("sorts each payment the way the billing pages do", async () => {
    db.charges = [
      // Renewal: a membership payment on any day but the day it started.
      charge("2026-12-05T15:00:00Z", 9900, { description: "McAvoy", plan: "McAvoy" }),
      // New membership: paid the day the membership started (club time: 9 PM on the 10th is the 11th in UTC).
      charge("2026-12-11T02:00:00Z", 4900, { description: "McAvoy — signup", plan: "McAvoy", started: "2026-12-10T14:00:00Z" }),
      charge("2026-12-12T15:00:00Z", 4500, { description: "Day Pass — signup", plan: "Day Pass", productType: "DAY_PASS", started: "2026-12-12T15:00:00Z" }),
      charge("2026-12-13T15:00:00Z", 2500, { description: "Additional guest" }),
      charge("2026-12-14T15:00:00Z", 10000),
    ];
    // The last one is a gift certificate: a shop sale, with no invoice behind it.
    db.charges[4].invoice = null;
    db.charges[4].invoiceId = null;
    db.sales = [{ chargeId: db.charges[4].id }];
    // The guest fee was added to a member's reservation.
    db.guestBookings = [{ guestInvoiceId: db.charges[3].invoiceId! }];

    const r = await getTakingsByType([LOUISVILLE], NOW);
    expect(r.lines.map((l) => [l.category, l.monthPayments, l.monthCents])).toEqual([
      ["New memberships", 1, 4900],
      ["Renewals", 1, 9900],
      ["Day passes", 1, 4500],
      ["Additional guests", 1, 2500],
      ["Shop", 1, 10000],
    ]);
    expect(r.month).toMatchObject({ payments: 5, grossCents: 31800, netCents: 31800 });
    expect(r.year).toMatchObject({ payments: 5, grossCents: 31800 });
  });

  it("puts a payment in this month only when it was taken this month at the club", async () => {
    db.charges = [
      charge("2026-12-01T04:59:00Z", 100, { description: "McAvoy", plan: "McAvoy" }), // 11:59 PM on November 30 in Louisville
      charge("2026-12-01T05:00:00Z", 200, { description: "McAvoy", plan: "McAvoy" }), // midnight, December 1
      charge("2026-01-01T04:59:00Z", 400, { description: "McAvoy", plan: "McAvoy" }), // still December 31, 2025
      charge("2026-01-01T05:00:00Z", 800, { description: "McAvoy", plan: "McAvoy" }), // the first minute of 2026
    ];
    const r = await getTakingsByType([LOUISVILLE], NOW);
    expect(line(r, "Renewals")).toMatchObject({ monthPayments: 1, monthCents: 200, yearPayments: 3, yearCents: 1100 });
  });

  it("leaves out payments that did not go through", async () => {
    db.charges = [charge("2026-12-05T15:00:00Z", 9900, { description: "McAvoy", plan: "McAvoy", status: "FAILED" }), charge("2026-12-05T15:00:00Z", 9900, { description: "McAvoy", plan: "McAvoy", status: "REFUNDED" })];
    const r = await getTakingsByType([LOUISVILLE], NOW);
    expect(r.year.payments).toBe(1);
  });

  it("takes off refunds that went back, in the month they went back", async () => {
    db.charges = [charge("2026-06-05T15:00:00Z", 9900, { description: "McAvoy", plan: "McAvoy" }), charge("2026-12-05T15:00:00Z", 9900, { description: "McAvoy", plan: "McAvoy" })];
    db.refunds = [
      { createdAt: new Date("2026-06-10T15:00:00Z"), amountCents: 9900, status: "COMPLETED", charge: { locationId: "lou", squarePaymentId: "sq_1" } },
      { createdAt: new Date("2026-12-10T15:00:00Z"), amountCents: 2000, status: "COMPLETED", charge: { locationId: "lou", squarePaymentId: "sq_2" } },
      { createdAt: new Date("2026-12-11T15:00:00Z"), amountCents: 500, status: "FAILED", charge: { locationId: "lou", squarePaymentId: "sq_2" } },
    ];
    const r = await getTakingsByType([LOUISVILLE], NOW);
    expect(r.month).toEqual({ payments: 1, grossCents: 9900, refunds: 1, refundedCents: 2000, netCents: 7900 });
    expect(r.year).toEqual({ payments: 2, grossCents: 19800, refunds: 2, refundedCents: 11900, netCents: 7900 });
  });

  it("adds locations up, each on its own clock", async () => {
    db.charges = [
      charge("2026-12-01T06:30:00Z", 1000, { description: "McAvoy", plan: "McAvoy", locationId: "lou" }), // 1:30 AM December 1 in Louisville
      charge("2026-12-01T06:30:00Z", 3000, { description: "McAvoy", plan: "McAvoy", locationId: "den" }), // 11:30 PM November 30 in Denver
    ];
    const r = await getTakingsByType([LOUISVILLE, DENVER], NOW);
    expect(asked.windows).toHaveLength(2);
    expect(line(r, "Renewals")).toMatchObject({ monthPayments: 1, monthCents: 1000, yearPayments: 2, yearCents: 4000 });
  });

  it("only counts the locations asked for, and shows the headline types with nothing in them", async () => {
    db.charges = [charge("2026-12-05T15:00:00Z", 9900, { description: "McAvoy", plan: "McAvoy", locationId: "den" })];
    const r = await getTakingsByType([LOUISVILLE], NOW);
    expect(r.year.payments).toBe(0);
    expect(r.lines.map((l) => l.category)).toEqual(["New memberships", "Renewals", "Day passes", "Additional guests", "Shop"]);
    expect((await getTakingsByType([], NOW)).lines).toHaveLength(5);
  });
});
