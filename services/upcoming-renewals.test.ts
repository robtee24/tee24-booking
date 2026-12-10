// Scheduled payments for the rest of the month: which days count, which
// memberships count, and how the list is grouped. Pure logic only (no database).
import { describe, expect, it } from "vitest";
import { buildRenewalWhere, endsBeforeRenewal, formatRenewalDay, groupRenewalsByDay, nextMonthWindow, renewalAmountCents, restOfMonthWindow, type UpcomingRenewal } from "@/services/upcoming-renewals.service";

const iso = (d: Date) => d.toISOString();
const DEC_10 = restOfMonthWindow(new Date("2026-12-10T15:00:00Z"), "America/New_York");

describe("restOfMonthWindow", () => {
  it("runs from today to the end of the month", () => {
    expect(iso(DEC_10.from)).toBe("2026-12-10T00:00:00.000Z");
    expect(iso(DEC_10.to)).toBe("2027-01-01T00:00:00.000Z");
    expect(DEC_10.lastDay).toBe("2026-12-31");
  });

  it("uses the location's calendar day, not the server's", () => {
    // 02:30 UTC on the 11th is still the evening of the 10th in Louisville.
    const evening = restOfMonthWindow(new Date("2026-12-11T02:30:00Z"), "America/New_York");
    expect(iso(evening.from)).toBe("2026-12-10T00:00:00.000Z");
    // …and the last evening of the month is still that month, not the next one.
    const newYearsEve = restOfMonthWindow(new Date("2027-01-01T03:00:00Z"), "America/New_York");
    expect(iso(newYearsEve.from)).toBe("2026-12-31T00:00:00.000Z");
    expect(iso(newYearsEve.to)).toBe("2027-01-01T00:00:00.000Z");
    expect(restOfMonthWindow(new Date("2027-01-01T03:00:00Z"), "Asia/Tokyo").lastDay).toBe("2027-01-31");
  });

  it("includes renewals stored at midnight or at noon on today's date", () => {
    for (const stored of ["2026-12-10T00:00:00Z", "2026-12-10T12:00:00Z", "2026-12-31T12:00:00Z"]) {
      const d = new Date(stored);
      expect(d >= DEC_10.from && d < DEC_10.to, stored).toBe(true);
    }
    for (const stored of ["2026-12-09T12:00:00Z", "2027-01-01T00:00:00Z"]) {
      const d = new Date(stored);
      expect(d >= DEC_10.from && d < DEC_10.to, stored).toBe(false);
    }
  });

  it("handles short months and leap years", () => {
    expect(restOfMonthWindow(new Date("2027-02-14T18:00:00Z"), "America/New_York").lastDay).toBe("2027-02-28");
    expect(restOfMonthWindow(new Date("2028-02-14T18:00:00Z"), "America/New_York").lastDay).toBe("2028-02-29");
  });

  it("falls back to Eastern time when the location's time zone is unusable", () => {
    expect(iso(restOfMonthWindow(new Date("2026-12-11T02:30:00Z"), "Not/AZone").from)).toBe("2026-12-10T00:00:00.000Z");
  });
});

describe("nextMonthWindow", () => {
  it("runs from today through the same day next month, so every monthly membership appears once", () => {
    const w = nextMonthWindow(new Date("2026-12-10T15:00:00Z"), "America/New_York");
    expect(iso(w.from)).toBe("2026-12-10T00:00:00.000Z");
    expect(w.lastDay).toBe("2027-01-10");
    // Paid on the 9th, next due Jan 9: listed. Charged today and moved on to Jan 10: still listed.
    for (const stored of ["2026-12-10T12:00:00Z", "2026-12-31T12:00:00Z", "2027-01-09T12:00:00Z", "2027-01-10T12:00:00Z"]) {
      const d = new Date(stored);
      expect(d >= w.from && d < w.to, stored).toBe(true);
    }
    for (const stored of ["2026-12-09T12:00:00Z", "2027-01-11T00:00:00Z"]) {
      const d = new Date(stored);
      expect(d >= w.from && d < w.to, stored).toBe(false);
    }
  });

  it("rolls the 29th–31st to the end of a shorter month", () => {
    expect(nextMonthWindow(new Date("2027-01-31T18:00:00Z"), "America/New_York").lastDay).toBe("2027-02-28");
    expect(nextMonthWindow(new Date("2028-01-30T18:00:00Z"), "America/New_York").lastDay).toBe("2028-02-29");
    expect(nextMonthWindow(new Date("2026-12-31T18:00:00Z"), "America/New_York").lastDay).toBe("2027-01-31");
  });
});

