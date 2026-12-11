import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { exportMembersCsv } from "@/services/member-export.service";
import { pickOrgMembersLocations, resolveOrgMembersAccess } from "@/lib/org-members-access";
import { apiError, memberQueryFromParams } from "@/app/api/admin/members/_shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/org-members/export?location=<slug>&...same filters as the list — CSV download.
 * Needs the member.export permission at every location included.
 */
export async function GET(req: NextRequest) {
  const access = await resolveOrgMembersAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  const locations = pickOrgMembersLocations(access, sp.get("location"));
  if (!locations) return NextResponse.json({ error: "Location not found" }, { status: 404 });
  if (locations.length === 0 || !locations.every((l) => access.exportLocationIds.includes(l.id))) {
    return NextResponse.json({ error: "You don't have permission to download the member list (member.export)." }, { status: 403 });
  }

  try {
    const q = { ...memberQueryFromParams(sp, locations[0].id), locationIds: locations.map((l) => l.id) };
    const { csv, count } = await exportMembersCsv(q, { withLocation: true });
    for (const l of locations) {
      void audit({ actorId: access.admin.id, actorRole: access.admin.role, action: "member.update", entityType: "Location", entityId: l.id, metadata: { event: "member.export", scope: "organization", count, filters: Object.fromEntries(sp.entries()) } });
    }
    const stamp = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="members-${locations.length === 1 ? locations[0].slug : "all-locations"}-${stamp}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return apiError(e);
  }
}
