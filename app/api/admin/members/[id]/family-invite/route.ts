import { NextRequest, NextResponse } from "next/server";
import { assertCan } from "@/lib/permissions";
import { FamilyInviteError, getFamilyInviteOptions, inviteFamilyMemberByPhone, resendFamilySetupText } from "@/services/family-invite.service";
import { apiError, readJson, requireMemberApi } from "../../_shared";

export const dynamic = "force-dynamic";

function fail(e: unknown) {
  if (e instanceof FamilyInviteError) return NextResponse.json({ error: e.message }, { status: e.status });
  return apiError(e);
}

/** GET /api/admin/members/[id]/family-invite — the plans a family member can be added on, with this member as the account holder. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  try {
    return NextResponse.json({ ok: true, options: await getFamilyInviteOptions(id) });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST /api/admin/members/[id]/family-invite
 *   { phone, planId, relationship? }        add a family member from their mobile number and text them the link to finish
 *   { action: "resend", memberId }          text the link again
 * [id] is the account holder, who is billed. Permission membership.subscribe.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  try {
    assertCan(g.actor, "membership.subscribe", { locationId: g.member.locationId });
    const body = await readJson(req);
    if (body.action === "resend") {
      const text = await resendFamilySetupText(id, String(body.memberId ?? ""), g.admin.id);
      return NextResponse.json({ ok: true, text });
    }
    const result = await inviteFamilyMemberByPhone(id, { phone: body.phone, planId: body.planId, relationship: body.relationship }, g.admin.id);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return fail(e);
  }
}