describe("buildRenewalWhere", () => {
  const base = { locationId: "loc_1", window: DEC_10 };

  it("counts active, paying memberships due in the window at this location", () => {
    const where = buildRenewalWhere({ ...base, migrationFrozen: false });
    expect(where).toMatchObject({
      locationId: "loc_1",
      status: "ACTIVE",
      priceCents: { gt: 0 },
      nextInvoiceDate: { gte: DEC_10.from, lt: DEC_10.to },
      autoRenew: true,
    });
  });

  it("leaves out one-time purchases such as a Gilmore day pass, even if one carries a renewal date", () => {
    for (const migrationFrozen of [true, false]) {
      expect(buildRenewalWhere({ ...base, migrationFrozen })).toMatchObject({ billingCadence: { not: "ONE_OFF" }, plan: { productType: "RECURRING" } });
    }
  });

  it("leaves out family add-ons, which are billed on the account holder's invoice", () => {
    expect(buildRenewalWhere({ ...base, migrationFrozen: false })?.NOT).toEqual({ familyOfSubscriptionId: { not: null }, billedToMemberId: { not: null } });
  });

  it("counts memberships GymDesk bills while GymDesk is still collecting dues", () => {
    expect(buildRenewalWhere({ ...base, migrationFrozen: true })).not.toHaveProperty("autoRenew");
  });

  it("leaves out cancelled and merged members", () => {
    expect(buildRenewalWhere({ ...base, migrationFrozen: true })?.member).toEqual({ AND: [{ status: { notIn: ["CANCELLED", "MERGED"] } }] });
  });

  it("narrows by member, name and phone the same way the invoice list does", () => {
    const byMember = buildRenewalWhere({ ...base, migrationFrozen: true, filter: { memberId: "m_1" } });
    expect(byMember?.memberId).toBe("m_1");

    const byName = buildRenewalWhere({ ...base, migrationFrozen: true, filter: { q: "jane doe" } });
    expect((byName?.member as { AND: unknown[] }).AND).toHaveLength(3);

    const byPhone = buildRenewalWhere({ ...base, migrationFrozen: true, filter: { q: "(502) 555-0142" } }, ["m_7"]);
    expect((byPhone?.member as { AND: unknown[] }).AND).toContainEqual({ id: { in: ["m_7"] } });
  });

  it("keeps a date filter inside the rest of the month", () => {
    const where = buildRenewalWhere({ ...base, migrationFrozen: true, filter: { scheduledFrom: new Date("2026-12-01T00:00:00Z"), scheduledTo: new Date("2026-12-20T00:00:00Z") } });
    expect(where?.nextInvoiceDate).toEqual({ gte: DEC_10.from, lt: new Date("2026-12-20T00:00:00Z") });
    expect(buildRenewalWhere({ ...base, migrationFrozen: true, filter: { scheduledFrom: new Date("2027-02-01T00:00:00Z") } })).toBeNull();
    expect(buildRenewalWhere({ ...base, migrationFrozen: true, filter: { scheduledTo: new Date("2026-12-05T00:00:00Z") } })).toBeNull();
  });

  it("shows no renewals for searches that can only match an invoice", () => {
    for (const filter of [{ number: "1042" }, { txn: "sq_abc" }, { last4: "4242" }, { paidFrom: new Date("2026-12-01") }, { paidTo: new Date("2026-12-31") }, { q: "12" }]) {
      expect(buildRenewalWhere({ ...base, migrationFrozen: true, filter }), JSON.stringify(filter)).toBeNull();
    }
  });
});

