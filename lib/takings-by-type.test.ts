import { describe, expect, it } from "vitest";
import { HEADLINE_TYPES, NO_TAKINGS_BY_TYPE, takingsByType, type TakingRow } from "./takings-by-type";

const pay = (category: TakingRow["category"], amountCents: number, inMonth: boolean, parts?: TakingRow["parts"]): TakingRow => ({ category, amountCents, inMonth, parts });
const line = (r: ReturnType<typeof takingsByType>, category: string) => r.lines.find((l) => l.category === category)!;

describe("takingsByType", () => {
  it("lists the headline types even when nothing has come in", () => {
    expect(NO_TAKINGS_BY_TYPE.lines.map((l) => l.category)).toEqual(["New memberships", "Renewals", "Day passes", "Additional guests", "Shop"]);
    expect(NO_TAKINGS_BY_TYPE.lines.every((l) => l.monthCents === 0 && l.yearCents === 0 && l.monthPayments === 0 && l.yearPayments === 0)).toBe(true);
    expect(NO_TAKINGS_BY_TYPE.year).toEqual({ payments: 0, grossCents: 0, refunds: 0, refundedCents: 0, netCents: 0 });
    expect([...HEADLINE_TYPES].sort()).toEqual(["Additional guests", "Day passes", "New memberships", "Renewals", "Shop"]);
  });

  it("counts a payment in the year, and in the month only when it was taken this month", () => {
    const r = takingsByType({
      payments: [pay("Renewals", 9900, false), pay("Renewals", 9900, true), pay("New memberships", 4900, true), pay("Shop", 5000, false)],
      refunds: [],
    });
    expect(line(r, "Renewals")).toMatchObject({ monthPayments: 1, monthCents: 9900, yearPayments: 2, yearCents: 19800 });
    expect(line(r, "New memberships")).toMatchObject({ monthPayments: 1, monthCents: 4900, yearPayments: 1, yearCents: 4900 });
    expect(line(r, "Shop")).toMatchObject({ monthPayments: 0, monthCents: 0, yearPayments: 1, yearCents: 5000 });
    expect(r.month).toMatchObject({ payments: 2, grossCents: 14800, netCents: 14800 });
    expect(r.year).toMatchObject({ payments: 4, grossCents: 29700, netCents: 29700 });
  });

  it("adds the other types only when there was money in them, in the usual order", () => {
    const r = takingsByType({ payments: [pay("League", 5000, false), pay("Other", 100, true), pay("Upgrades and add-ons", 2500, true)], refunds: [] });
    expect(r.lines.map((l) => l.category)).toEqual(["New memberships", "Renewals", "Upgrades and add-ons", "Day passes", "Additional guests", "League", "Shop", "Other"]);
  });

  it("splits a day pass bought with a guest between the two types, and the amounts still add up", () => {
    const r = takingsByType({
      payments: [
        pay("Day passes", 7000, true, [
          { category: "Day passes", guestSource: null, cents: 4500 },
          { category: "Additional guests", guestSource: "Day pass guests", cents: 2500 },
        ]),
        pay("Additional guests", 2500, false, [{ category: "Additional guests", guestSource: "Added at the kiosk", cents: 2500 }]),
      ],
      refunds: [],
    });
    expect(line(r, "Day passes")).toMatchObject({ monthPayments: 1, monthCents: 4500, yearCents: 4500 });
    expect(line(r, "Additional guests")).toMatchObject({ monthPayments: 1, monthCents: 2500, yearPayments: 2, yearCents: 5000 });
    expect(line(r, "Additional guests").guestSources).toEqual([
      { source: "Day pass guests", monthPayments: 1, monthCents: 2500, yearPayments: 1, yearCents: 2500 },
      { source: "Added at the kiosk", monthPayments: 0, monthCents: 0, yearPayments: 1, yearCents: 2500 },
    ]);
    expect(r.splitPayments).toBe(1);
    // One payment each, however many types it is counted under.
    expect(r.year.payments).toBe(2);
    expect(r.lines.reduce((s, l) => s + l.yearCents, 0)).toBe(r.year.grossCents);
    expect(r.lines.reduce((s, l) => s + l.monthCents, 0)).toBe(r.month.grossCents);
  });

  it("takes refunds that went back off the total, and leaves out ones still pending", () => {
    const r = takingsByType({
      payments: [pay("Renewals", 9900, true), pay("Renewals", 9900, false)],
      refunds: [
        { amountCents: 9900, settled: true, inMonth: false },
        { amountCents: 2000, settled: true, inMonth: true },
        { amountCents: 500, settled: false, inMonth: true },
      ],
    });
    expect(r.month).toEqual({ payments: 1, grossCents: 9900, refunds: 1, refundedCents: 2000, netCents: 7900 });
    expect(r.year).toEqual({ payments: 2, grossCents: 19800, refunds: 2, refundedCents: 11900, netCents: 7900 });
    // The types show what was taken; refunds are their own line.
    expect(line(r, "Renewals")).toMatchObject({ monthCents: 9900, yearCents: 19800 });
  });
});
