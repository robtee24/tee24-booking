import { NextRequest, NextResponse } from "next/server";
import { assertCan } from "@/lib/permissions";
import { PortalError } from "@/services/portal.service";
import { acceptCancelOffer, cancelOfferForSubscription } from "@/services/retention-offer.service";
import { apiError } from "@/app/api/admin/members/_shared";
import { requireSubscriptionApi } from "../_guard";

export const dynamic = "force-dynamic";

/** GET /api/admin/memberships/[id]/retention-offer → the stay-with-us plan this membership can move to, or null. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  try {
    return NextResponse.json({ ok: true, offer: await cancelOfferForSubscription(id) });
  } catch (e) {
    return apiError(e);
  }
}

/**
 * POST /api/admin/memberships/[id]/retention-offer — permission membership.subscribe
 * Move the member onto the stay-with-us plan (The Gilmore Plus) instead of cancelling. It starts at their next
 * renewal, nothing is charged today, and the member gets the usual "change scheduled" email and text.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  try {
    assertCan(g.actor, "membership.subscribe", { locationId: g.sub.locationId });
    const offer = await acceptCancelOffer(g.sub.memberId, { by: { adminId: g.admin.id, subscriptionId: id } });
    return NextResponse.json({ ok: true, offer });
  } catch (e) {
    if (e instanceof PortalError) return NextResponse.json({ error: e.message }, { status: e.status });
    return apiError(e);
  }
}
