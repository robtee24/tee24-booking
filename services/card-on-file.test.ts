// Two things that happen around a card being added:
//
// 1. A new member whose first payment went through on the second try at signup (or from the
//    emailed pay link) paid with a card that was charged once and thrown away, so their first
//    renewal had nothing to charge. That payment now keeps the card.
// 2. Adding a card clears the member's expired cards off their account.
import { beforeEach, describe, expect, it, vi } from "vitest";

type CardRow = { id: string; memberId: string; squareCardId: string | null; squareMerchantId: string | null; squareCustomerId?: string | null; status: string; expMonth: number | null; expYear: number | null; isDefault: boolean; brand: string | null; last4: string | null; createdAt: Date };
type InvoiceRow = { id: string; number: number; description: string; locationId: string; organizationId: string; memberId: string; cadence: string; productType: string };

const db = { cards: [] as CardRow[], invoices: [] as InvoiceRow[], memberLocation: "loc1" };
const square = { saved: [] as Array<{ sourceId: string; customerId: string }>, disabled: [] as string[], fail: null as string | null, next: { brand: "VISA", last4: "4242", expMonth: 8, expYear: 2099 } };
const audited: Array<{ action: string; entityId: string; metadata?: Record<string, unknown> }> = [];
const alerts: Array<{ kind: string; title: string; link?: string }> = [];
let cardSeq = 0;

