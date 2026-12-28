// A failed payment: three retries inside the month, door access off straight away,
// and one message to the member per invoice. The retries that follow are silent.
import { beforeEach, describe, expect, it, vi } from "vitest";

type InvoiceRow = {
  id: string; number: number; memberId: string; locationId: string; organizationId: string; subscriptionId: string | null;
  status: string; dueDate: Date; scheduledFor: Date | null; description: string; totalCents: number; refundedCents: number;
  attemptCount: number; lastFailureReason: string | null; nextRetryAt: Date | null; failureNoticeAt: Date | null; payToken: string | null; adminNotes: string | null;
};

type CardRow = { memberId: string; status: string; squareCardId: string | null; expMonth: number | null; expYear: number | null; brand: string | null; last4: string | null; isDefault: boolean };
const db = { invoices: [] as InvoiceRow[], cards: [] as CardRow[], location: { id: "loc1", organizationId: "org1", slug: "louisville", timezone: "America/New_York", dunningRetryDays: null as unknown, lateFeeCents: 0 } };
const events: { kind: string; channels: { email?: boolean; sms?: boolean } | undefined; vars: Record<string, unknown> }[] = [];
const doorSyncs: { memberId: string; announce: boolean | undefined }[] = [];

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond === null || typeof cond !== "object" || cond instanceof Date) return value === cond;
    const c = cond as { in?: unknown[]; lt?: Date | number; lte?: Date | number; gt?: Date | number };
    if (c.in) return c.in.includes(value);
    if (value == null) return false;
    if (c.lt !== undefined) return (value as Date | number) < c.lt;
    if (c.lte !== undefined) return (value as Date | number) <= c.lte;
    if (c.gt !== undefined) return (value as Date | number) > c.gt;
    throw new Error(`where not handled: ${key}`);
  });
}

const joined = (inv: InvoiceRow) => ({
  ...inv,
  lineItems: [],
  member: { id: inv.memberId, firstName: "Pat", lastName: "Member", email: "pat@example.com", organizationId: "org1", locationId: "loc1" },
  location: db.location,
  subscription: null,
});

const prisma = {
  invoice: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const inv = db.invoices.find((i) => i.id === where.id);
      return inv ? joined(inv) : null;
    },
    findMany: async ({ where }: { where: Record<string, unknown> }) => db.invoices.filter((i) => matches(i, where)).map(joined),
    update: async ({ where, data }: { where: { id: string }; data: Partial<InvoiceRow> }) => {
      const inv = db.invoices.find((i) => i.id === where.id)!;
      for (const [k, v] of Object.entries(data)) if (v !== undefined) (inv as Record<string, unknown>)[k] = v;
      return joined(inv);
    },
    // Like the database: only rows that still match are changed, and it says how many.
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<InvoiceRow> }) => {
      const rows = db.invoices.filter((i) => matches(i, where));
      rows.forEach((i) => Object.assign(i, data));
      return { count: rows.length };
    },
  },
  charge: { count: async () => 0 },
  // No card in these tests can be charged; what is on file only decides how the reason is worded.
  paymentMethod: {
    findFirst: async () => null,
    findMany: async ({ where }: { where: { memberId: string } }) => db.cards.filter((c) => c.memberId === where.memberId),
  },
  location: {
    findUnique: async () => db.location,
    update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(db.location, data),
  },
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string, payload: { channels?: { email?: boolean; sms?: boolean }; vars?: Record<string, unknown> }) => {
    events.push({ kind, channels: payload.channels, vars: payload.vars ?? {} });
  },
}));
vi.mock("@/lib/access-sync", () => ({
  syncAccessForPayer: async (memberId: string, opts?: { announce?: boolean }) => {
    doorSyncs.push({ memberId, announce: opts?.announce });
  },
  computeDesiredAccessState: async () => ({ enabled: false, reason: "payment_failed", desiredGroupIds: [] }),
  applyAccessState: async () => ({ enabled: false, reason: "" }),
}));

