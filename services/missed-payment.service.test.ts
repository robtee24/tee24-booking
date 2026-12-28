// What happens to a payment that is never made.
//
// A renewal still unpaid the day before the next renewal is cancelled, and the next
// renewal is charged as usual. A second renewal missed in a row ends the membership
// the day before the renewal after it. Nothing stays unpaid for more than 30 days.
import { beforeEach, describe, expect, it, vi } from "vitest";

type InvoiceRow = {
  id: string; number: number; memberId: string; locationId: string; organizationId: string; subscriptionId: string | null;
  status: string; dueDate: Date; scheduledFor: Date | null; description: string; totalCents: number; refundedCents: number;
  attemptCount: number; lastFailureReason: string | null; nextRetryAt: Date | null; adminNotes: string | null; paidAt: Date | null;
};
type SubRow = {
  id: string; memberId: string; status: string; billingCadence: string; nextInvoiceDate: Date | null; paidThroughDate: Date | null;
  missedRenewals: number; guestCount: number; familyOfSubscriptionId: string | null; billedToMemberId: string | null;
  plan: { name: string; productType: string; durationDays: number | null; category: string };
};

const db = { invoices: [] as InvoiceRow[], subs: [] as SubRow[], pendingCharges: [] as string[] };
const doorSyncs: { memberId: string; announce: boolean | undefined }[] = [];
const cancelled: { subscriptionId: string; reason: string; unpaidCents: number | undefined; refund: boolean }[] = [];
const staffNotices: string[] = [];
const memberMessages: string[] = [];

const OPEN = ["SCHEDULED", "PAST_DUE", "FAILED"];

/** The part of Prisma's `where` these rules use: equality, in, not, lt, gt. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond === null || typeof cond !== "object" || cond instanceof Date) return value === cond;
    const c = cond as { in?: unknown[]; not?: unknown; lt?: Date | number; gt?: Date | number };
    if (c.in) return c.in.includes(value);
    if ("not" in c) return value !== c.not;
    if (value == null) return false;
    if (c.lt !== undefined) return (value as Date | number) < c.lt;
    if (c.gt !== undefined) return (value as Date | number) > c.gt;
    throw new Error(`where not handled: ${key}`);
  });
}

const joined = (inv: InvoiceRow) => ({
  ...inv,
  member: { id: inv.memberId, firstName: "Pat", lastName: "Member", email: "pat@example.com", organizationId: "org1", locationId: "loc1" },
  location: { slug: "louisville", timezone: "America/New_York" },
  subscription: db.subs.find((s) => s.id === inv.subscriptionId) ?? null,
});

const prisma = {
  invoice: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const inv = db.invoices.find((i) => i.id === where.id);
      return inv ? joined(inv) : null;
    },
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      db.invoices.filter((i) => matches(i, where)).sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime()).map(joined),
    count: async ({ where }: { where: Record<string, unknown> }) => db.invoices.filter((i) => matches(i, where)).length,
    update: async ({ where, data }: { where: { id: string }; data: Partial<InvoiceRow> }) => Object.assign(db.invoices.find((i) => i.id === where.id)!, data),
  },
  charge: { count: async ({ where }: { where: { invoiceId: string } }) => db.pendingCharges.filter((id) => id === where.invoiceId).length },
  membershipSubscription: {
    findUnique: async ({ where }: { where: { id: string } }) => db.subs.find((s) => s.id === where.id) ?? null,
    findMany: async () => [],
    update: async ({ where, data }: { where: { id: string }; data: Partial<SubRow> }) => Object.assign(db.subs.find((s) => s.id === where.id)!, data),
  },
  member: { updateMany: async () => ({ count: 0 }) },
  location: { findUnique: async () => ({ slug: "louisville" }) },
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/admin-notify", () => ({
  adminNotify: async (n: { title: string }) => {
    staffNotices.push(n.title);
  },
}));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string) => {
    memberMessages.push(kind);
  },
}));
vi.mock("@/lib/access-sync", () => ({
  syncAccessForPayer: async (memberId: string, opts?: { announce?: boolean }) => {
    doorSyncs.push({ memberId, announce: opts?.announce });
  },
  computeDesiredAccessState: async () => ({ enabled: true, reason: "signup_success", desiredGroupIds: [] }),
  applyAccessState: async () => ({ enabled: true, reason: "" }),
}));
// Ending a membership clears everything the member owed on it (membership.service.ts).
vi.mock("./membership.service", () => ({
  cancelNowAndRefund: async (input: { subscriptionId: string; reason: string; refundLastPayment: boolean; nonPayment?: { unpaidCents: number } }) => {
    cancelled.push({ subscriptionId: input.subscriptionId, reason: input.reason, unpaidCents: input.nonPayment?.unpaidCents, refund: input.refundLastPayment });
    db.subs.find((s) => s.id === input.subscriptionId)!.status = "CANCELLED";
    for (const inv of db.invoices) if (inv.subscriptionId === input.subscriptionId && OPEN.includes(inv.status)) inv.status = "CANCELLED";
  },
}));

import { MAX_UNPAID_DAYS, cancelUnpaidPastDeadline, settleUnpaidInvoice, unpaidDeadlineYmd } from "./missed-payment.service";
import { handleUnpaidAtRenewal } from "./recurring-billing.service";
import { onInvoicePaid } from "./billing.service";

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
/** 6:00 AM at the club (Eastern), in winter. */
const sixAm = (ymd: string) => new Date(`${ymd}T11:00:00Z`);

