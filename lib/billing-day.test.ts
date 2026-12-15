import { describe, expect, it } from "vitest";
import { categorizePayment, classifyCancellation, dayWindow, guestSource, isYmd, paymentParts, perMonthCents, resolveDay, summarizeDay } from "./billing-day";

const NY = "America/New_York";

describe("resolveDay", () => {
  // 03:30 UTC on Dec 12 is still 10:30 PM on Dec 11 in Louisville.
  const now = new Date("2026-12-12T03:30:00Z");

  it("defaults to today at the club, not in UTC", () => {
    expect(resolveDay(undefined, now, NY)).toEqual({ day: "2026-12-11", today: "2026-12-11", isToday: true, prev: "2026-12-10", next: null });
  });

  it("shows an earlier day and can step forward again", () => {
    expect(resolveDay("2026-12-09", now, NY)).toEqual({ day: "2026-12-09", today: "2026-12-11", isToday: false, prev: "2026-12-08", next: "2026-12-10" });
  });

  it("falls back to today for a day still to come or one that is not a date", () => {
    expect(resolveDay("2026-12-12", now, NY).day).toBe("2026-12-11");
    expect(resolveDay("2026-02-30", now, NY).day).toBe("2026-12-11");
    expect(resolveDay("yesterday", now, NY).day).toBe("2026-12-11");
  });

  it("survives a time zone it does not know", () => {
    expect(resolveDay(undefined, now, "Not/AZone").day).toBe("2026-12-11");
  });
});

describe("isYmd", () => {
  it("accepts real calendar days only", () => {
    expect(isYmd("2026-12-11")).toBe(true);
    expect(isYmd("2026-13-01")).toBe(false);
    expect(isYmd("2026-12-1")).toBe(false);
    expect(isYmd(null)).toBe(false);
  });
});

describe("dayWindow", () => {
  it("runs midnight to midnight on the club's clock", () => {
    const w = dayWindow("2026-12-11", NY);
    expect(w.start.toISOString()).toBe("2026-12-11T05:00:00.000Z");
    expect(w.end.toISOString()).toBe("2026-12-12T05:00:00.000Z");
  });

  it("is 23 hours long the day the clocks go forward", () => {
    const w = dayWindow("2026-03-08", NY);
    expect((w.end.getTime() - w.start.getTime()) / 3_600_000).toBe(23);
  });

  it("holds a start date stored as a calendar day (UTC noon)", () => {
    const w = dayWindow("2026-12-10", NY);
    const stored = new Date("2026-12-10T12:00:00Z");
    expect(stored >= w.start && stored < w.end).toBe(true);
  });
});

