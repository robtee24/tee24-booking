/**
 * One card charge per invoice at a time.
 *
 * Before a payment is sent to Square its attempt is written down as a PENDING
 * Charge. The database allows one PENDING charge per invoice (unique index
 * "Charge_one_pending_per_invoice"), so when two requests go for the same
 * invoice at the same moment only one of them gets to write its attempt, and
 * only that one talks to Square. The other is told a payment is in progress.
 *
 * Holding the attempt is not enough on its own: the invoice may have been paid
 * between the caller reading it and the attempt being written, so it is checked
 * again here, after the attempt is held.
 */
import type { Charge, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";

/** Another request is charging this invoice right now. Nothing was sent to Square by this one. */
export class ChargeInProgressError extends Error {
  constructor() {
    super("A payment for this invoice is already being processed. Give it a minute, then check the invoice before trying again.");
    this.name = "ChargeInProgressError";
  }
}

/** A PENDING attempt this old belongs to a request that died before it heard back from Square. */
export const ABANDONED_ATTEMPT_MS = 10 * 60_000;

const SETTLED_INVOICE = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"];

export type AttemptInput = Omit<Prisma.ChargeUncheckedCreateInput, "status" | "idempotencyKey" | "attempt" | "invoiceId" | "amountCents"> & {
  invoiceId: string;
  amountCents: number;
};

export type AttemptHooks = {
  /**
   * An earlier attempt never finished. Find out from Square what became of it and
   * record that: "paid" (the money was taken; the invoice is now settled),
   * "failed" (it never went through; the attempt is closed) or "unknown" (could
   * not tell: do not charge).
   */
  settleAbandoned: (pending: Charge) => Promise<"paid" | "failed" | "unknown">;
  /** The invoice is unpaid on paper but a successful charge already covers it. */
  onAlreadyCollected?: (charge: Charge) => Promise<void>;
};

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === "P2002";
}

/**
 * Write down the attempt and return it (status PENDING, with the idempotency key
 * to send to Square). Throws `ChargeInProgressError` when another attempt holds
 * the invoice, and "Invoice already paid" when there is nothing left to collect.
 */
export async function openChargeAttempt(input: AttemptInput, hooks: AttemptHooks, now: () => number = Date.now): Promise<Charge> {
  const prisma = getPrisma();
  for (let tries = 0; tries < 3; tries++) {
    const n = (await prisma.charge.count({ where: { invoiceId: input.invoiceId } })) + 1;
    let charge: Charge;
    try {
      charge = await prisma.charge.create({ data: { ...input, status: "PENDING", idempotencyKey: `inv_${input.invoiceId}_attempt_${n}`, attempt: n } });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const pending = await prisma.charge.findFirst({ where: { invoiceId: input.invoiceId, status: "PENDING" }, orderBy: { createdAt: "asc" } });
      if (!pending) continue; // the other attempt has just finished: look again
      if (now() - pending.createdAt.getTime() < ABANDONED_ATTEMPT_MS) throw new ChargeInProgressError();
      if ((await hooks.settleAbandoned(pending)) === "unknown") throw new ChargeInProgressError();
      continue;
    }

    // The attempt is held. Is there still something to collect?
    const [invoice, collected] = await Promise.all([
      prisma.invoice.findUnique({ where: { id: input.invoiceId }, select: { status: true } }),
      prisma.charge.findMany({ where: { invoiceId: input.invoiceId, status: "SUCCEEDED", id: { not: charge.id } }, orderBy: { createdAt: "asc" } }),
    ]);
    const collectedCents = collected.reduce((s, c) => s + c.amountCents, 0);
    const settled = !invoice || SETTLED_INVOICE.includes(invoice.status);
    if (settled || invoice.status === "CANCELLED" || collectedCents >= input.amountCents) {
      await prisma.charge.delete({ where: { id: charge.id } }); // never sent to Square
      if (!settled && invoice.status !== "CANCELLED" && hooks.onAlreadyCollected) await hooks.onAlreadyCollected(collected[collected.length - 1]);
      throw new Error(invoice?.status === "CANCELLED" ? "Invoice was written off" : "Invoice already paid");
    }
    return charge;
  }
  throw new ChargeInProgressError();
}