let n = 0;
const sub = (over: Partial<SubRow> = {}): SubRow => ({
  id: "sub1", memberId: "m1", status: "ACTIVE", billingCadence: "MONTHLY", nextInvoiceDate: day("2027-02-15"), paidThroughDate: day("2027-01-15"),
  missedRenewals: 0, guestCount: 0, familyOfSubscriptionId: null, billedToMemberId: null,
  plan: { name: "The Tin Cup", productType: "RECURRING", durationDays: null, category: "MEMBERSHIP" }, ...over,
});
const renewal = (id: string, due: string, over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id, number: 11000 + n++, memberId: "m1", locationId: "loc1", organizationId: "org1", subscriptionId: "sub1", status: "PAST_DUE",
  dueDate: day(due), scheduledFor: day(due), description: "The Tin Cup — period", totalCents: 10000, refundedCents: 0,
  attemptCount: 4, lastFailureReason: "GENERIC_DECLINE", nextRetryAt: null, adminNotes: null, paidAt: null, ...over,
});
const guestFee = (id: string, due: string, over: Partial<InvoiceRow> = {}): InvoiceRow =>
  renewal(id, due, { subscriptionId: null, scheduledFor: null, description: "Playing guest fee — Bay 9", totalCents: 2500, attemptCount: 0, lastFailureReason: "No card on file", ...over });
const status = (id: string) => db.invoices.find((i) => i.id === id)!.status;
const membership = () => db.subs[0];

beforeEach(() => {
  db.invoices = [];
  db.subs = [sub()];
  db.pendingCharges = [];
  doorSyncs.length = 0;
  cancelled.length = 0;
  staffNotices.length = 0;
  memberMessages.length = 0;
});

describe("the day an unpaid payment is given up on", () => {
  const monthly = (next: string | null) => ({ billingCadence: "MONTHLY", nextInvoiceDate: next ? day(next) : null });

  it("is the day before the next renewal", () => {
    expect(unpaidDeadlineYmd({ dueDate: day("2027-01-15") }, monthly("2027-02-15"))).toBe("2027-02-14");
    expect(unpaidDeadlineYmd({ dueDate: day("2026-12-01") }, monthly("2027-01-01"))).toBe("2026-12-31");
    // February: the next renewal comes round in 28 days.
    expect(unpaidDeadlineYmd({ dueDate: day("2027-02-01") }, monthly("2027-03-01"))).toBe("2027-02-28");
    expect(unpaidDeadlineYmd({ dueDate: day("2027-01-31") }, monthly(null))).toBe("2027-02-27");
  });

  it("follows the membership's own next billing date when staff have moved it", () => {
    expect(unpaidDeadlineYmd({ dueDate: day("2026-11-30") }, monthly("2026-12-28"))).toBe("2026-12-27");
  });

  it("is never more than 30 days after the payment was due", () => {
    // Carried over unpaid from months ago: the membership's next renewal is long after it.
    expect(unpaidDeadlineYmd({ dueDate: day("2026-08-04") }, monthly("2027-01-04"))).toBe("2026-09-03");
    expect(unpaidDeadlineYmd({ dueDate: day("2027-01-15") }, { billingCadence: "YEARLY", nextInvoiceDate: day("2028-01-15") })).toBe("2027-02-14");
    expect(MAX_UNPAID_DAYS).toBe(30);
  });

  it("is 30 days after it was due for anything that is not a membership payment", () => {
    expect(unpaidDeadlineYmd({ dueDate: new Date("2026-12-18T02:24:00Z") })).toBe("2027-01-17");
  });
});

