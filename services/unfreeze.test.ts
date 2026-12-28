// Unfreezing a membership.
//
// A membership that comes off a freeze is charged that day for a full period at its
// usual rate, and that day becomes its renewal date. These run the real renewal run
// and the real invoice sums on a small in-memory database; only the card itself is
// stood in for.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type SubRow = {
  id: string; memberId: string; planId: string; locationId: string; status: string; startDate: Date;
  paidThroughDate: Date | null; nextInvoiceDate: Date | null; autoRenew: boolean; billingCadence: string;
  priceCents: number; guestCount: number; guestCents: number; cardSurchargeExempt: boolean; missedRenewals: number;
  cancelScheduledFor: Date | null; pendingChangeAt: Date | null;
  familyOfSubscriptionId: string | null; billedToMemberId: string | null; familyDiscountPercent: number | null;
  freezeStartDate: Date | null; freezeResumeDate: Date | null; freezeReason: string | null;
  plan: { name: string; productType: string; durationDays: number | null; category: string };
  member: { id: string; organizationId: string; status: string; firstName: string; lastName: string; email: string; locationId: string; setupRequiredAt: Date | null };
  location: { id: string; timezone: string; taxRateBps: number; cardSurchargeBps: number };
};
type InvoiceRow = {
  id: string; number: number; memberId: string; locationId: string; organizationId: string | null; subscriptionId: string | null;
  status: string; dueDate: Date; scheduledFor: Date | null; description: string | null;
  subtotalCents: number; discountCents: number; taxCents: number; surchargeCents: number; totalCents: number; refundedCents: number;
  attemptCount: number; lastFailureReason: string | null; paidAt: Date | null;
  lineItems: { description: string; unitCents: number; totalCents: number }[];
};

const db = {
  subs: [] as SubRow[],
  invoices: [] as InvoiceRow[],
  cards: [] as { id: string; memberId: string; status: string; squareCardId: string | null; isDefault: boolean; createdAt: Date }[],
  /** Ongoing discounts a member holds (a DiscountApplication with no invoice). */
  standing: [] as { memberId: string; invoiceId: string | null; discountId: string; appliedAt: Date; discount: Row }[],
  discountUses: [] as { discountId: string; invoiceId: string; amountCents: number }[],
};
/** What happened, in order: a card charge, a look at the door. */
const log: string[] = [];
const memberMessages: string[] = [];
const audits: { action: string; entityType: string; before?: Row; after?: Row; metadata?: Row }[] = [];
/** Set to make the card decline. */
let decline: string | null = null;