describe("categorizePayment", () => {
  it("splits membership dues into a first payment and a renewal", () => {
    expect(categorizePayment({ description: "The Tin Cup — Dec 11, 2026 – Jan 11, 2027", productType: "RECURRING" })).toBe("Renewals");
    expect(categorizePayment({ description: "The Tin Cup + Guest — signup", productType: "RECURRING" })).toBe("New memberships");
    expect(categorizePayment({ description: "Tin Cup / McAvoy (Unlimited Membership)", productType: "RECURRING", startedThatDay: true })).toBe("New memberships");
  });

  it("keeps a membership with a guest out of guest fees", () => {
    expect(categorizePayment({ description: "The Tin Cup + Guest — Dec 11, 2026 – Jan 11, 2027", productType: "RECURRING" })).toBe("Renewals");
    expect(categorizePayment({ description: "Guest fee", productType: null })).toBe("Additional guests");
    expect(categorizePayment({ description: "Reservation Dec 11", productType: null, isGuestBooking: true })).toBe("Additional guests");
  });

  it("counts a guest's fee for one visit as additional guests, wherever it was added", () => {
    expect(categorizePayment({ description: "Playing guest fee — Bay 3, Sat, Dec 12 at 6:00 PM", productType: "RECURRING" })).toBe("Additional guests");
    expect(categorizePayment({ description: "Playing guest fee (2 guests) — Bay 1, Sat, Dec 12 at 6:00 PM", productType: null })).toBe("Additional guests");
    expect(categorizePayment({ description: "Guest Pass", productType: null })).toBe("Additional guests");
    expect(categorizePayment({ description: "3 Unauthorized Guest Charge", productType: null })).toBe("Additional guests");
  });

  it("does not mistake an upgrade to a guest membership, or a party, for a guest's fee", () => {
    expect(categorizePayment({ description: "Upgrade to + Guest", productType: null })).toBe("Upgrades and add-ons");
    expect(categorizePayment({ description: "Private Party 10 Guests", productType: null })).toBe("Other");
  });

  it("recognises day passes, upgrades, extra visits and fees", () => {
    expect(categorizePayment({ description: "The Gilmore — reservation Dec 11, 6:00 PM", productType: "DAY_PASS" })).toBe("Day passes");
    expect(categorizePayment({ description: "The Gilmore", productType: null })).toBe("Day passes");
    // The Gilmore Plus is a monthly membership, not the day pass it shares a name with.
    expect(categorizePayment({ description: "The Gilmore Plus — Dec 11, 2026 – Jan 11, 2027", productType: "RECURRING" })).toBe("Renewals");
    expect(categorizePayment({ description: "The Gilmore Plus — signup", productType: "RECURRING" })).toBe("New memberships");
    expect(categorizePayment({ description: "The Gilmore Plus + Guest — Dec 11, 2026 – Jan 11, 2027", productType: "RECURRING" })).toBe("Renewals");
    expect(categorizePayment({ description: "Upgrade to The Tin Cup — prorated for the rest of your current period", productType: "RECURRING" })).toBe("Upgrades and add-ons");
    expect(categorizePayment({ description: "Jamie Doe (family, 50% off) — rest of current period", productType: "RECURRING" })).toBe("Upgrades and add-ons");
    expect(categorizePayment({ description: "Extra visit — Dec 9", productType: "RECURRING" })).toBe("Extra visits");
    expect(categorizePayment({ description: "Early cancellation — The Tin Cup", productType: "RECURRING" })).toBe("Cancellation fees");
    expect(categorizePayment({ description: "Winter League — Week 3 entry", productType: null })).toBe("League");
    expect(categorizePayment({ description: "Anything", productType: null, isSale: true })).toBe("Shop");
    expect(categorizePayment({ description: null, productType: null })).toBe("Other");
  });
});

describe("classifyCancellation", () => {
  const window = dayWindow("2026-12-11", NY);
  const at = (iso: string) => new Date(iso);
  const base = { status: "ACTIVE", cancelledAt: null, cancelRequestedAt: null, scheduledThatDay: false };

  it("ended: the membership stopped that day", () => {
    expect(classifyCancellation({ ...base, status: "CANCELLED", cancelledAt: at("2026-12-11T09:00:29Z") }, window)).toBe("ended");
  });

  it("scheduled: set that day to end later, whether or not it has ended since", () => {
    expect(classifyCancellation({ ...base, status: "CANCEL_SCHEDULED", scheduledThatDay: true }, window)).toBe("scheduled");
    expect(classifyCancellation({ ...base, status: "CANCELLED", cancelledAt: at("2027-01-03T10:10:00Z"), scheduledThatDay: true }, window)).toBe("scheduled");
    expect(classifyCancellation({ ...base, status: "CANCEL_SCHEDULED", cancelRequestedAt: at("2026-12-11T15:00:00Z") }, window)).toBe("scheduled");
  });

  it("requested: the member asked and nobody has acted yet", () => {
    expect(classifyCancellation({ ...base, cancelRequestedAt: at("2026-12-11T15:00:00Z") }, window)).toBe("requested");
  });

  it("leaves out a cancellation that was undone, and anything from another day", () => {
    expect(classifyCancellation({ ...base, scheduledThatDay: true }, window)).toBeNull();
    expect(classifyCancellation({ ...base, status: "CANCELLED", cancelledAt: at("2026-12-10T20:00:00Z") }, window)).toBeNull();
    expect(classifyCancellation({ ...base, status: "CANCEL_SCHEDULED", cancelRequestedAt: at("2026-12-09T15:00:00Z") }, window)).toBeNull();
  });
});