describe("a renewal that is never paid", () => {
  it("is left alone until 6 AM on the day before the next renewal", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    await cancelUnpaidPastDeadline(sixAm("2027-02-13"));
    await cancelUnpaidPastDeadline(new Date("2027-02-13T23:30:00Z")); // the evening before, at the club
    await cancelUnpaidPastDeadline(new Date("2027-02-14T09:00:00Z")); // 4 AM on the day
    expect(status("jan")).toBe("PAST_DUE");
    expect(membership().missedRenewals).toBe(0);

    const r = await cancelUnpaidPastDeadline(sixAm("2027-02-14"));
    expect(status("jan")).toBe("CANCELLED");
    expect(r).toEqual({ voided: ["jan"], missedRenewals: ["jan"], membershipsCancelled: [] });
  });

  it("the first time: the payment is cancelled and the membership carries on, with the door still off", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    await cancelUnpaidPastDeadline(sixAm("2027-02-14"));

    expect(status("jan")).toBe("CANCELLED");
    expect(db.invoices[0].adminNotes).toContain("Missed renewal 1 of 2");
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 1 });
    expect(cancelled).toEqual([]);
    // Door access is worked out again, without telling the member it changed (it has not).
    expect(doorSyncs).toEqual([{ memberId: "m1", announce: false }]);
    expect(memberMessages).toEqual([]);
    expect(staffNotices).toEqual(["Pat Member missed a renewal"]);
  });

  it("the second time in a row: the membership ends the day before the renewal after it", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    await cancelUnpaidPastDeadline(sixAm("2027-02-14"));
    // The next renewal is billed as usual, and goes unpaid too.
    db.invoices.push(renewal("feb", "2027-02-15", { totalCents: 10600 }));
    membership().nextInvoiceDate = day("2027-03-15");

    await cancelUnpaidPastDeadline(sixAm("2027-03-13"));
    expect(membership().status).toBe("ACTIVE");

    const r = await cancelUnpaidPastDeadline(sixAm("2027-03-14"));
    expect(cancelled).toEqual([{ subscriptionId: "sub1", reason: "Non-payment", unpaidCents: 10600, refund: false }]);
    expect(membership()).toMatchObject({ status: "CANCELLED", missedRenewals: 2 });
    expect(status("feb")).toBe("CANCELLED");
    expect(r.membershipsCancelled).toEqual(["sub1"]);
  });

  it("a renewal that is paid wipes the slate clean", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    await cancelUnpaidPastDeadline(sixAm("2027-02-14"));
    expect(membership().missedRenewals).toBe(1);

    // February's renewal is paid.
    db.invoices.push(renewal("feb", "2027-02-15", { status: "SCHEDULED", attemptCount: 0 }));
    await onInvoicePaid("feb", { paidCents: 10000, method: "CARD", receipt: false });
    expect(membership().missedRenewals).toBe(0);

    // March's is missed: that is a first miss again, not the end of the membership.
    db.invoices.push(renewal("mar", "2027-03-15"));
    membership().nextInvoiceDate = day("2027-04-15");
    await cancelUnpaidPastDeadline(sixAm("2027-04-14"));
    expect(status("mar")).toBe("CANCELLED");
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 1 });
    expect(cancelled).toEqual([]);
  });

  it("paying something else on the membership (a freeze fee) does not wipe out a missed renewal", async () => {
    membership().missedRenewals = 1;
    db.invoices = [renewal("fee", "2027-02-20", { status: "SCHEDULED", scheduledFor: null, description: "Freeze fee — The Tin Cup", totalCents: 1000 })];
    await onInvoicePaid("fee", { paidCents: 1000, method: "CARD", receipt: false });
    expect(membership().missedRenewals).toBe(1);
  });

  it("an old unpaid month is cleared without counting when a later renewal was paid", async () => {
    // Carried over unpaid from November; December was paid.
    db.invoices = [renewal("nov", "2026-11-05"), renewal("dec", "2026-12-05", { status: "PAID" })];
    membership().nextInvoiceDate = day("2027-01-05");

    const r = await cancelUnpaidPastDeadline(sixAm("2026-12-28"));
    expect(status("nov")).toBe("CANCELLED");
    expect(r).toEqual({ voided: ["nov"], missedRenewals: [], membershipsCancelled: [] });
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 0 });
    // Nothing is owed and nothing was missed, so the door comes back on and the member is told.
    expect(doorSyncs).toEqual([{ memberId: "m1", announce: undefined }]);
  });

  it("several unpaid months at once: the second one ends the membership and the rest are cleared with it", async () => {
    db.invoices = [renewal("aug", "2026-08-04"), renewal("sep", "2026-09-04"), renewal("oct", "2026-10-04"), renewal("dec", "2026-12-04")];
    membership().nextInvoiceDate = day("2027-01-04");

    const r = await cancelUnpaidPastDeadline(sixAm("2026-12-28"));
    expect(db.invoices.map((i) => i.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED"]);
    expect(cancelled).toHaveLength(1);
    expect(r.membershipsCancelled).toEqual(["sub1"]);
    expect(membership().status).toBe("CANCELLED");
  });

  it("months already unpaid when the club moved from GymDesk count as one missed renewal, however many there are", async () => {
    const carriedOver = { lastFailureReason: "Imported from GymDesk (overdue at migration)" };
    db.invoices = [renewal("aug", "2026-08-04", carriedOver), renewal("sep", "2026-09-04", carriedOver), renewal("oct", "2026-10-04", carriedOver), renewal("dec", "2026-12-04", carriedOver)];
    membership().nextInvoiceDate = day("2027-01-04");

    // The three that are more than 30 days old go now; December's waits for the day before the next renewal.
    const r = await cancelUnpaidPastDeadline(sixAm("2026-12-28"));
    expect(db.invoices.map((i) => i.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED", "PAST_DUE"]);
    expect(r.membershipsCancelled).toEqual([]);
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 1 });

    await cancelUnpaidPastDeadline(sixAm("2027-01-03"));
    expect(status("dec")).toBe("CANCELLED");
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 1 });
    expect(cancelled).toEqual([]);

    // January's renewal is billed here, retried, and still not paid: now the membership ends.
    db.invoices.push(renewal("jan", "2027-01-04"));
    membership().nextInvoiceDate = day("2027-02-04");
    await cancelUnpaidPastDeadline(sixAm("2027-02-03"));
    expect(cancelled).toHaveLength(1);
    expect(membership().status).toBe("CANCELLED");
  });

  it("is left alone while a payment for it is going through", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    db.pendingCharges = ["jan"];
    expect(await settleUnpaidInvoice("jan")).toBe("busy");
    const r = await cancelUnpaidPastDeadline(sixAm("2027-02-14"));
    expect(status("jan")).toBe("PAST_DUE");
    expect(r.voided).toEqual([]);
    expect(membership().missedRenewals).toBe(0);
  });

  it("is not touched once it has been paid", async () => {
    db.invoices = [renewal("jan", "2027-01-15", { status: "PAID" })];
    expect(await settleUnpaidInvoice("jan")).toBe("not-open");
    expect(status("jan")).toBe("PAID");
  });
});