/** The part of Prisma's `where` these code paths use. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some((w) => matches(row, w));
    const value = row[key];
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    if (cond === null || typeof cond !== "object") return value === cond;
    const c = cond as { in?: unknown[]; not?: unknown; lt?: Date | number; lte?: Date | number; gt?: Date | number; gte?: Date | number };
    if (c.in) return c.in.includes(value);
    if ("not" in c) return value !== c.not;
    if (c.lt !== undefined || c.lte !== undefined || c.gt !== undefined || c.gte !== undefined) {
      if (value == null) return false;
      const v = value as Date | number;
      return (c.lt === undefined || v < c.lt) && (c.lte === undefined || v <= c.lte) && (c.gt === undefined || v > c.gt) && (c.gte === undefined || v >= c.gte);
    }
    // A filter on a related row.
    return value != null && typeof value === "object" && matches(value as Row, cond as Row);
  });
}

const joined = (inv: InvoiceRow) => ({ ...inv, member: db.subs.find((s) => s.memberId === inv.memberId)!.member });
let seq = 0;

const prisma = {
  membershipSubscription: {
    // A read is a snapshot, as it is from the database: later writes do not change it.
    findUnique: async ({ where }: { where: { id: string } }) => {
      const s = db.subs.find((x) => x.id === where.id);
      return s ? { ...s } : null;
    },
    findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
      const s = db.subs.find((x) => x.id === where.id);
      if (!s) throw new Error("not found");
      return { ...s };
    },
    findMany: async ({ where }: { where: Row }) => db.subs.filter((s) => matches(s, where)).map((s) => ({ ...s })),
    update: async ({ where, data }: { where: { id: string }; data: Partial<SubRow> }) => Object.assign(db.subs.find((s) => s.id === where.id)!, data),
    updateMany: async ({ where, data }: { where: Row; data: Partial<SubRow> }) => {
      const hit = db.subs.filter((s) => matches(s, where));
      for (const s of hit) Object.assign(s, data);
      return { count: hit.length };
    },
    count: async ({ where }: { where: Row }) => db.subs.filter((s) => matches(s, where)).length,
  },
  invoice: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const inv = db.invoices.find((i) => i.id === where.id);
      return inv ? joined(inv) : null;
    },
    findFirst: async ({ where }: { where: Row }) => db.invoices.find((i) => matches(i, where)) ?? null,
    findMany: async ({ where }: { where: Row }) => db.invoices.filter((i) => matches(i, where)),
    create: async ({ data }: { data: Row & { lineItems: { create: InvoiceRow["lineItems"] } } }) => {
      const { lineItems, ...rest } = data;
      const inv = { ...(rest as unknown as InvoiceRow), id: `inv${++seq}`, number: 12000 + seq, refundedCents: 0, attemptCount: 0, lastFailureReason: null, paidAt: null, lineItems: lineItems.create };
      db.invoices.push(inv);
      return inv;
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<InvoiceRow> }) => {
      const inv = db.invoices.find((i) => i.id === where.id)!;
      for (const [k, v] of Object.entries(data)) if (v !== undefined) (inv as Row)[k] = v;
      return inv;
    },
  },
  paymentMethod: { findFirst: async ({ where }: { where: Row }) => db.cards.find((c) => matches(c, where)) ?? null },
  membershipPlan: { findUnique: async () => ({ cancelOfferOnly: false, name: "The Tin Cup", productType: "RECURRING" }) },
  discountApplication: {
    findMany: async ({ where }: { where: Row }) => db.standing.filter((m) => matches(m, where)),
    count: async () => 0,
    create: async ({ data }: { data: { discountId: string; invoiceId: string; amountCents: number } }) => {
      db.discountUses.push(data);
      return data;
    },
  },
  member: { updateMany: async () => ({ count: 0 }), update: async () => ({}) },
  location: { findUnique: async () => ({ slug: "louisville" }) },
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/audit", () => ({
  audit: async (entry: (typeof audits)[number]) => {
    audits.push(entry);
  },
}));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/notify", () => ({ sendEmail: async () => ({ ok: true }) }));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string) => {
    memberMessages.push(kind);
  },
}));
vi.mock("@/lib/access-sync", () => ({
  computeDesiredAccessState: async () => {
    log.push("door");
    return { enabled: true, reason: "unfreeze", desiredGroupIds: [] };
  },
  applyAccessState: async () => ({ enabled: true, reason: "" }),
  syncAccessForPayer: async () => undefined,
}));
vi.mock("@/lib/square", async (original) => ({ ...(await original<typeof import("@/lib/square")>()), isSquareConfigured: async () => true }));
vi.mock("./gift-credit.service", () => ({
  takeGiftCredit: async () => ({ cents: 0, uses: [] }),
  giveBackGiftCredit: async () => undefined,
  recordGiftCreditUse: () => undefined,
  giftCreditLine: () => "",
  giftCreditBalance: async () => ({ cents: 0, gifts: [] }),
}));
vi.mock("./portal-membership.service", () => ({ applyPendingChangeIfDue: async () => false }));
vi.mock("./member-standing.service", () => ({ settleAfterSubscriptionEnded: async () => undefined, settleAfterGuestPassStarted: async () => undefined }));
// The card. Everything around it (the invoice, what being paid does to the membership) is the real thing.
vi.mock("./billing.service", async (original) => {
  const actual = await original<typeof import("./billing.service")>();
  return {
    ...actual,
    chargeInvoiceWithDefaultCard: async (invoiceId: string, actorId?: string) => {
      const inv = db.invoices.find((i) => i.id === invoiceId)!;
      log.push(`charge ${inv.totalCents}`);
      if (decline) {
        Object.assign(inv, { status: "PAST_DUE", attemptCount: inv.attemptCount + 1, lastFailureReason: decline });
        throw new Error(decline);
      }
      await actual.onInvoicePaid(invoiceId, { paidCents: inv.totalCents, method: "CARD", actorId, receipt: false });
    },
  };
});

import { applyScheduledFreezeTransitions, unfreezeSubscription } from "./membership.service";
import { generateDueInvoices } from "./recurring-billing.service";

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
/** Frozen since the spring, as carried over from GymDesk: no renewal since, auto-renew off. */
const frozen = (over: Partial<SubRow> = {}): SubRow => ({
  id: "sub1", memberId: "m1", planId: "plan_tincup", locationId: "loc1", status: "FROZEN", startDate: new Date("2025-12-24T12:00:00Z"),
  paidThroughDate: null, nextInvoiceDate: new Date("2026-10-24T12:00:00Z"), autoRenew: false, billingCadence: "MONTHLY",
  priceCents: 12500, guestCount: 1, guestCents: 2500, cardSurchargeExempt: false, missedRenewals: 0,
  cancelScheduledFor: null, pendingChangeAt: null, familyOfSubscriptionId: null, billedToMemberId: null, familyDiscountPercent: null,
  freezeStartDate: day("2026-04-24"), freezeResumeDate: null, freezeReason: "Travel",
  plan: { name: "The Tin Cup", productType: "RECURRING", durationDays: null, category: "MEMBER" },
  member: { id: "m1", organizationId: "org1", status: "FROZEN", firstName: "Pat", lastName: "Member", email: "pat@example.com", locationId: "loc1", setupRequiredAt: null },
  location: { id: "loc1", timezone: "America/New_York", taxRateBps: 600, cardSurchargeBps: 0 },
  ...over,
});
const card = () => ({ id: "pm1", memberId: "m1", status: "ACTIVE", squareCardId: "ccof:1", isDefault: true, createdAt: day("2026-10-22") });
/** 25% off every renewal (military, first responders, students, seniors). */
const service25 = () => ({
  memberId: "m1", invoiceId: null, discountId: "d_service25", appliedAt: day("2026-12-10"),
  discount: { id: "d_service25", code: "SERVICE25", name: "25% off", type: "PERCENT", value: 25, scope: "FOREVER", active: true, recurringMonths: null, endsAt: null, planRestrictions: [] },
});
const membership = () => db.subs[0];
const iso = (d: Date | null) => d?.toISOString() ?? null;

