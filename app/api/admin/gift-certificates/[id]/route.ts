// PATCH /api/admin/gift-certificates/[id]
//   { locationSlug, action: "resend" }                                   email the buyer the certificate again   (billing.charge)
//   { locationSlug, action: "recipient", recipientName, recipientPhone } fix who it is for                       (billing.charge)
//   { locationSlug, action: "confirm-paid" }                             an unconfirmed payment was found in Square: issue it (billing.charge)
//   { locationSlug, action: "mark-used", note? }                         applied by hand, no longer redeemable   (billing.refund)
//   { locationSlug, action: "void", note? }                              cancelled, no longer redeemable         (billing.refund)
// Refunding the money is done from the sale under Sales history; that also stops an unredeemed certificate.
import { NextResponse, type NextRequest } from "next/server";
import { GiftError, updateGiftCertificate, type GiftAdminAction } from "@/services/gift.service";
import { guardPos, posErrorResponse, readJson } from "../../sales/_lib";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const body = await readJson<{ locationSlug?: string; action?: string; note?: string | null; recipientName?: string | null; recipientPhone?: string | null }>(req);
  const action = body.action;
  if (action !== "resend" && action !== "recipient" && action !== "confirm-paid" && action !== "mark-used" && action !== "void") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const g = await guardPos(req, { permission: action === "mark-used" || action === "void" ? "billing.refund" : "billing.charge", body });
  if (!g.ok) return g.response;
  try {
    const { id } = await ctx.params;
    const input: GiftAdminAction =
      action === "resend" ? { action } : action === "confirm-paid" ? { action } : action === "recipient" ? { action, recipientName: body.recipientName, recipientPhone: body.recipientPhone } : action === "void" ? { action, note: body.note } : { action, note: body.note };
    await updateGiftCertificate(g.location.id, id, input, g.admin.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof GiftError) return NextResponse.json({ error: e.message }, { status: e.status });
    return posErrorResponse(e);
  }
}
