// /api/admin/bay-alerts?locationSlug=   → { items }   (too-many-players alerts from one location's bay kiosks)
// /api/admin/bay-alerts                 → { items }   (the same, for every location the admin can manage)
// POST { id, action: 'review', notes? }
// POST { action: 'review-all', locationSlug? }   → { ok, reviewed }   (everything still waiting, in that location or in all the admin's)
// The screenshot of an alert: /api/admin/bay-alerts/[id]/image
import { NextResponse, type NextRequest } from "next/server";
import { getPrisma } from "@/lib/db";
import { getAccessibleLocationIds } from "@/lib/access";
import { requireAdminApi, requireLocationAdminApi } from "@/lib/api-auth";
import { listGuestViolations, reviewAllGuestViolations, reviewGuestViolation } from "@/services/bay-players.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const slug = (req.nextUrl.searchParams.get("locationSlug") ?? "").trim();
  if (!slug) {
    const guard = await requireAdminApi();
    if (!guard.ok) return guard.response;
    const items = await listGuestViolations(await getAccessibleLocationIds(), 200);
    return NextResponse.json({ ok: true, items });
  }
  const guard = await requireLocationAdminApi({ locationSlug: slug });
  if (!guard.ok) return guard.response;
  if (!guard.location) return NextResponse.json({ error: "Location not found" }, { status: 404 });
  const items = await listGuestViolations(guard.location.id);
  return NextResponse.json({ ok: true, items });
}

export async function POST(req: NextRequest) {
  const guard = await requireAdminApi();
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (String(body.action ?? "") === "review-all") {
    const slug = typeof body.locationSlug === "string" ? body.locationSlug.trim() : "";
    if (!slug) return NextResponse.json({ ok: true, reviewed: await reviewAllGuestViolations(await getAccessibleLocationIds(), guard.admin.id) });
    const one = await requireLocationAdminApi({ locationSlug: slug });
    if (!one.ok) return one.response;
    if (!one.location) return NextResponse.json({ error: "Location not found" }, { status: 404 });
    return NextResponse.json({ ok: true, reviewed: await reviewAllGuestViolations([one.location.id], guard.admin.id) });
  }
  const id = String(body.id ?? "");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  const v = await getPrisma().guestViolation.findUnique({ where: { id }, select: { locationId: true } });
  if (!v) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const loc = await requireLocationAdminApi({ locationId: v.locationId });
  if (!loc.ok) return loc.response;
  if (String(body.action ?? "") !== "review") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 2000) || null : null;
  return NextResponse.json(await reviewGuestViolation(id, guard.admin.id, notes));
}