beforeEach(() => {
  db.subs = [frozen()];
  db.invoices = [];
  db.cards = [card()];
  db.standing = [];
  db.discountUses = [];
  log.length = 0;
  memberMessages.length = 0;
  audits.length = 0;
  decline = null;
  seq = 0;
  vi.useFakeTimers();
  // 12:18 PM Eastern on Monday Dec 28.
  vi.setSystemTime(new Date("2026-12-28T17:18:53Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("unfreezing a membership", () => {
  it("charges the card that day for a full month at the usual rate", async () => {
    db.standing = [service25()];
    const result = await unfreezeSubscription("sub1", "admin1");

    expect(db.invoices).toHaveLength(1);
    const inv = db.invoices[0];
    // $125.00 (The Tin Cup + a guest) less 25%, plus 6% tax: what this member's renewals come to.
    expect(inv.lineItems.map((l) => [l.description, l.unitCents])).toEqual([["The Tin Cup", 10000], ["Guest add-on — 1 guest on every visit", 2500]]);
    expect(inv).toMatchObject({ subtotalCents: 12500, discountCents: 3125, taxCents: 563, totalCents: 9938, status: "PAID", subscriptionId: "sub1" });
    expect(db.discountUses).toEqual([{ discountId: "d_service25", memberId: "m1", invoiceId: inv.id, amountCents: 3125 }]);
    expect(log).toContain("charge 9938");
    expect(result.billing).toMatchObject({ outcome: "paid", chargedCents: 9938, note: null, invoice: { id: inv.id, totalCents: 9938 } });
  });

  it("makes that day the renewal date", async () => {
    const result = await unfreezeSubscription("sub1", "admin1");

    const inv = db.invoices[0];
    expect(iso(inv.scheduledFor)).toBe("2026-12-28T00:00:00.000Z");
    expect(inv.description).toBe("The Tin Cup + Guest — Dec 28, 2026 – Jan 27, 2027");
    expect(membership()).toMatchObject({ status: "ACTIVE", autoRenew: true, freezeStartDate: null, freezeReason: null });
    expect(iso(membership().paidThroughDate)).toBe("2027-01-28T00:00:00.000Z");
    expect(iso(membership().nextInvoiceDate)).toBe("2027-01-28T00:00:00.000Z");
    expect(iso(result.billing!.billingDate)).toBe("2026-12-28T00:00:00.000Z");
    expect(iso(result.nextInvoiceDate)).toBe("2027-01-28T00:00:00.000Z");
  });

  it("charges the full rate with nothing prorated, whatever was left of the old period", async () => {
    // Paid through Jan 10 when it was frozen; unfrozen Dec 28.
    db.subs = [frozen({ paidThroughDate: day("2027-01-10"), nextInvoiceDate: day("2027-01-10"), autoRenew: true })];
    await unfreezeSubscription("sub1", "admin1");

    expect(db.invoices[0]).toMatchObject({ subtotalCents: 12500, discountCents: 0, taxCents: 750, totalCents: 13250, status: "PAID" });
    expect(iso(membership().paidThroughDate)).toBe("2027-01-28T00:00:00.000Z");
    expect(iso(membership().nextInvoiceDate)).toBe("2027-01-28T00:00:00.000Z");
  });

  it("renews on the day it was unfrozen at the club, even late in the evening", async () => {
    // 8:00 PM Eastern on Dec 28 is already Dec 29 in UTC.
    vi.setSystemTime(new Date("2026-12-29T01:00:00Z"));
    await unfreezeSubscription("sub1", "admin1");

    expect(iso(db.invoices[0].scheduledFor)).toBe("2026-12-28T00:00:00.000Z");
    expect(db.invoices[0].status).toBe("PAID");
    expect(iso(membership().nextInvoiceDate)).toBe("2027-01-28T00:00:00.000Z");
  });

  it("settles the payment before the door is looked at", async () => {
    await unfreezeSubscription("sub1", "admin1");
    expect(log[0]).toBe("charge 13250");
    expect(log[log.length - 1]).toBe("door");
  });

  it("records what was billed in the membership's history", async () => {
    await unfreezeSubscription("sub1", "admin1");
    const entry = audits.find((a) => a.action === "membership.unfreeze")!;
    expect(entry.before).toMatchObject({ status: "FROZEN", autoRenew: false });
    expect(entry.after).toMatchObject({ status: "ACTIVE", autoRenew: true });
    expect(entry.metadata).toMatchObject({ billedOnUnfreeze: { billingDate: "2026-12-28", outcome: "paid", invoiceId: "inv1", chargedCents: 13250 } });
  });

  it("is not billed twice when the button is pressed twice", async () => {
    await unfreezeSubscription("sub1", "admin1");
    await expect(unfreezeSubscription("sub1", "admin1")).rejects.toThrow("This membership is not frozen");
    expect(db.invoices).toHaveLength(1);
    expect(log.filter((l) => l.startsWith("charge"))).toHaveLength(1);
  });
});

describe("when the card can't be charged", () => {
  it("a declined card leaves the membership running with the invoice past due", async () => {
    decline = "GENERIC_DECLINE — the bank declined the card";
    const result = await unfreezeSubscription("sub1", "admin1");

    expect(result.billing).toMatchObject({ outcome: "failed", chargedCents: 0, note: "GENERIC_DECLINE — the bank declined the card", invoice: { totalCents: 13250 } });
    expect(db.invoices[0].status).toBe("PAST_DUE");
    // Off the freeze and due to renew on the 28th: the unpaid invoice is retried like any failed renewal.
    expect(membership().status).toBe("ACTIVE");
    expect(membership().paidThroughDate).toBeNull();
    expect(iso(membership().nextInvoiceDate)).toBe("2027-01-28T00:00:00.000Z");
  });

  it("no card on file leaves the invoice open", async () => {
    db.cards = [];
    const result = await unfreezeSubscription("sub1", "admin1");

    expect(result.billing).toMatchObject({ outcome: "open", chargedCents: 0, invoice: { totalCents: 13250 } });
    expect(db.invoices[0].status).toBe("SCHEDULED");
    expect(log.filter((l) => l.startsWith("charge"))).toHaveLength(0);
    expect(membership().status).toBe("ACTIVE");
  });
});

describe("what unfreezing does not bill", () => {
  it("a freeze that had not started yet: it is called off and the renewal date stays where it was", async () => {
    db.subs = [frozen({ status: "FREEZE_SCHEDULED", autoRenew: true, paidThroughDate: day("2027-01-10"), nextInvoiceDate: day("2027-01-10"), freezeStartDate: day("2027-01-10"), freezeResumeDate: day("2027-03-10") })];
    const result = await unfreezeSubscription("sub1", "admin1");

    expect(result.billing).toBeNull();
    expect(db.invoices).toHaveLength(0);
    expect(membership()).toMatchObject({ status: "ACTIVE", freezeStartDate: null, freezeResumeDate: null });
    expect(iso(membership().nextInvoiceDate)).toBe("2027-01-10T00:00:00.000Z");
  });

  it("a family member: their dues stay on the account holder's invoice", async () => {
    db.subs = [frozen({ familyOfSubscriptionId: "sub_holder", billedToMemberId: "m_holder" })];
    const result = await unfreezeSubscription("sub1", "admin1");

    expect(result.billing).toBeNull();
    expect(db.invoices).toHaveLength(0);
    expect(membership().status).toBe("ACTIVE");
    expect(iso(membership().nextInvoiceDate)).toBe("2026-10-24T12:00:00.000Z");
  });

  it("a membership that is not frozen: nothing changes", async () => {
    for (const status of ["ACTIVE", "CANCELLED", "CANCEL_SCHEDULED", "PENDING"]) {
      db.subs = [frozen({ status })];
      await expect(unfreezeSubscription("sub1", "admin1")).rejects.toThrow("This membership is not frozen");
      expect(membership().status).toBe(status);
    }
    expect(db.invoices).toHaveLength(0);
  });
});

describe("a freeze that ends on its own date", () => {
  it("is made due that day just after midnight, and charged by that morning's billing run", async () => {
    db.subs = [frozen({ freezeResumeDate: day("2026-12-28"), paidThroughDate: day("2027-01-10"), nextInvoiceDate: day("2027-01-10") })];

    // The freeze job: 12:15 AM Eastern.
    const r = await applyScheduledFreezeTransitions(new Date("2026-12-28T05:15:00Z"));
    expect(r.resumed).toBe(1);
    expect(membership()).toMatchObject({ status: "ACTIVE", autoRenew: true, freezeResumeDate: null });
    expect(iso(membership().nextInvoiceDate)).toBe("2026-12-28T00:00:00.000Z");
    // Nobody is charged in the middle of the night.
    expect(db.invoices).toHaveLength(0);

    // The billing run: 6:00 AM Eastern.
    await generateDueInvoices(new Date("2026-12-28T11:00:00Z"));
    expect(db.invoices).toHaveLength(1);
    expect(db.invoices[0]).toMatchObject({ totalCents: 13250, status: "PAID" });
    expect(iso(db.invoices[0].scheduledFor)).toBe("2026-12-28T00:00:00.000Z");
    expect(iso(membership().paidThroughDate)).toBe("2027-01-28T00:00:00.000Z");
    expect(iso(membership().nextInvoiceDate)).toBe("2027-01-28T00:00:00.000Z");
  });
});