import { DEFAULT_DUNNING_RETRY_DAYS, onInvoiceChargeFailed, parseDunningRetryDays, updateBillingSettings } from "./billing.service";
import { finalizeOverdueInvoice, maxAttemptsFor, nextRetryAtFor, retryFailedPayments } from "./dunning.service";
import { MAX_RETRY_SPAN_DAYS } from "@/lib/retry-rules";

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
let n = 0;
const invoice = (id: string, over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id, number: 11500 + n++, memberId: "m1", locationId: "loc1", organizationId: "org1", subscriptionId: "sub1", status: "SCHEDULED",
  dueDate: day("2027-01-15"), scheduledFor: day("2027-01-15"), description: "The Tin Cup — Jan 15 – Feb 14", totalCents: 10000, refundedCents: 0,
  attemptCount: 0, lastFailureReason: null, nextRetryAt: null, failureNoticeAt: null, payToken: `tok_${id}`, adminNotes: null, ...over,
});
const row = (id: string) => db.invoices.find((i) => i.id === id)!;
const decline = (id: string) => onInvoiceChargeFailed(id, { reason: "GENERIC_DECLINE" });
/** A message the member actually receives on that channel. */
const sent = (channel: "email" | "sms", kind = "payment.failed") => events.filter((e) => e.kind === kind && e.channels?.[channel] !== false);

beforeEach(() => {
  db.invoices = [];
  db.cards = [];
  db.location.dunningRetryDays = null;
  db.location.lateFeeCents = 0;
  events.length = 0;
  doorSyncs.length = 0;
});

