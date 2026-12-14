import { NextRequest, NextResponse } from "next/server";
import { assertCan } from "@/lib/permissions";
import { getSubscriptionVisits } from "@/services/visit-allowance.service";
import { addVisits, removeAddedVisits, VisitGrantError } from "@/services/visit-grant.service";
import { apiError, readJson } from "@/app/api/admin/members/_shared";
import { requireSubscriptionApi } from "../_guard";

export const dynamic = "force-dynamic";

function fail(e: unknown) {
  if (e instanceof VisitGrantError) return NextResponse.json({ error: e.message }, { status: e.status });
  return apiError(e);
}

/** GET /api/admin/memberships/[id]/visits — visits used and left this cycle (null when the membership isn't visit based). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  try {
    return NextResponse.json({ ok: true, visits: await getSubscriptionVisits(id) });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST /api/admin/memberships/[id]/visits { visits, reason?, goodThrough? }
 * Adds visits to the cycle the membership is in. `goodThrough` (YYYY-MM-DD) is for a day pass:
 * the last day the visits can be used. Permission membership.subscribe.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  const body = await readJson(req);
  try {
    assertCan(g.actor, "membership.subscribe", { locationId: g.sub.locationId });
    const visits = await addVisits({
      subscriptionId: id,
      visits: Number(body.visits),
      reason: typeof body.reason === "string" ? body.reason : null,
      goodThrough: typeof body.goodThrough === "string" ? body.goodThrough : null,
      actorId: g.admin.id,
    });
    return NextResponse.json({ ok: true, visits });
  } catch (e) {
    return fail(e);
  }
}

/** DELETE /api/admin/memberships/[id]/visits?grantId= — takes back visits that were added. Permission membership.subscribe. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  try {
    assertCan(g.actor, "membership.subscribe", { locationId: g.sub.locationId });
    const grantId = req.nextUrl.searchParams.get("grantId") ?? "";
    if (!grantId) return NextResponse.json({ error: "grantId required" }, { status: 400 });
    const visits = await removeAddedVisits({ subscriptionId: id, grantId, actorId: g.admin.id });
    return NextResponse.json({ ok: true, visits });
  } catch (e) {
    return fail(e);
  }
}
