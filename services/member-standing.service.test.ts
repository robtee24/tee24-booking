import { beforeEach, describe, expect, it, vi } from "vitest";

type Sub = { id: string; status: string; plan: { category: string } };
const db = { status: "PENDING", subs: [] as Sub[], updates: [] as string[] };

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    member: {
      findUnique: async () => ({ status: db.status }),
      update: async ({ data }: { data: { status: string } }) => {
        db.status = data.status;
        db.updates.push(data.status);
      },
    },
    membershipSubscription: {
      // Applies the same filters the service asks for, so the test exercises its queries.
      count: async ({ where }: { where: { status: { in: string[] }; plan: { category: { not: string } } } }) =>
        db.subs.filter((s) => where.status.in.includes(s.status) && s.plan.category !== where.plan.category.not).length,
      findMany: async ({ where }: { where: { id: { not: string }; status: { in: string[] } } }) =>
        db.subs.filter((s) => s.id !== where.id.not && where.status.in.includes(s.status)),
    },
  }),
}));

import { settleAfterGuestPassStarted, settleAfterSubscriptionEnded } from "./member-standing.service";

const GILMORE = { category: "VISITOR" };
const TIN_CUP = { category: "MEMBER" };
const GILMORE_PLUS = { category: "MEMBER" };

beforeEach(() => {
  db.status = "PENDING";
  db.subs = [];
  db.updates = [];
});

describe("a Gilmore pass starts", () => {
  it("makes a new buyer a guest", async () => {
    db.subs = [{ id: "pass", status: "ACTIVE", plan: GILMORE }];
    expect(await settleAfterGuestPassStarted("m")).toBe("VISITOR");
    expect(db.updates).toEqual(["VISITOR"]);
  });

  it("makes a former member back for a visit a guest", async () => {
    db.status = "CANCELLED";
    db.subs = [{ id: "old", status: "CANCELLED", plan: TIN_CUP }, { id: "pass", status: "ACTIVE", plan: GILMORE }];
    expect(await settleAfterGuestPassStarted("m")).toBe("VISITOR");
  });

  it("leaves a member on The Gilmore Plus (or any membership) a member", async () => {
    db.status = "ACTIVE";
    db.subs = [{ id: "plus", status: "ACTIVE", plan: GILMORE_PLUS }, { id: "pass", status: "ACTIVE", plan: GILMORE }];
    expect(await settleAfterGuestPassStarted("m")).toBe("ACTIVE");
    expect(db.updates).toEqual([]);
  });

  it("leaves a frozen member frozen", async () => {
    db.status = "FROZEN";
    db.subs = [{ id: "tc", status: "FROZEN", plan: TIN_CUP }, { id: "pass", status: "ACTIVE", plan: GILMORE }];
    expect(await settleAfterGuestPassStarted("m")).toBe("FROZEN");
    expect(db.updates).toEqual([]);
  });
});

describe("a pass or membership ends", () => {
  it("keeps a guest a guest when the pass lapses or is cancelled", async () => {
    db.status = "VISITOR";
    db.subs = [{ id: "pass", status: "CANCELLED", plan: GILMORE }];
    expect(await settleAfterSubscriptionEnded("m", { subscriptionId: "pass", plan: GILMORE })).toBe("VISITOR");
    expect(db.updates).toEqual([]);
  });

  it("moves a pass holder who was marked an active member to guest", async () => {
    db.status = "ACTIVE";
    db.subs = [{ id: "pass", status: "CANCELLED", plan: GILMORE }];
    expect(await settleAfterSubscriptionEnded("m", { subscriptionId: "pass", plan: GILMORE })).toBe("VISITOR");
  });

  it("makes a member whose membership ends a cancelled member", async () => {
    db.status = "ACTIVE";
    db.subs = [{ id: "plus", status: "CANCELLED", plan: GILMORE_PLUS }];
    expect(await settleAfterSubscriptionEnded("m", { subscriptionId: "plus", plan: GILMORE_PLUS })).toBe("CANCELLED");
  });

  it("changes nothing while another membership is still held", async () => {
    db.status = "ACTIVE";
    db.subs = [{ id: "pass", status: "CANCELLED", plan: GILMORE }, { id: "tc", status: "ACTIVE", plan: TIN_CUP }];
    expect(await settleAfterSubscriptionEnded("m", { subscriptionId: "pass", plan: GILMORE })).toBe("ACTIVE");
    expect(db.updates).toEqual([]);
  });

  it("leaves someone whose membership ends during a live pass a guest, not locked out", async () => {
    db.status = "ACTIVE";
    db.subs = [{ id: "tc", status: "CANCELLED", plan: TIN_CUP }, { id: "pass", status: "ACTIVE", plan: GILMORE }];
    expect(await settleAfterSubscriptionEnded("m", { subscriptionId: "tc", plan: TIN_CUP })).toBe("VISITOR");
  });
});
