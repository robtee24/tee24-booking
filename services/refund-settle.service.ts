// services/refund-settle.service.ts
// A refund to a card is accepted by Square as PENDING and completes an hour or so
// later. Square can tell the app when it does (the refund.updated webhook), but a
// club whose Square account has no webhook set up never hears, and the refund would
// sit as PENDING for good. A pending refund is not counted as money sent back
// (services/revenue.service.ts), so revenue would read too high by every refund.
//
// This asks Square where each pending refund stands and records the answer. It only
// reads from Square and only changes the refund's own status: no money moves, the
// charge and the invoice were already marked when the refund was issued, and no
// message goes to the member.
import { getPrisma } from "@/lib/db";
import { adminNotify } from "@/lib/admin-notify";
import { getSquareCredsForAccount, squareGetRefund } from "@/lib/square";

/** What Square can say about a refund. Anything else is treated as still pending. */
const FINAL_STATUSES = ["COMPLETED", "REJECTED", "FAILED"] as const;
type FinalStatus = (typeof FINAL_STATUSES)[number];

/** The status to record for what Square reports, or null while the refund is still on its way. Pure. */
export function finalRefundStatus(squareStatus: string | null | undefined): FinalStatus | null {
  const s = String(squareStatus ?? "").toUpperCase();
  return (FINAL_STATUSES as readonly string[]).includes(s) ? (s as FinalStatus) : null;
}

export type SettleResult = { checked: number; completed: number; failed: number; stillPending: number; errors: number };

/** Look up every pending card refund in Square and record where it stands. Safe to run as often as wanted. */
export async function settlePendingRefunds(opts: { limit?: number } = {}): Promise<SettleResult> {
  const prisma = getPrisma();
  const pending = await prisma.refund.findMany({
    where: { status: "PENDING", squareRefundId: { not: null } },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 200,
    select: {
      id: true, amountCents: true, squareRefundId: true,
      charge: { select: { id: true, organizationId: true, locationId: true, memberId: true, squareMerchantId: true } },
    },
  });
  const out: SettleResult = { checked: 0, completed: 0, failed: 0, stillPending: 0, errors: 0 };
  for (const r of pending) {
    out.checked += 1;
    try {
      // The refund lives in the account that took the payment.
      const route = r.charge.locationId ? await getSquareCredsForAccount(r.charge.locationId, r.charge.squareMerchantId) : null;
      if (!route?.ok) {
        out.errors += 1;
        continue;
      }
      const status = finalRefundStatus((await squareGetRefund(route.creds, r.squareRefundId!)).status);
      if (!status) {
        out.stillPending += 1;
        continue;
      }
      // Only from PENDING, so a webhook that got there first is left alone.
      const changed = await prisma.refund.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status } });
      if (changed.count === 0) continue;
      if (status === "COMPLETED") {
        out.completed += 1;
        continue;
      }
      out.failed += 1;
      await adminNotify({
        organizationId: r.charge.organizationId,
        locationId: r.charge.locationId,
        kind: "billing.refund-failed",
        severity: "ERROR",
        title: "A refund did not go through",
        body: `Square ${status === "REJECTED" ? "rejected" : "could not complete"} a refund of $${(r.amountCents / 100).toFixed(2)}. The money has not gone back to the card: look at the payment in Square and refund it again if it is still owed.`,
        data: { refundId: r.id, chargeId: r.charge.id, memberId: r.charge.memberId, squareRefundId: r.squareRefundId, squareStatus: status },
      });
    } catch (err) {
      out.errors += 1;
      console.error("[refund-settle] could not check refund", r.id, err instanceof Error ? err.message : err);
    }
  }
  return out;
}
