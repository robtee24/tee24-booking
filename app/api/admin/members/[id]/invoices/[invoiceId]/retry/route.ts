import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/db";
import { assertCan } from "@/lib/permissions";
import { RETRY_STATUSES } from "@/components/admin/billing/invoice-row";
import { chargeInvoiceWithDefaultCard, retryCardForMember } from "@/services/billing.service";
import { apiError, requireMemberApi } from "../../../../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/members/[id]/invoices/[invoiceId]/retry — permission billing.charge
 *
 * Charge a failed or past-due invoice again on the card the member is billed on
 * (the Retry button in the member's Payments tab). Answers
 *   { ok: true, paid: true,  card }          the money came in
 *   { ok: true, paid: false, card, error }   the card was tried and not approved
 * A declined retry is a failed payment like any other: the member is told, and
 * it counts as one of the invoice's attempts.
 *
 * Its own route, apart from mark-paid and cancel on the invoice, so that a
 * retry can never be taken for one of those.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string; invoiceId: string }> }) {
  const { id, invoiceId } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  try {
    assertCan(g.actor, "billing.charge", { locationId: g.member.locationId });
    const inv = await getPrisma().invoice.findFirst({ where: { id: invoiceId, memberId: id }, select: { id: true, status: true } });
    if (!inv) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    if (!RETRY_STATUSES.includes(inv.status)) {
      return NextResponse.json({ error: inv.status === "PAID" ? "This invoice is already paid" : "Only a failed or past-due invoice can be retried" }, { status: 400 });
    }
    const card = await retryCardForMember(id);
    if (!card) return NextResponse.json({ error: "No card on file that can be charged. Add a card first." }, { status: 400 });

    try {
      const charge = await chargeInvoiceWithDefaultCard(invoiceId, g.admin.id);
      // Square can answer without an error and still not have taken the money.
      const paid = charge.status === "SUCCEEDED";
      return NextResponse.json({ ok: true, paid, card, error: paid ? null : charge.failureReason ?? "The card was not approved" });
    } catch (e) {
      return NextResponse.json({ ok: true, paid: false, card, error: e instanceof Error ? e.message : "The card was not approved" });
    }
  } catch (e) {
    return apiError(e);
  }
}