describe("perMonthCents", () => {
  it("turns any billing period into a monthly figure", () => {
    expect(perMonthCents(10000, "MONTHLY")).toBe(10000);
    expect(perMonthCents(120000, "YEARLY")).toBe(10000);
    expect(perMonthCents(30000, "QUARTERLY")).toBe(10000);
    expect(perMonthCents(10000, null)).toBe(10000);
  });
});

describe("summarizeDay", () => {
  const summary = summarizeDay({
    payments: [
      { locationId: "lou", amountCents: 10600, taxCents: 600, surchargeCents: 0, category: "Renewals" },
      { locationId: "lou", amountCents: 6360, taxCents: 360, surchargeCents: 0, category: "New memberships" },
      { locationId: "cla", amountCents: 10300, taxCents: 0, surchargeCents: 300, category: "Renewals" },
    ],
    refunds: [
      { locationId: "cla", amountCents: 5000, settled: true },
      { locationId: "lou", amountCents: 100, settled: false },
    ],
    failures: [
      { locationId: "cla", amountCents: 6000, recovered: false },
      { locationId: "lou", amountCents: 10600, recovered: true },
    ],
    writeOffs: [{ locationId: "cla", amountCents: 6000 }],
    newMemberships: [{ locationId: "lou", monthlyCents: 6000 }],
    cancellations: [
      { locationId: "cla", kind: "ended", monthlyCents: 6000 },
      { locationId: "lou", kind: "scheduled", monthlyCents: 10000 },
      { locationId: "lou", kind: "requested", monthlyCents: 10000 },
    ],
  });

  it("counts payments less the refunds that have gone back", () => {
    expect(summary.total).toMatchObject({ payments: 3, grossCents: 27260, refunds: 1, refundedCents: 5000, netCents: 22260, taxCents: 960, surchargeCents: 300 });
  });

  it("counts failures, write-offs, new memberships and cancellations", () => {
    expect(summary.total).toMatchObject({ failures: 2, failedCents: 16600, failuresRecovered: 1, writeOffs: 1, writtenOffCents: 6000, newMemberships: 1, newMonthlyCents: 6000, ended: 1, endedMonthlyCents: 6000, scheduled: 1, requested: 1 });
  });

  it("keeps each location's own totals, which add up to the whole", () => {
    const lou = summary.byLocation.get("lou")!;
    const cla = summary.byLocation.get("cla")!;
    expect(lou.netCents).toBe(16960);
    expect(cla.netCents).toBe(5300);
    expect(lou.netCents + cla.netCents).toBe(summary.total.netCents);
    expect(cla.ended).toBe(1);
    expect(lou.ended).toBe(0);
  });

  it("lists what the money was for in a fixed order, without empty rows", () => {
    expect(summary.categories).toEqual([
      { category: "New memberships", payments: 1, cents: 6360 },
      { category: "Renewals", payments: 2, cents: 20900 },
    ]);
  });
});

describe("guestSource", () => {
  it("tells where the guest was added from the note the system leaves on the invoice", () => {
    expect(guestSource({ description: "Playing guest fee (2 guests) — Bay 1, Sat, Dec 12 at 6:00 PM", adminNotes: "Added at the bay kiosk (Bay 1)" })).toBe("Added at the kiosk");
    expect(guestSource({ description: "Playing guest fee — Bay 3, Sat, Dec 12 at 6:00 PM", adminNotes: "Member app reservation bk_1" })).toBe("Added to a member's reservation");
    expect(guestSource({ description: "Reservation Dec 11", isGuestBooking: true })).toBe("Added to a member's reservation");
  });

  it("falls back to the description for charges made by hand or brought over from GymDesk", () => {
    expect(guestSource({ description: "7 Unauthorized Guests" })).toBe("Unauthorized guest charges");
    expect(guestSource({ description: "Guest Pass" })).toBe("Other guest fees");
    expect(guestSource({ description: null })).toBe("Other guest fees");
  });
});

