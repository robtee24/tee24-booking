import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; invoiceId: string; status: string; amountCents: number; idempotencyKey: string; attempt: number; createdAt: Date; updatedAt: Date };
const db = { charges: [] as Row[], invoiceStatus: "SCHEDULED", seq: 0 };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Behaves like the database: one PENDING charge per invoice (the new index) and unique idempotency keys. */
vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    charge: {
      count: async ({ where }: { where: { invoiceId: string } }) => {
        await tick();
        return db.charges.filter((c) => c.invoiceId === where.invoiceId).length;
      },
      create: async ({ data }: { data: Omit<Row, "id" | "createdAt" | "updatedAt"> }) => {
        await tick();
        const clash = db.charges.some((c) => c.idempotencyKey === data.idempotencyKey || (c.invoiceId === data.invoiceId && c.status === "PENDING" && data.status === "PENDING"));
        if (clash) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        const row: Row = { ...data, id: `ch_${++db.seq}`, createdAt: new Date(), updatedAt: new Date() };
        db.charges.push(row);
        return row;
      },
      findFirst: async ({ where }: { where: { invoiceId: string; status: string } }) => db.charges.find((c) => c.invoiceId === where.invoiceId && c.status === where.status) ?? null,
      findMany: async ({ where }: { where: { invoiceId: string; status: string; id: { not: string } } }) =>
        db.charges.filter((c) => c.invoiceId === where.invoiceId && c.status === where.status && c.id !== where.id.not),
      delete: async ({ where }: { where: { id: string } }) => {
        db.charges = db.charges.filter((c) => c.id !== where.id);
      },
    },
    invoice: { findUnique: async () => ({ status: db.invoiceStatus }) },
  }),
}));

import { ABANDONED_ATTEMPT_MS, ChargeInProgressError, openChargeAttempt, type AttemptHooks } from "./charge-attempt.service";

const input = { invoiceId: "inv1", amountCents: 10600, memberId: "m1" };
const hooks = (over: Partial<AttemptHooks> = {}): AttemptHooks => ({ settleAbandoned: async () => "unknown", ...over });
const finish = (id: string, status: string) => {
  const c = db.charges.find((x) => x.id === id)!;
  c.status = status;
};

beforeEach(() => {
  db.charges = [];
  db.invoiceStatus = "SCHEDULED";
  db.seq = 0;
});

describe("openChargeAttempt", () => {
  it("records the attempt and hands back the key to send to Square", async () => {
    const c = await openChargeAttempt(input, hooks());
    expect(c.status).toBe("PENDING");
    expect(c.idempotencyKey).toBe("inv_inv1_attempt_1");
    expect(c.attempt).toBe(1);
  });

  it("lets only one of two requests that arrive together through to Square", async () => {
    const results = await Promise.allSettled([openChargeAttempt(input, hooks()), openChargeAttempt(input, hooks())]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toBeInstanceOf(ChargeInProgressError);
    expect(db.charges).toHaveLength(1);
  });

  it("refuses a second request while the first is still waiting on Square (the signup double charge)", async () => {
    await openChargeAttempt(input, hooks()); // the signup's own charge, in flight
    await expect(openChargeAttempt(input, hooks())).rejects.toBeInstanceOf(ChargeInProgressError); // the background run 40 ms later
    expect(db.charges).toHaveLength(1);
  });

  it("holds five requests at once to a single attempt", async () => {
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => openChargeAttempt(input, hooks())));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(db.charges.filter((c) => c.status === "PENDING")).toHaveLength(1);
  });

  it("allows the next attempt once a declined one is finished", async () => {
    const first = await openChargeAttempt(input, hooks());
    finish(first.id, "FAILED");
    const second = await openChargeAttempt(input, hooks());
    expect(second.idempotencyKey).toBe("inv_inv1_attempt_2");
  });

  it("does not charge again when the first payment went through but the invoice is not marked paid yet", async () => {
    const first = await openChargeAttempt(input, hooks());
    finish(first.id, "SUCCEEDED"); // Square said yes; the invoice is about to be marked paid
    const onAlreadyCollected = vi.fn(async () => {});
    await expect(openChargeAttempt(input, hooks({ onAlreadyCollected }))).rejects.toThrow("Invoice already paid");
    expect(onAlreadyCollected).toHaveBeenCalledOnce();
    expect(db.charges).toHaveLength(1); // the second attempt left nothing behind
  });

  it("does not charge an invoice that was paid while the request was getting ready", async () => {
    db.invoiceStatus = "PAID";
    await expect(openChargeAttempt(input, hooks())).rejects.toThrow("Invoice already paid");
    expect(db.charges).toHaveLength(0);
  });

  it("does not charge an invoice that was written off meanwhile", async () => {
    db.invoiceStatus = "CANCELLED";
    await expect(openChargeAttempt(input, hooks())).rejects.toThrow("Invoice was written off");
    expect(db.charges).toHaveLength(0);
  });

  describe("an attempt that never finished", () => {
    const later = () => Date.now() + ABANDONED_ATTEMPT_MS + 1000;

    it("is left alone while it could still be running", async () => {
      await openChargeAttempt(input, hooks());
      const settleAbandoned = vi.fn(async () => "failed" as const);
      await expect(openChargeAttempt(input, hooks({ settleAbandoned }))).rejects.toBeInstanceOf(ChargeInProgressError);
      expect(settleAbandoned).not.toHaveBeenCalled();
    });

    it("does not charge again when Square turns out to have taken the payment", async () => {
      const stuck = await openChargeAttempt(input, hooks());
      const settleAbandoned = vi.fn(async () => {
        finish(stuck.id, "SUCCEEDED");
        db.invoiceStatus = "PAID";
        return "paid" as const;
      });
      await expect(openChargeAttempt(input, hooks({ settleAbandoned }), later)).rejects.toThrow("Invoice already paid");
      expect(db.charges).toHaveLength(1);
    });

    it("tries again when Square has no payment for it", async () => {
      const stuck = await openChargeAttempt(input, hooks());
      const settleAbandoned = vi.fn(async () => {
        finish(stuck.id, "FAILED");
        return "failed" as const;
      });
      const next = await openChargeAttempt(input, hooks({ settleAbandoned }), later);
      expect(next.idempotencyKey).toBe("inv_inv1_attempt_2");
    });

    it("does not charge when Square cannot be asked", async () => {
      await openChargeAttempt(input, hooks());
      await expect(openChargeAttempt(input, hooks({ settleAbandoned: async () => "unknown" }), later)).rejects.toBeInstanceOf(ChargeInProgressError);
      expect(db.charges).toHaveLength(1);
    });
  });
});
