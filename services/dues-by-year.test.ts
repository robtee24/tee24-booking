// Membership dues by year, with the average month. Pure logic only (no database).
import { describe, expect, it } from "vitest";
import { duesByYear, type RevenueCategoryRow } from "@/services/org-analytics.service";

const row = (ym: string, locationId: string, cents: number, extra: Partial<RevenueCategoryRow> = {}): RevenueCategoryRow => ({
  ym, locationId, category: "Membership dues", guestSource: null, cents, refundedCents: 0, ...extra,
});

describe("duesByYear", () => {
  const now = new Date(2026, 11, 13); // Dec 13, 2026
  const rows = [
    // Louisville opened in November 2025.
    row("2025-11", "lou", 100000),
    row("2025-12", "lou", 200000, { refundedCents: 20000 }),
    ...["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11"].map((m) => row(`2026-${m}`, "lou", 300000)),
    row("2026-12", "lou", 120000), // the month in progress
    // Clarksville opened in June 2026.
    row("2026-06", "cla", 50000),
    row("2026-08", "cla", 70000), // nothing in July
    row("2026-12", "cla", 10000),
    // Not dues.
    row("2026-11", "lou", 999999, { category: "Day passes" }),
    row("2026-11", "lou", 999999, { category: "Additional guests", guestSource: "Added at the kiosk" }),
  ];

  it("averages a finished year over the months since the first dues payment, less refunds", () => {
    const [y2025] = duesByYear(rows, "lou", now);
    expect(y2025).toEqual({ year: "2025", cents: 280000, months: 2, finishedCents: 280000, averageCents: 140000, toDate: false });
  });

  it("leaves the month in progress out of this year's average, but not out of its total", () => {
    const y2026 = duesByYear(rows, "lou", now)[1];
    expect(y2026).toEqual({ year: "2026", cents: 3420000, months: 11, finishedCents: 3300000, averageCents: 300000, toDate: true });
  });

  it("counts a month with no dues as a month", () => {
    // June through November is six finished months, one of them empty.
    expect(duesByYear(rows, "cla", now)).toEqual([{ year: "2026", cents: 130000, months: 6, finishedCents: 120000, averageCents: 20000, toDate: true }]);
  });

  it("adds every location together when none is named", () => {
    const all = duesByYear(rows, null, now);
    expect(all.map((y) => y.year)).toEqual(["2025", "2026"]);
    expect(all[1].cents).toBe(3420000 + 130000);
    expect(all[1].averageCents).toBe(Math.round((3300000 + 120000) / 11));
  });

  it("has no average before the first month is over, and nothing for a location with no dues", () => {
    expect(duesByYear([row("2026-12", "new", 5000)], "new", now)).toEqual([{ year: "2026", cents: 5000, months: 0, finishedCents: 0, averageCents: null, toDate: true }]);
    expect(duesByYear(rows, "nowhere", now)).toEqual([]);
  });
});
