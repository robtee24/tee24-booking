import { NextRequest, NextResponse } from "next/server";
import { assertCan } from "@/lib/permissions";
import { listMemberActivity, type ActivityFilter } from "@/services/member-activity.service";
import { apiError, parseDate, requireMemberApi } from "../../_shared";

export const dynamic = "force-dynamic";

const FILTERS: ActivityFilter[] = ["all", "check-in", "reservation", "door"];

/**
 * GET /api/admin/members/[id]/activity?filter=all|check-in|reservation|door&before=<ISO>&limit=
 * The member's check-ins, reservations and door unlocks, newest first — permission attendance.view
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  try {
    assertCan(g.actor, "attendance.view", { locationId: g.member.locationId });
    const sp = req.nextUrl.searchParams;
    const raw = sp.get("filter") as ActivityFilter | null;
    const res = await listMemberActivity(id, {
      filter: raw && FILTERS.includes(raw) ? raw : "all",
      before: parseDate(sp.get("before")),
      limit: Number(sp.get("limit")) || undefined,
    });
    if (!res) return NextResponse.json({ error: "Member not found" }, { status: 404 });
    return NextResponse.json(res);
  } catch (e) {
    return apiError(e);
  }
}
