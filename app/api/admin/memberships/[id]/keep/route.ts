import { NextRequest, NextResponse } from "next/server";
import { assertCan } from "@/lib/permissions";
import { keepMembership } from "@/services/cancellation-requests.service";
import { apiError } from "@/app/api/admin/members/_shared";
import { requireSubscriptionApi } from "../_guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/memberships/[id]/keep — permission membership.cancel
 * Close an open cancellation request: the member is staying on their plan.
 * Nothing is sent to the member and billing carries on as before.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  try {
    assertCan(g.actor, "membership.cancel", { locationId: g.sub.locationId });
    const subscription = await keepMembership(id, g.admin.id);
    return NextResponse.json({ ok: true, subscription: { id: subscription.id, status: subscription.status } });
  } catch (e) {
    return apiError(e);
  }
}