/** The small part of Prisma's `where` the card rules use: equality, not, in, gt, gte, lt, OR. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
    const value = row[key];
    if (cond === null || typeof cond !== "object") return value === cond;
    const c = cond as { not?: unknown; in?: unknown[]; gt?: number; gte?: number; lt?: number };
    if ("not" in c) return value !== c.not;
    if (c.in) return c.in.includes(value);
    if (value == null) return false;
    if (c.gt !== undefined) return (value as number) > c.gt;
    if (c.gte !== undefined) return (value as number) >= c.gte;
    if (c.lt !== undefined) return (value as number) < c.lt;
    throw new Error(`where not handled: ${key}`);
  });
}
const found = (where: Record<string, unknown>) => db.cards.filter((c) => matches(c, where));
const best = (rows: CardRow[]) => [...rows].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.createdAt.getTime() - a.createdAt.getTime());

const paymentMethod = {
  findUnique: async ({ where }: { where: { id: string } }) => db.cards.find((c) => c.id === where.id) ?? null,
  findUniqueOrThrow: async ({ where }: { where: { id: string } }) => db.cards.find((c) => c.id === where.id)!,
  findFirst: async ({ where }: { where: Record<string, unknown> }) => best(found(where))[0] ?? null,
  findMany: async ({ where }: { where: Record<string, unknown> }) => found(where).map((c) => ({ ...c, member: { locationId: db.memberLocation } })),
  count: async ({ where }: { where: Record<string, unknown> }) => found(where).length,
  upsert: async ({ where, create }: { where: { squareCardId: string }; create: Partial<CardRow> }) => {
    const existing = db.cards.find((c) => c.squareCardId === where.squareCardId);
    if (existing) return existing;
    const row = { id: `pm${++cardSeq}`, createdAt: new Date(Date.UTC(2026, 11, 1) + cardSeq * 1000), ...create } as CardRow;
    db.cards.push(row);
    return row;
  },
  update: async ({ where, data }: { where: { id: string }; data: Partial<CardRow> }) => Object.assign(db.cards.find((c) => c.id === where.id)!, data),
  updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<CardRow> }) => {
    for (const c of found(where)) Object.assign(c, data);
  },
  deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
    const gone = new Set(found(where).map((c) => c.id));
    db.cards = db.cards.filter((c) => !gone.has(c.id));
  },
};
const prisma = {
  paymentMethod,
  member: {
    findUnique: async () => ({ id: "m1", firstName: "Jay", lastName: "Kelly", email: "jay@example.com", phone: null, organizationId: "org1", locationId: db.memberLocation, squareCustomerId: "cust1" }),
  },
  invoice: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const i = db.invoices.find((x) => x.id === where.id);
      if (!i) return null;
      return {
        id: i.id, number: i.number, description: i.description, locationId: i.locationId, organizationId: i.organizationId,
        subscription: { billingCadence: i.cadence, plan: { productType: i.productType } },
        member: { id: i.memberId, firstName: "Jay", lastName: "Kelly", locationId: db.memberLocation },
      };
    },
  },
  location: { findUnique: async () => ({ slug: "louisville" }) },
  $transaction: async (arg: unknown) => (typeof arg === "function" ? (arg as (tx: unknown) => Promise<unknown>)(prisma) : Promise.all(arg as Promise<unknown>[])),
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/square", async (original) => ({
  ...(await original<typeof import("@/lib/square")>()),
  requireSquare: async () => ({ merchantId: "M1" }),
  getSquareCredsForAccount: async () => ({ ok: true, creds: {}, viaOtherAccount: false }),
  squareCreateCardOnFile: async (_creds: unknown, input: { sourceId: string; customerId: string }) => {
    if (square.fail) throw new Error(square.fail);
    square.saved.push({ sourceId: input.sourceId, customerId: input.customerId });
    return { id: `ccof:new${square.saved.length}`, merchantId: "M1", ...square.next };
  },
  squareDisableCard: async (_creds: unknown, cardId: string) => {
    square.disabled.push(cardId);
  },
}));
vi.mock("@/lib/audit", () => ({
  audit: async (a: { action: string; entityId: string; metadata?: Record<string, unknown> }) => {
    audited.push({ action: a.action, entityId: a.entityId, metadata: a.metadata });
  },
}));
vi.mock("@/lib/admin-notify", () => ({
  adminNotify: async (n: { kind: string; title: string; link?: string }) => {
    alerts.push({ kind: n.kind, title: n.title, link: n.link });
  },
}));
vi.mock("@/lib/migration-freeze", () => ({ isMigrationFrozen: () => false }));

import { keepCardFromSignupPayment, keepsCardWhenPaid, vaultCard } from "./billing.service";

const card = (id: string, over: Partial<CardRow> = {}): CardRow => ({
  id, memberId: "m1", squareCardId: `ccof:${id}`, squareMerchantId: "M1", status: "ACTIVE", expMonth: 6, expYear: 2099, isDefault: false, brand: "VISA", last4: "1111",
  createdAt: new Date(Date.UTC(2026, 0, 1) + cardSeq++ * 86_400_000), ...over,
});
const invoice = (over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id: "inv1", number: 1234, description: "McAvoy — signup", locationId: "loc1", organizationId: "org1", memberId: "m1", cadence: "MONTHLY", productType: "RECURRING", ...over,
});
const ids = () => db.cards.map((c) => c.id);
const removals = () => audited.filter((a) => a.action === "billing.payment-method-remove").map((a) => a.entityId);
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  db.cards = [];
  db.invoices = [invoice()];
  db.memberLocation = "loc1";
  square.saved.length = 0;
  square.disabled.length = 0;
  square.fail = null;
  square.next = { brand: "VISA", last4: "4242", expMonth: 8, expYear: 2099 };
  audited.length = 0;
  alerts.length = 0;
  cardSeq = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("which payments keep the card", () => {
  const sub = (billingCadence: string, productType: string) => ({ billingCadence, plan: { productType } });

  it("the first invoice of a membership that renews, bought on the signup form", () => {
    expect(keepsCardWhenPaid({ description: "McAvoy — signup", subscription: sub("MONTHLY", "RECURRING") })).toBe(true);
    expect(keepsCardWhenPaid({ description: "Tin Cup — signup", subscription: sub("YEARLY", "RECURRING") })).toBe(true);
  });

  it("not a day pass, a membership paid once, a renewal, or an invoice with no membership", () => {
    expect(keepsCardWhenPaid({ description: "Day Pass — signup", subscription: sub("ONE_OFF", "DAY_PASS") })).toBe(false);
    expect(keepsCardWhenPaid({ description: "3 months — signup", subscription: sub("ONE_OFF", "RECURRING") })).toBe(false);
    expect(keepsCardWhenPaid({ description: "McAvoy", subscription: sub("MONTHLY", "RECURRING") })).toBe(false);
    expect(keepsCardWhenPaid({ description: "Gift — signup", subscription: null })).toBe(false);
  });
});

describe("a new member pays their first invoice with a card entered by hand", () => {
  it("keeps the card from the payment and makes it the card their renewals charge", async () => {
    const r = await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } });
    expect(r).toBe("saved");
    // Saved from the payment Square already took: nothing is charged again.
    expect(square.saved).toEqual([{ sourceId: "pay_1", customerId: "cust1" }]);
    expect(db.cards).toHaveLength(1);
    expect(db.cards[0]).toMatchObject({ memberId: "m1", squareCardId: "ccof:new1", last4: "4242", isDefault: true, status: "ACTIVE" });
    expect(audited.find((a) => a.action === "billing.payment-method-add")?.metadata).toEqual({ source: "signup" });
    expect(alerts).toEqual([]);
  });

  it("takes over from a card already on file that was declined", async () => {
    db.cards = [card("declined", { isDefault: true, last4: "0002" })];
    await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } });
    expect(db.cards.filter((c) => c.isDefault).map((c) => c.last4)).toEqual(["4242"]);
    expect(ids()).toHaveLength(2);
  });

  it("does not save the same card twice when it is already on file", async () => {
    db.cards = [card("other", { isDefault: true, last4: "0002" }), card("same", { last4: "4242" })];
    const r = await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } });
    expect(r).toBe("already-on-file");
    expect(square.saved).toEqual([]);
    expect(ids()).toEqual(["other", "same"]);
    expect(db.cards.find((c) => c.isDefault)?.id).toBe("same");
  });

  it("saves it again when the copy on file cannot be charged", async () => {
    db.cards = [card("record", { last4: "4242", squareCardId: null })];
    expect(await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } })).toBe("saved");
    expect(square.saved).toHaveLength(1);
  });

  it("leaves a day pass payment as a one-time payment", async () => {
    db.invoices = [invoice({ description: "Day Pass — signup", cadence: "ONE_OFF", productType: "DAY_PASS" })];
    expect(await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } })).toBe("not-needed");
    expect(square.saved).toEqual([]);
    expect(db.cards).toEqual([]);
  });

  it("leaves a renewal paid from its pay link alone", async () => {
    db.invoices = [invoice({ description: "McAvoy" })];
    expect(await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1" })).toBe("not-needed");
    expect(square.saved).toEqual([]);
  });

  it("tells the team when Square will not save the card, and does not throw: the payment stands", async () => {
    square.fail = "Card could not be stored";
    const r = await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } });
    expect(r).toBe("failed");
    expect(db.cards).toEqual([]);
    expect(alerts).toEqual([{ kind: "billing.card-not-saved", title: "Jay Kelly joined and paid, but their card was not saved", link: expect.stringContaining("m1") }]);
  });

  it("tells the team when there is no Square payment to save the card from", async () => {
    expect(await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: null })).toBe("failed");
    expect(square.saved).toEqual([]);
    expect(alerts).toHaveLength(1);
  });

  it("does not save into another club's Square account", async () => {
    db.memberLocation = "loc2";
    expect(await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1" })).toBe("failed");
    expect(square.saved).toEqual([]);
    expect(alerts).toHaveLength(1);
  });

  it("does nothing for an invoice that is not there", async () => {
    expect(await keepCardFromSignupPayment({ invoiceId: "nope", squarePaymentId: "pay_1" })).toBe("not-needed");
  });
});

describe("adding a card clears the expired ones", () => {
  const add = (over: Partial<Parameters<typeof vaultCard>[0]> = {}) => vaultCard({ memberId: "m1", sourceId: "cnon:new", actorId: "staff1", collectOpenInvoices: false, ...over });

  it("removes a card whose expiry month has passed, here and at Square", async () => {
    db.cards = [card("old", { isDefault: true, expMonth: 3, expYear: 2024 })];
    const pm = await add();
    expect(ids()).toEqual([pm.id]);
    expect(pm.isDefault).toBe(true);
    expect(square.disabled).toEqual(["ccof:old"]);
    await settle();
    expect(removals()).toEqual(["old"]);
    expect(audited.find((a) => a.entityId === "old")?.metadata).toEqual({ memberId: "m1", reason: "expired, cleared when a new card was added", replacedBy: pm.id });
  });

  it("removes a card Square marked expired, and every one of several", async () => {
    db.cards = [card("a", { status: "EXPIRED" }), card("b", { expMonth: 1, expYear: 2020 }), card("c", { expMonth: 12, expYear: 2025 })];
    const pm = await add();
    expect(ids()).toEqual([pm.id]);
    expect(square.disabled.sort()).toEqual(["ccof:a", "ccof:b", "ccof:c"]);
  });

  it("keeps cards that have not expired, including one whose last payment failed", async () => {
    db.cards = [card("good", { isDefault: true }), card("failing", { status: "FAILING" }), card("thisMonth", { expMonth: new Date().getUTCMonth() + 1, expYear: new Date().getUTCFullYear() }), card("expired", { expMonth: 1, expYear: 2020 })];
    const pm = await add();
    expect(ids()).toEqual(["good", "failing", "thisMonth", pm.id]);
    expect(db.cards.find((c) => c.isDefault)?.id).toBe("good");
    expect(square.disabled).toEqual(["ccof:expired"]);
  });

  it("clears an expired card that was never linked to Square without calling Square", async () => {
    db.cards = [card("record", { squareCardId: null, expMonth: 1, expYear: 2020 }), card("recordGood", { squareCardId: null })];
    const pm = await add();
    expect(ids()).toEqual(["recordGood", pm.id]);
    expect(square.disabled).toEqual([]);
  });

  it("when the expired card was the default and the new one was not made default, a card that can be charged takes over", async () => {
    db.cards = [card("expiredDefault", { isDefault: true, expMonth: 1, expYear: 2020 }), card("good")];
    const pm = await add({ setDefault: false });
    expect(ids()).toEqual(["good", pm.id]);
    expect(db.cards.filter((c) => c.isDefault)).toHaveLength(1);
  });

  it("leaves another member's expired card alone", async () => {
    db.cards = [card("theirs", { memberId: "m2", expMonth: 1, expYear: 2020 })];
    const pm = await add();
    expect(ids()).toEqual(["theirs", pm.id]);
  });

  it("still saves the new card when the clearing fails", async () => {
    db.cards = [card("old", { expMonth: 1, expYear: 2020 })];
    const spy = vi.spyOn(paymentMethod, "deleteMany").mockRejectedValueOnce(new Error("database is busy"));
    const pm = await add();
    spy.mockRestore();
    expect(pm.squareCardId).toBe("ccof:new1");
    expect(ids()).toEqual(["old", pm.id]);
  });

  it("the card kept from a new member's first payment clears their expired card too", async () => {
    db.cards = [card("old", { isDefault: true, expMonth: 1, expYear: 2020 })];
    await keepCardFromSignupPayment({ invoiceId: "inv1", squarePaymentId: "pay_1", card: { brand: "VISA", last4: "4242" } });
    expect(db.cards.map((c) => c.last4)).toEqual(["4242"]);
    expect(db.cards[0].isDefault).toBe(true);
  });
});
