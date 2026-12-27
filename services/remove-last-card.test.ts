// A member always keeps a card that can be charged. Before, the member portal and the
// staff Payments tab both removed a member's only card without a word, and a member
// who removed all three of his cards had an invoice go past due ten minutes later.
//
// The one exception: staff can remove the last card of someone who has no membership and
// owes nothing (a former member asking for their card to be deleted). A member never can.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { LAST_CARD_MESSAGE } from "@/lib/card-health";

type CardRow = { id: string; memberId: string; squareCardId: string | null; squareMerchantId: string | null; status: string; expMonth: number | null; expYear: number | null; isDefault: boolean; brand: string; last4: string; createdAt: Date };

type SubRow = { memberId: string; billedToMemberId: string | null; status: string };
type InvoiceRow = { memberId: string; status: string; totalCents: number };

const db = { cards: [] as CardRow[], subs: [] as SubRow[], invoices: [] as InvoiceRow[] };
const squareDisabled: string[] = [];
const audited: string[] = [];
const locks: string[] = [];
let session: { sub: string; role: string } | null = null;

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

const paymentMethod = {
  findUnique: async ({ where }: { where: { id: string } }) => {
    const c = db.cards.find((x) => x.id === where.id);
    return c ? { ...c, member: { locationId: "loc1" } } : null;
  },
  findFirst: async ({ where }: { where: Record<string, unknown> }) =>
    db.cards
      .filter((c) => matches(c, where))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null,
  findMany: async ({ where }: { where: Record<string, unknown> }) => db.cards.filter((c) => matches(c, where)),
  delete: async ({ where }: { where: { id: string } }) => {
    db.cards = db.cards.filter((c) => c.id !== where.id);
  },
  update: async ({ where, data }: { where: { id: string }; data: Partial<CardRow> }) => Object.assign(db.cards.find((c) => c.id === where.id)!, data),
};
const prisma = {
  paymentMethod,
  membershipSubscription: { count: async ({ where }: { where: Record<string, unknown> }) => db.subs.filter((s) => matches(s, where)).length },
  invoice: { count: async ({ where }: { where: Record<string, unknown> }) => db.invoices.filter((i) => matches(i, where)).length },
  $executeRaw: async (_sql: TemplateStringsArray, key: string) => {
    locks.push(key);
    return 1;
  },
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/square", async (original) => ({
  ...(await original<typeof import("@/lib/square")>()),
  getSquareCredsForAccount: async () => ({ ok: true, creds: {}, viaOtherAccount: false }),
  squareDisableCard: async (_creds: unknown, cardId: string) => {
    squareDisabled.push(cardId);
  },
}));
vi.mock("@/lib/audit", () => ({
  audit: async (a: { action: string; entityId: string }) => {
    audited.push(`${a.action} ${a.entityId}`);
  },
}));
vi.mock("@/lib/member-session", () => ({ getMemberSession: async () => session }));
vi.mock("@/app/api/admin/billing/_shared", async (original) => ({
  ...(await original<typeof import("@/app/api/admin/billing/_shared")>()),
  guardBilling: async () => ({ ok: true, actorId: "staff1" }),
}));

import { removePaymentMethod } from "./billing.service";
import { DELETE as portalDelete } from "@/app/api/portal/billing/card/route";
import { DELETE as adminDelete } from "@/app/api/admin/payment-methods/route";

let n = 0;
const card = (id: string, over: Partial<CardRow> = {}): CardRow => ({
  id, memberId: "m1", squareCardId: `ccof:${id}`, squareMerchantId: "M1", status: "ACTIVE", expMonth: 6, expYear: 2099, isDefault: false, brand: "VISA", last4: "1111",
  createdAt: new Date(Date.UTC(2026, 0, 1) + n++ * 86_400_000), ...over,
});
const ids = () => db.cards.map((c) => c.id);
const membership = (over: Partial<SubRow> = {}): SubRow => ({ memberId: "m1", billedToMemberId: null, status: "ACTIVE", ...over });

