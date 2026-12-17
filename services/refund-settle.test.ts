// A card refund is PENDING until Square completes it. With no Square webhook the
// app never heard, the refund stayed PENDING for good, and revenue (which leaves
// pending refunds out) read too high by every refund issued.
import { beforeEach, describe, expect, it, vi } from "vitest";

type RefundRow = { id: string; amountCents: number; status: string; squareRefundId: string | null; createdAt: Date; locationId: string | null };

const db = { refunds: [] as RefundRow[] };
const square = { status: new Map<string, string>(), asked: [] as string[], connected: true };
const alerts: { kind: string; title: string }[] = [];

vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    refund: {
      findMany: async ({ where }: { where: { status: string; squareRefundId: { not: null } } }) =>
        db.refunds
          .filter((r) => r.status === where.status && r.squareRefundId !== null)
          .map((r) => ({ id: r.id, amountCents: r.amountCents, squareRefundId: r.squareRefundId, charge: { id: `ch_${r.id}`, organizationId: "org", locationId: r.locationId, memberId: "m1", squareMerchantId: "M1" } })),
      updateMany: async ({ where, data }: { where: { id: string; status: string }; data: { status: string } }) => {
        const r = db.refunds.find((x) => x.id === where.id && x.status === where.status);
        if (!r) return { count: 0 };
        r.status = data.status;
        return { count: 1 };
      },
    },
  }),
}));
vi.mock("@/lib/square", () => ({
  getSquareCredsForAccount: async () => (square.connected ? { ok: true, creds: { accessToken: "t" }, viaOtherAccount: false } : { ok: false, reason: "NOT_CONNECTED" }),
  squareGetRefund: async (_c: unknown, id: string) => {
    square.asked.push(id);
    const status = square.status.get(id);
    if (!status) throw new Error("Square is down");
    return { id, status, amountCents: 0 };
  },
}));
vi.mock("@/lib/admin-notify", () => ({
  adminNotify: async (input: { kind: string; title: string }) => {
    alerts.push({ kind: input.kind, title: input.title });
  },
}));

import { finalRefundStatus, settlePendingRefunds } from "@/services/refund-settle.service";

const refund = (id: string, status = "PENDING", squareRefundId: string | null = `sq_${id}`): RefundRow => ({ id, amountCents: 9500, status, squareRefundId, createdAt: new Date("2026-12-15T17:12:00Z"), locationId: "loc1" });
const statusOf = (id: string) => db.refunds.find((r) => r.id === id)!.status;

beforeEach(() => {
  db.refunds = [];
  square.status = new Map();
  square.asked = [];
  square.connected = true;
  alerts.length = 0;
});

describe("finalRefundStatus", () => {
  it("records what Square has decided and nothing else", () => {
    expect(finalRefundStatus("COMPLETED")).toBe("COMPLETED");
    expect(finalRefundStatus("REJECTED")).toBe("REJECTED");
    expect(finalRefundStatus("FAILED")).toBe("FAILED");
    expect(finalRefundStatus("PENDING")).toBeNull();
    expect(finalRefundStatus(undefined)).toBeNull();
    expect(finalRefundStatus("SOMETHING_NEW")).toBeNull();
  });
});

describe("settlePendingRefunds", () => {
  it("marks a refund completed once Square has completed it, so it counts as money sent back", async () => {
    db.refunds = [refund("a"), refund("b")];
    square.status.set("sq_a", "COMPLETED");
    square.status.set("sq_b", "PENDING");

    const out = await settlePendingRefunds();

    expect(out).toEqual({ checked: 2, completed: 1, failed: 0, stillPending: 1, errors: 0 });
    expect(statusOf("a")).toBe("COMPLETED");
    expect(statusOf("b")).toBe("PENDING");
    expect(alerts).toEqual([]);
  });

  it("only looks at pending card refunds", async () => {
    db.refunds = [refund("done", "COMPLETED"), refund("credit", "ACCOUNT_CREDIT", null), refund("cash", "MANUAL", null), refund("imported", "SUCCEEDED", null)];

    const out = await settlePendingRefunds();

    expect(out.checked).toBe(0);
    expect(square.asked).toEqual([]);
  });

  it("records a refund Square turned down and tells staff, since the money did not go back", async () => {
    db.refunds = [refund("a"), refund("b")];
    square.status.set("sq_a", "FAILED");
    square.status.set("sq_b", "REJECTED");

    const out = await settlePendingRefunds();

    expect(out).toMatchObject({ completed: 0, failed: 2 });
    expect(statusOf("a")).toBe("FAILED");
    expect(statusOf("b")).toBe("REJECTED");
    expect(alerts).toEqual([
      { kind: "billing.refund-failed", title: "A refund did not go through" },
      { kind: "billing.refund-failed", title: "A refund did not go through" },
    ]);
  });

  it("leaves a refund pending when Square cannot be reached, and carries on with the rest", async () => {
    db.refunds = [refund("a"), refund("b")];
    square.status.set("sq_b", "COMPLETED"); // sq_a throws

    const out = await settlePendingRefunds();

    expect(out).toEqual({ checked: 2, completed: 1, failed: 0, stillPending: 0, errors: 1 });
    expect(statusOf("a")).toBe("PENDING");
    expect(statusOf("b")).toBe("COMPLETED");
  });

  it("changes nothing when the Square account is not connected", async () => {
    db.refunds = [refund("a")];
    square.connected = false;

    const out = await settlePendingRefunds();

    expect(out).toMatchObject({ checked: 1, completed: 0, errors: 1 });
    expect(statusOf("a")).toBe("PENDING");
    expect(square.asked).toEqual([]);
  });

  it("running it twice changes nothing the second time", async () => {
    db.refunds = [refund("a")];
    square.status.set("sq_a", "COMPLETED");

    await settlePendingRefunds();
    const again = await settlePendingRefunds();

    expect(again.checked).toBe(0);
    expect(statusOf("a")).toBe("COMPLETED");
  });
});
