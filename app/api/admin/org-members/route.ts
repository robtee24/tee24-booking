import { NextRequest, NextResponse } from "next/server";
import { queryMembers, countMembersByStatus } from "@/services/member.service";
import { pickOrgMembersLocations, resolveOrgMembersAccess } from "@/lib/org-members-access";
import { apiError, memberQueryFromParams } from "@/app/api/admin/members/_shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/org-members?location=<slug>&...same filters as the location list
 * Members across every location the admin may view (or just the one named by `location`).
 */
export async function GET(req: NextRequest) {
  const access = await resolveOrgMembersAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (access.locations.length === 0) return NextResponse.json({ error: "You don't have permission to view members." }, { status: 403 });

  const sp = req.nextUrl.searchParams;
  const locations = pickOrgMembersLocations(access, sp.get("location"));
  if (!locations) return NextResponse.json({ error: "Location not found" }, { status: 404 });

  try {
    const q = { ...memberQueryFromParams(sp, locations[0].id), locationIds: locations.map((l) => l.id) };
    const [result, counts] = await Promise.all([queryMembers(q), countMembersByStatus(q)]);
    return NextResponse.json({ items: result.items, total: result.total, page: result.page, pageSize: result.pageSize, counts });
  } catch (e) {
    console.error("[Org members list] Error:", e);
    return apiError(e, 500);
  }
}