beforeEach(() => {
  db.cards = [];
  // m1 is a member in good standing unless a test says otherwise.
  db.subs = [membership()];
  db.invoices = [];
  squareDisabled.length = 0;
  audited.length = 0;
  locks.length = 0;
  session = { sub: "m1", role: "MEMBER" };
});

describe("removing a card", () => {
  it("refuses the member's only card and leaves it alone at Square", async () => {
    db.cards = [card("a", { isDefault: true })];
    await expect(removePaymentMethod("a")).rejects.toThrow(LAST_CARD_MESSAGE);
    expect(ids()).toEqual(["a"]);
    expect(db.cards[0].isDefault).toBe(true);
    expect(squareDisabled).toEqual([]);
    expect(audited).toEqual([]);
  });

  it("removes a card when another chargeable one stays, and that one becomes the default", async () => {
    db.cards = [card("old", { isDefault: true }), card("new")];
    await removePaymentMethod("old", "staff1");
    expect(ids()).toEqual(["new"]);
    expect(db.cards[0].isDefault).toBe(true);
    expect(squareDisabled).toEqual(["ccof:old"]);
    expect(audited).toEqual(["billing.payment-method-remove old"]);
  });

  it("lets cards go one after another until one is left", async () => {
    db.cards = [card("a", { isDefault: true }), card("b"), card("c")];
    await removePaymentMethod("a");
    await removePaymentMethod("c");
    await expect(removePaymentMethod("b")).rejects.toThrow(LAST_CARD_MESSAGE);
    expect(ids()).toEqual(["b"]);
    expect(db.cards[0].isDefault).toBe(true);
    expect(squareDisabled).toEqual(["ccof:a", "ccof:c"]);
  });

  it("does not count a card that cannot be charged as the one that stays", async () => {
    for (const dead of [card("dead", { status: "EXPIRED" }), card("dead", { expMonth: 11, expYear: 2020 }), card("dead", { squareCardId: null })]) {
      db.cards = [card("good", { isDefault: true }), dead];
      await expect(removePaymentMethod("good")).rejects.toThrow(LAST_CARD_MESSAGE);
      expect(ids()).toEqual(["good", "dead"]);
    }
  });

  it("removes a card that cannot be charged while a good one stays", async () => {
    db.cards = [card("good", { isDefault: true }), card("dead", { status: "EXPIRED" })];
    await removePaymentMethod("dead");
    expect(ids()).toEqual(["good"]);
  });

  it("keeps a lone card that cannot be charged until a good one is added", async () => {
    db.cards = [card("record", { squareCardId: null, isDefault: true })];
    await expect(removePaymentMethod("record")).rejects.toThrow(LAST_CARD_MESSAGE);
    db.cards.push(card("good"));
    await removePaymentMethod("record");
    expect(ids()).toEqual(["good"]);
    expect(db.cards[0].isDefault).toBe(true);
  });

  it("makes a chargeable card the default, not a newer one that cannot be charged", async () => {
    db.cards = [card("old", { isDefault: true }), card("good"), card("record", { squareCardId: null })];
    await removePaymentMethod("old");
    expect(db.cards.find((c) => c.isDefault)?.id).toBe("good");
  });

  it("does not look at another member's cards", async () => {
    db.cards = [card("mine", { isDefault: true }), card("theirs", { memberId: "m2" })];
    await expect(removePaymentMethod("mine")).rejects.toThrow(LAST_CARD_MESSAGE);
  });

  it("takes one removal at a time for a member", async () => {
    db.cards = [card("a"), card("b")];
    await removePaymentMethod("a");
    expect(locks).toEqual(["payment-methods:m1"]);
  });
});