describe("renewalAmountCents", () => {
  const gymdesk = { billedHere: false, taxRateBps: 600 };
  const console_ = { billedHere: true, taxRateBps: 600 };

  it("is the list price when there is no discount", () => {
    expect(renewalAmountCents({ priceCents: 10000, discounts: [], ...gymdesk })).toBe(10000);
  });

  it("takes standing discounts off the list price", () => {
    // Tin Cup + Guest at list ($125) on the legacy $95 rate.
    expect(renewalAmountCents({ priceCents: 12500, discounts: [{ type: "FIXED", value: 3000 }], ...gymdesk })).toBe(9500);
    // 25% military / first responder rate.
    expect(renewalAmountCents({ priceCents: 12500, discounts: [{ type: "PERCENT", value: 25 }], ...gymdesk })).toBe(9375);
    // Stacked discounts never take a renewal below zero.
    expect(renewalAmountCents({ priceCents: 6000, discounts: [{ type: "FIXED", value: 5000 }, { type: "PERCENT", value: 50 }], ...gymdesk })).toBe(0);
  });

  it("is nothing for a complimentary membership", () => {
    expect(renewalAmountCents({ priceCents: 12500, discounts: [{ type: "PERCENT", value: 100 }], ...gymdesk })).toBe(0);
    expect(renewalAmountCents({ priceCents: 12500, discounts: [{ type: "PERCENT", value: 100 }], ...console_ })).toBe(0);
  });

  it("adds sales tax and family add-ons only when the console raises the invoice", () => {
    expect(renewalAmountCents({ priceCents: 12500, discounts: [{ type: "FIXED", value: 3000 }], familyCents: 5000, ...gymdesk })).toBe(9500);
    // (125 + 50 family − 30) × 1.06
    expect(renewalAmountCents({ priceCents: 12500, discounts: [{ type: "FIXED", value: 3000 }], familyCents: 5000, ...console_ })).toBe(15370);
    expect(renewalAmountCents({ priceCents: 10000, discounts: [], ...console_ })).toBe(10600);
  });
});

describe("groupRenewalsByDay", () => {
  const row = (date: string, amountCents: number, id: string): UpcomingRenewal => ({ subscriptionId: id, memberId: `m_${id}`, memberName: id, planName: "The Tin Cup", date, amountCents, billedHere: false });

  it("groups by day in date order with a total per day", () => {
    const days = groupRenewalsByDay([row("2026-12-12", 9500, "c"), row("2026-12-10", 12500, "a"), row("2026-12-10", 10000, "b")]);
    expect(days.map((d) => [d.date, d.rows.length, d.totalCents])).toEqual([
      ["2026-12-10", 2, 22500],
      ["2026-12-12", 1, 9500],
    ]);
    expect(days[0].rows.map((r) => r.subscriptionId)).toEqual(["a", "b"]);
  });

  it("returns nothing for an empty list", () => {
    expect(groupRenewalsByDay([])).toEqual([]);
  });
});

describe("formatRenewalDay", () => {
  it("shows the stored calendar day whatever the viewer's time zone", () => {
    expect(formatRenewalDay("2026-12-10")).toBe("Thu, Dec 10");
    expect(formatRenewalDay("2026-12-31", { weekday: false })).toBe("Dec 31");
    expect(formatRenewalDay("2027-01-01")).toBe("Fri, Jan 1");
  });
});

describe("endsBeforeRenewal", () => {
  const d = (s: string) => new Date(s);
  it("drops a renewal when the membership ends the day before or on the renewal day", () => {
    expect(endsBeforeRenewal(d("2026-12-17T12:00:00Z"), d("2026-12-18T12:00:00Z"))).toBe(true);
    expect(endsBeforeRenewal(d("2026-12-18T00:00:00Z"), d("2026-12-18T12:00:00Z"))).toBe(true);
  });
  it("keeps a renewal that falls before the membership ends", () => {
    expect(endsBeforeRenewal(d("2027-01-15T12:00:00Z"), d("2026-12-15T12:00:00Z"))).toBe(false);
  });
  it("keeps renewals for memberships with no end scheduled", () => {
    expect(endsBeforeRenewal(null, d("2026-12-15T12:00:00Z"))).toBe(false);
    expect(endsBeforeRenewal(undefined, null)).toBe(false);
  });
});
