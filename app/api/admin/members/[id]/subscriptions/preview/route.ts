import { NextRequest, NextResponse } from "next/server";
import { assertCan } from "@/lib/permissions";
import { readAddMembershipBody } from "@/lib/add-membership";
import { previewAddMembership } from "@/services/add-membership.service";
import { apiError, readJson, requireMemberApi } from "../../../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/members/[id]/subscriptions/preview
 * Same body as adding a membership. Returns what the first invoice and the renewals after it
 * would come to, without adding anything.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  try {
    const input = { memberId: id, ...readAddMembershipBody(await readJson(req)) };
    assertCan(g.actor, input.comp ? "membership.comp" : "membership.subscribe", { locationId: g.member.locationId });
    if (input.discounts?.length) assertCan(g.actor, "discount.apply", { locationId: g.member.locationId });
    return NextResponse.json({ ok: true, preview: await previewAddMembership(input) });
  } catch (e) {
    return apiError(e);
  }
}