describe("paymentParts", () => {
  const dayPass = { category: "Day passes" as const, productType: "DAY_PASS", description: "The Gilmore — signup" };

  it("leaves an ordinary payment whole", () => {
    expect(paymentParts({ amountCents: 10600, category: "Renewals", productType: "RECURRING", description: "The Tin Cup — Dec 11, 2026 – Jan 10, 2027" })).toEqual([{ category: "Renewals", guestSource: null, cents: 10600 }]);
    expect(paymentParts({ ...dayPass, amountCents: 4000, lines: [{ description: "The Gilmore — day pass", totalCents: 4000 }] })).toEqual([{ category: "Day passes", guestSource: null, cents: 4000 }]);
  });

  it("puts a guest fee under where the guest was added", () => {
    expect(paymentParts({ amountCents: 5000, category: "Additional guests", productType: null, description: "Playing guest fee (2 guests) — Bay 1", adminNotes: "Added at the bay kiosk (Bay 1)" })).toEqual([
      { category: "Additional guests", guestSource: "Added at the kiosk", cents: 5000 },
    ]);
  });

  it("splits a day pass bought with guests, tax included, so the parts add up to the payment", () => {
    // $40 pass + 2 guests at $25, 6% tax: $95.40 paid.
    const parts = paymentParts({
      ...dayPass,
      amountCents: 9540,
      lines: [
        { description: "The Gilmore — day pass", totalCents: 4000 },
        { description: "Guest add-on — 2 guests (today)", totalCents: 5000 },
      ],
    });
    expect(parts).toEqual([
      { category: "Day passes", guestSource: null, cents: 4240 },
      { category: "Additional guests", guestSource: "Day pass guests", cents: 5300 },
    ]);
    expect(parts.reduce((s, p) => s + p.cents, 0)).toBe(9540);
  });

  it("does not split a monthly membership that includes a guest", () => {
    expect(
      paymentParts({
        amountCents: 15000,
        category: "New memberships",
        productType: "RECURRING",
        description: "The Tin Cup + Guest — signup",
        lines: [
          { description: "The Tin Cup", totalCents: 10000 },
          { description: "Guest add-on — 1 guest on every visit", totalCents: 5000 },
        ],
      }),
    ).toEqual([{ category: "New memberships", guestSource: null, cents: 15000 }]);
  });
});

describe("summarizeDay with guests", () => {
  const none = { refunds: [], failures: [], writeOffs: [], newMemberships: [], cancellations: [] };
  const pay = (amountCents: number, parts: ReturnType<typeof paymentParts>) => ({ locationId: "lou", amountCents, taxCents: 0, surchargeCents: 0, category: parts[0].category, parts });
  const summary = summarizeDay({
    ...none,
    payments: [
      pay(9000, [
        { category: "Day passes", guestSource: null, cents: 4000 },
        { category: "Additional guests", guestSource: "Day pass guests", cents: 5000 },
      ]),
      pay(2500, [{ category: "Additional guests", guestSource: "Added at the kiosk", cents: 2500 }]),
      pay(2500, [{ category: "Additional guests", guestSource: "Added to a member's reservation", cents: 2500 }]),
      pay(5000, [{ category: "Additional guests", guestSource: "Added to a member's reservation", cents: 5000 }]),
    ],
  });

  it("breaks additional guests down by where the guest was added", () => {
    expect(summary.categories).toEqual([
      { category: "Day passes", payments: 1, cents: 4000 },
      {
        category: "Additional guests",
        payments: 4,
        cents: 15000,
        guestSources: [
          { source: "Added to a member's reservation", payments: 2, cents: 7500 },
          { source: "Day pass guests", payments: 1, cents: 5000 },
          { source: "Added at the kiosk", payments: 1, cents: 2500 },
        ],
      },
    ]);
  });

  it("still counts a split payment once in the day's total", () => {
    expect(summary.total).toMatchObject({ payments: 4, grossCents: 19000, netCents: 19000 });
    expect(summary.categories.reduce((s, c) => s + c.cents, 0)).toBe(summary.total.grossCents);
  });
});