describe("the two places a card can be removed", () => {
  const req = (path: string, id: string) => new NextRequest(`https://booking.test${path}?id=${id}`, { method: "DELETE" });

  it("member portal: the only card stays and the member is told why", async () => {
    db.cards = [card("a", { isDefault: true })];
    const res = await portalDelete(req("/api/portal/billing/card", "a"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(LAST_CARD_MESSAGE);
    expect(ids()).toEqual(["a"]);
  });

  it("member portal: a second card can still be removed", async () => {
    db.cards = [card("a", { isDefault: true }), card("b")];
    const res = await portalDelete(req("/api/portal/billing/card", "b"));
    expect(res.status).toBe(200);
    expect(ids()).toEqual(["a"]);
  });

  it("staff: a member's only card stays too", async () => {
    db.cards = [card("a", { isDefault: true })];
    const res = await adminDelete(req("/api/admin/payment-methods", "a"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(LAST_CARD_MESSAGE);
    expect(ids()).toEqual(["a"]);
    expect(squareDisabled).toEqual([]);
  });

  it("staff: a second card can still be removed", async () => {
    db.cards = [card("a", { isDefault: true }), card("b")];
    const res = await adminDelete(req("/api/admin/payment-methods", "b"));
    expect(res.status).toBe(200);
    expect(ids()).toEqual(["a"]);
    expect(audited).toEqual(["billing.payment-method-remove b"]);
  });
});

describe("staff removing the last card of someone who no longer needs one", () => {
  const req = (path: string, id: string) => new NextRequest(`https://booking.test${path}?id=${id}`, { method: "DELETE" });
  const former = () => {
    // Cancelled membership, a finished day pass, every invoice paid or cancelled.
    db.subs = [membership({ status: "CANCELLED" }), membership({ status: "CANCELLED" })];
    db.invoices = [{ memberId: "m1", status: "PAID", totalCents: 9900 }, { memberId: "m1", status: "CANCELLED", totalCents: 9900 }];
    db.cards = [card("a", { isDefault: true })];
  };

  it("removes it when they have no membership and owe nothing", async () => {
    former();
    const res = await adminDelete(req("/api/admin/payment-methods", "a"));
    expect(res.status).toBe(200);
    expect(ids()).toEqual([]);
    expect(squareDisabled).toEqual(["ccof:a"]);
    expect(audited).toEqual(["billing.payment-method-remove a"]);
  });

  it("removes a last card that cannot be charged as well", async () => {
    former();
    db.cards = [card("record", { squareCardId: null, isDefault: true })];
    const res = await adminDelete(req("/api/admin/payment-methods", "record"));
    expect(res.status).toBe(200);
    expect(ids()).toEqual([]);
    expect(squareDisabled).toEqual([]);
  });

  it("the member still cannot remove it themselves", async () => {
    former();
    const res = await portalDelete(req("/api/portal/billing/card", "a"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(LAST_CARD_MESSAGE);
    expect(ids()).toEqual(["a"]);
    await expect(removePaymentMethod("a")).rejects.toThrow(LAST_CARD_MESSAGE);
  });

  it.each([
    ["an active membership", { status: "ACTIVE" }],
    ["a frozen membership", { status: "FROZEN" }],
    ["a membership set to end later", { status: "CANCEL_SCHEDULED" }],
    ["a free membership", { status: "COMP" }],
    ["a membership waiting on its first payment", { status: "PENDING" }],
    ["a family member's membership that is billed to them", { memberId: "child", billedToMemberId: "m1", status: "ACTIVE" }],
  ])("keeps it while they have %s", async (_what, sub) => {
    former();
    db.subs.push(membership(sub));
    const res = await adminDelete(req("/api/admin/payment-methods", "a"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(LAST_CARD_MESSAGE);
    expect(ids()).toEqual(["a"]);
    expect(squareDisabled).toEqual([]);
  });

  it.each(["SCHEDULED", "PAST_DUE", "FAILED"])("keeps it while an invoice is %s", async (status) => {
    former();
    db.invoices.push({ memberId: "m1", status, totalCents: 2500 });
    const res = await adminDelete(req("/api/admin/payment-methods", "a"));
    expect(res.status).toBe(400);
    expect(ids()).toEqual(["a"]);
  });

  it("is not held back by a $0 invoice, or by someone else's membership or debt", async () => {
    former();
    db.invoices.push({ memberId: "m1", status: "SCHEDULED", totalCents: 0 }, { memberId: "m2", status: "PAST_DUE", totalCents: 9900 });
    db.subs.push(membership({ memberId: "m2" }));
    const res = await adminDelete(req("/api/admin/payment-methods", "a"));
    expect(res.status).toBe(200);
    expect(ids()).toEqual([]);
  });
});