describe("the retry schedule", () => {
  it("is the first charge and three retries, on days 3, 10 and 20", () => {
    expect(DEFAULT_DUNNING_RETRY_DAYS).toEqual([3, 7, 10]);
    expect(parseDunningRetryDays(null)).toEqual([3, 7, 10]);
    const loc = { dunningRetryDays: null };
    expect(maxAttemptsFor(loc)).toBe(4);

    const declined = new Date("2027-01-15T11:00:05Z");
    const first = nextRetryAtFor(loc, 1, declined)!;
    const second = nextRetryAtFor(loc, 2, first)!;
    const third = nextRetryAtFor(loc, 3, second)!;
    expect([first, second, third].map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-01-18", "2027-01-25", "2027-02-04"]);
    // After the third retry there are no more.
    expect(nextRetryAtFor(loc, 4, third)).toBeNull();
  });

  it("all falls inside the month, before the payment would be cancelled", () => {
    expect(DEFAULT_DUNNING_RETRY_DAYS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MAX_RETRY_SPAN_DAYS);
  });

  it("cannot be set to run past the month in billing settings", async () => {
    await expect(updateBillingSettings("loc1", { dunningRetryDays: [7, 10, 14] })).rejects.toThrow(/within 27 days/);
    expect(db.location.dunningRetryDays).toBeNull();
    await updateBillingSettings("loc1", { dunningRetryDays: [2, 5, 10] });
    expect(db.location.dunningRetryDays).toEqual([2, 5, 10]);
  });
});

describe("when a payment is declined", () => {
  it("the first time: door access comes off, the retry is booked and the member is told by text and email", async () => {
    db.invoices = [invoice("jan")];
    await decline("jan");

    expect(row("jan")).toMatchObject({ status: "PAST_DUE", attemptCount: 1, lastFailureReason: "GENERIC_DECLINE" });
    expect(row("jan").nextRetryAt).not.toBeNull();
    expect(row("jan").failureNoticeAt).not.toBeNull();
    // The door is synced for the payer without a separate "door access is off" message: this one says it.
    expect(doorSyncs).toEqual([{ memberId: "m1", announce: false }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "payment.failed", channels: undefined });
    expect(events[0].vars).toMatchObject({ amount: "$100.00", attempt: 1, reason: "GENERIC_DECLINE" });
  });

  it("the retries that fail send nothing more", async () => {
    db.invoices = [invoice("jan")];
    await decline("jan");
    await decline("jan");
    await decline("jan");
    await decline("jan");

    expect(row("jan").attemptCount).toBe(4);
    expect(row("jan").nextRetryAt).toBeNull();
    // Every failure is still recorded (staff see each one) and the door is kept in line each time.
    expect(events.map((e) => e.kind)).toEqual(["payment.failed", "payment.failed", "payment.failed", "payment.failed"]);
    expect(doorSyncs).toHaveLength(4);
    expect(sent("sms")).toHaveLength(1);
    expect(sent("email")).toHaveLength(1);
  });

  it("the next renewal is a new payment: its first failure is told once too", async () => {
    db.invoices = [invoice("jan"), invoice("feb", { dueDate: day("2027-02-15"), scheduledFor: day("2027-02-15") })];
    await decline("jan");
    await decline("jan");
    await decline("feb");
    await decline("feb");
    expect(sent("sms")).toHaveLength(2);
    expect(sent("sms").map((e) => e.vars.invoiceNumber)).toEqual([row("jan").number, row("feb").number]);
  });

  it("two failures at the same moment (a retry and a staff charge) still send one message", async () => {
    db.invoices = [invoice("jan")];
    await Promise.all([decline("jan"), decline("jan")]);
    expect(sent("sms")).toHaveLength(1);
    expect(sent("email")).toHaveLength(1);
  });

  it("a first payment declined on the signup form gets the email but not the text about door access", async () => {
    db.invoices = [invoice("signup", { description: "The Noonan — signup" })];
    await decline("signup");
    await decline("signup");
    expect(sent("email")).toHaveLength(1);
    expect(sent("sms")).toHaveLength(0);
  });
});

describe("a payment that falls due with no card to charge", () => {
  // Due on the 15th, looked at on the 17th.
  const fourAm = new Date("2027-01-17T09:00:00Z");
  const sixAm = new Date("2027-01-17T11:00:00Z");

  it("is treated like a declined card: door off and one message, from the billing hour on", async () => {
    db.invoices = [invoice("jan")];
    await retryFailedPayments(fourAm);
    expect(row("jan").status).toBe("SCHEDULED");
    expect(events).toEqual([]);

    await retryFailedPayments(sixAm);
    expect(row("jan")).toMatchObject({ status: "PAST_DUE", lastFailureReason: "No card on file" });
    expect(doorSyncs).toEqual([{ memberId: "m1", announce: false }]);
    expect(sent("sms")).toHaveLength(1);
    expect(sent("email")).toHaveLength(1);
    expect(events[0].vars).toMatchObject({ amount: "$100.00", reason: "No card on file" });

    // The hourly job coming round again says nothing new.
    await retryFailedPayments(new Date("2027-01-17T12:00:00Z"));
    await retryFailedPayments(new Date("2027-01-18T11:00:00Z"));
    expect(sent("sms")).toHaveLength(1);
  });

  it("says the card expired when the member has one on file that ran out", async () => {
    // The only card, carried over from the old system, expired the month before the renewal.
    db.cards = [{ memberId: "m1", status: "EXPIRED", squareCardId: null, expMonth: 11, expYear: 2026, brand: "VISA", last4: "7368", isDefault: true }];
    db.invoices = [invoice("jan")];
    await retryFailedPayments(sixAm);
    expect(row("jan")).toMatchObject({ status: "PAST_DUE", lastFailureReason: "Card expired (VISA •••• 7368, 11/2026)" });
    expect(events[0].vars).toMatchObject({ reason: "Card expired (VISA •••• 7368, 11/2026)" });
  });

  it("says the card must be entered again when it is listed but Square does not hold it", async () => {
    db.cards = [{ memberId: "m1", status: "ACTIVE", squareCardId: null, expMonth: 7, expYear: 2028, brand: "VISA", last4: "5217", isDefault: true }];
    db.invoices = [invoice("jan")];
    await retryFailedPayments(sixAm);
    expect(row("jan").lastFailureReason).toBe("Card must be re-entered (VISA •••• 5217)");
  });
});

describe("after the last retry fails", () => {
  it("the overdue notice goes by email only: the member was already texted once", async () => {
    db.invoices = [invoice("jan", { status: "PAST_DUE", attemptCount: 4, failureNoticeAt: day("2027-01-15") })];
    await finalizeOverdueInvoice("jan");
    expect(sent("email", "payment.overdue")).toHaveLength(1);
    expect(sent("sms", "payment.overdue")).toHaveLength(0);
    expect(events[0].vars).toMatchObject({ amount: "$100.00" });
  });
});