describe("nothing stays unpaid for more than 30 days", () => {
  it("cancels a guest fee 30 days after it was due, and not before", async () => {
    db.invoices = [guestFee("fee", "2026-12-18")];
    await cancelUnpaidPastDeadline(sixAm("2027-01-16"));
    expect(status("fee")).toBe("PAST_DUE");

    const r = await cancelUnpaidPastDeadline(sixAm("2027-01-17"));
    expect(status("fee")).toBe("CANCELLED");
    expect(db.invoices[0].adminNotes).toContain("Not paid within 30 days");
    expect(r).toEqual({ voided: ["fee"], missedRenewals: [], membershipsCancelled: [] });
    // Not a renewal: the membership is untouched.
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 0 });
  });

  it("cancels one that was never attempted (still scheduled) the same way", async () => {
    db.invoices = [guestFee("fee", "2026-12-18", { status: "SCHEDULED", lastFailureReason: null })];
    await cancelUnpaidPastDeadline(sixAm("2027-01-17"));
    expect(status("fee")).toBe("CANCELLED");
  });

  it("cancels a first payment that never went through, without ending anything", async () => {
    db.subs = [sub({ status: "PENDING", nextInvoiceDate: null })];
    db.invoices = [renewal("signup", "2026-12-27", { description: "The Noonan — signup", attemptCount: 4 })];
    await cancelUnpaidPastDeadline(sixAm("2027-01-25"));
    expect(status("signup")).toBe("PAST_DUE");

    await cancelUnpaidPastDeadline(sixAm("2027-01-26"));
    expect(status("signup")).toBe("CANCELLED");
    expect(cancelled).toEqual([]);
    expect(membership()).toMatchObject({ status: "PENDING", missedRenewals: 0 });
  });

  it("leaves paid, cancelled and not-yet-due invoices alone", async () => {
    db.invoices = [
      renewal("paid", "2026-10-01", { status: "PAID" }),
      renewal("void", "2026-10-01", { status: "CANCELLED" }),
      renewal("soon", "2027-02-01", { status: "SCHEDULED" }),
    ];
    const r = await cancelUnpaidPastDeadline(sixAm("2027-01-20"));
    expect(r.voided).toEqual([]);
    expect(db.invoices.map((i) => i.status)).toEqual(["PAID", "CANCELLED", "SCHEDULED"]);
  });
});

