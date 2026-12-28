// The daily card-expiry check. A card is marked expired (and its member told) the month
// after its date, unless Square holds a later date for it: banks reissue cards and Square
// takes the new date, so our copy can be behind.
import { beforeEach, describe, expect, it, vi } from "vitest";

type CardRow = {
  id: string; memberId: string; status: string; brand: string; last4: string; expMonth: number | null; expYear: number | null;
  squareCardId: string | null; squareMerchantId: string | null;
};
type SquareSide = { expMonth: number; expYear: number; enabled: boolean } | "unreachable";

const db = { cards: [] as CardRow[], billedMemberIds: [] as string[] };
const atSquare = new Map<string, SquareSide>();
const asked: string[] = [];
const events: { kind: string; memberId: string; vars: Record<string, unknown> }[] = [];
const audits: { action: string; entityId: string; after: unknown }[] = [];

const expiredBefore = (c: CardRow, y: number, m: number) => c.expYear != null && (c.expYear < y || (c.expYear === y && c.expMonth != null && c.expMonth < m));
const withMember = (c: CardRow) => ({ ...c, member: { id: c.memberId, locationId: "loc1", organizationId: "org1", firstName: "Pat" } });

const prisma = {
  paymentMethod: {
    // The two reads the check makes: cards past their date, and cards in their last month.
    findMany: async ({ where }: { where: { OR?: [{ expYear: { lt: number } }, { expYear: number; expMonth: { lt: number } }]; expYear?: number; expMonth?: number } }) => {
      const live = db.cards.filter((c) => c.status !== "EXPIRED");
      if (where.OR) return live.filter((c) => expiredBefore(c, where.OR![1].expYear, where.OR![1].expMonth.lt)).map(withMember);
      return live.filter((c) => c.expYear === where.expYear && c.expMonth === where.expMonth && db.billedMemberIds.includes(c.memberId)).map(withMember);
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<CardRow> }) => Object.assign(db.cards.find((c) => c.id === where.id)!, data),
  },
  membershipSubscription: {
    findMany: async ({ where }: { where: { memberId: { in: string[] } } }) => db.billedMemberIds.filter((id) => where.memberId.in.includes(id)).map((memberId) => ({ memberId })),
  },
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/audit", () => ({ audit: async (e: { action: string; entityId: string; after: unknown }) => void audits.push({ action: e.action, entityId: e.entityId, after: e.after }) }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string, payload: { memberId: string; vars?: Record<string, unknown> }) => void events.push({ kind, memberId: payload.memberId, vars: payload.vars ?? {} }),
}));
vi.mock("@/lib/access-sync", () => ({ syncAccessForPayer: async () => undefined, computeDesiredAccessState: async () => ({ enabled: true, reason: "", desiredGroupIds: [] }), applyAccessState: async () => ({ enabled: true, reason: "" }) }));
vi.mock("@/lib/square", async (original) => ({
  ...(await original<typeof import("@/lib/square")>()),
  getSquareCredsForAccount: async () => ({ ok: true, creds: { accessToken: "test" }, viaOtherAccount: false }),
  squareGetCard: async (_creds: unknown, cardId: string) => {
    asked.push(cardId);
    const side = atSquare.get(cardId);
    if (!side || side === "unreachable") throw new Error("Square did not answer");
    return { id: cardId, brand: "VISA", last4: "0000", ...side };
  },
}));

import { checkCardExpiry } from "./dunning.service";

const card = (id: string, over: Partial<CardRow> = {}): CardRow => ({ id, memberId: `m_${id}`, status: "ACTIVE", brand: "VISA", last4: "7368", expMonth: 12, expYear: 2026, squareCardId: `ccof:${id}`, squareMerchantId: "MERCH", ...over });
const row = (id: string) => db.cards.find((c) => c.id === id)!;
const JAN_1 = new Date("2027-01-01T09:30:00Z");
const JAN_2 = new Date("2027-01-02T09:30:00Z");

beforeEach(() => {
  db.cards = [];
  db.billedMemberIds = [];
  atSquare.clear();
  asked.length = 0;
  events.length = 0;
  audits.length = 0;
});

describe("a card past its date", () => {
  it("is marked expired and its member told, with the card named in the message", async () => {
    db.cards = [card("a")];
    db.billedMemberIds = ["m_a"];
    atSquare.set("ccof:a", { expMonth: 12, expYear: 2026, enabled: true });
    const r = await checkCardExpiry(JAN_2);
    expect(row("a").status).toBe("EXPIRED");
    expect(r).toMatchObject({ expired: 1, refreshed: 0 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "card.expired", memberId: "m_a" });
    // The message reads "Your card ending {card_last4} has expired".
    expect(events[0].vars).toMatchObject({ cardLast4: "7368" });
  });

  it("is kept, with its date corrected, when Square holds a later date for it", async () => {
    db.cards = [card("a")];
    db.billedMemberIds = ["m_a"];
    atSquare.set("ccof:a", { expMonth: 12, expYear: 2030, enabled: true });
    const r = await checkCardExpiry(JAN_2);
    expect(row("a")).toMatchObject({ status: "ACTIVE", expMonth: 12, expYear: 2030 });
    expect(r).toMatchObject({ expired: 0, refreshed: 1 });
    expect(events).toEqual([]);
    expect(audits).toEqual([{ action: "billing.payment-method-expiry", entityId: "a", after: { expMonth: 12, expYear: 2030 } }]);
  });

  it("is still marked expired when Square has disabled it or cannot be asked", async () => {
    db.cards = [card("off"), card("down")];
    db.billedMemberIds = ["m_off", "m_down"];
    atSquare.set("ccof:off", { expMonth: 12, expYear: 2030, enabled: false });
    atSquare.set("ccof:down", "unreachable");
    await checkCardExpiry(JAN_2);
    expect(row("off").status).toBe("EXPIRED");
    expect(row("down").status).toBe("EXPIRED");
    expect(events.map((e) => e.memberId).sort()).toEqual(["m_down", "m_off"]);
  });

  it("does not ask Square about a card Square does not hold", async () => {
    db.cards = [card("a", { squareCardId: null, squareMerchantId: null })];
    await checkCardExpiry(JAN_2);
    expect(asked).toEqual([]);
    expect(row("a").status).toBe("EXPIRED");
    // Nobody is billing this person, so they are not told.
    expect(events).toEqual([]);
  });
});

describe("a card in its last month", () => {
  it("brings the expiring notice on the 1st, unless Square holds a later date", async () => {
    db.cards = [card("soon", { expMonth: 1, expYear: 2027, last4: "1111" }), card("renewed", { expMonth: 1, expYear: 2027, last4: "2938" })];
    db.billedMemberIds = ["m_soon", "m_renewed"];
    atSquare.set("ccof:soon", { expMonth: 1, expYear: 2027, enabled: true });
    atSquare.set("ccof:renewed", { expMonth: 1, expYear: 2031, enabled: true });
    const r = await checkCardExpiry(JAN_1);
    expect(r).toMatchObject({ expiring: 1, refreshed: 1 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "card.expiring", memberId: "m_soon" });
    expect(events[0].vars).toMatchObject({ cardLast4: "1111" });
    expect(row("renewed")).toMatchObject({ expMonth: 1, expYear: 2031 });
  });
});