describe("the check just before a renewal is billed", () => {
  it("finds nothing to do when the last renewal was paid", async () => {
    db.invoices = [renewal("jan", "2027-01-15", { status: "PAID" })];
    expect(await handleUnpaidAtRenewal({ id: "sub1" }, day("2027-02-15"))).toBeNull();
  });

  it("cancels an unpaid renewal the hourly job missed, and lets this one be billed", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    expect(await handleUnpaidAtRenewal({ id: "sub1" }, day("2027-02-15"))).toEqual({ invoiceId: "jan", outcome: "voided" });
    expect(status("jan")).toBe("CANCELLED");
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 1 });
  });

  it("ends the membership instead of billing a third renewal after two were missed", async () => {
    membership().missedRenewals = 1;
    db.invoices = [renewal("feb", "2027-02-15")];
    expect(await handleUnpaidAtRenewal({ id: "sub1" }, day("2027-03-15"))).toEqual({ invoiceId: "feb", outcome: "cancelled" });
    expect(membership().status).toBe("CANCELLED");
  });

  it("does not count an unpaid fee on the membership as a missed renewal", async () => {
    db.invoices = [renewal("fee", "2027-01-20", { scheduledFor: null, description: "Freeze fee — The Tin Cup", totalCents: 1000 })];
    expect(await handleUnpaidAtRenewal({ id: "sub1" }, day("2027-02-15"))).toBeNull();
    expect(status("fee")).toBe("PAST_DUE");
  });

  it("waits when the unpaid renewal is being paid at that moment", async () => {
    db.invoices = [renewal("jan", "2027-01-15")];
    db.pendingCharges = ["jan"];
    await expect(handleUnpaidAtRenewal({ id: "sub1" }, day("2027-02-15"))).rejects.toThrow();
    expect(membership()).toMatchObject({ status: "ACTIVE", missedRenewals: 0 });
  });
});
