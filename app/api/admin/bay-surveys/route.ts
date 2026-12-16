// Notifications -> Surveys: what groups reported about their bay at the kiosk.
//
// GET  /api/admin/bay-surveys                              → { items, stats }   (every location the admin can manage)
// POST { id, action: 'handle', note? } | { id, action: 'reopen' }
import { NextResponse, type NextRequest } from "next/server";
import { getPrisma } from "@/lib/db";
import { getAccessibleLocationIds } from "@/lib/access";
import { requireAdminApi, requireLocationAdminApi } from "@/lib/api-auth";
import { baySurveyStats, listBaySurveys, setBaySurveyHandled } from "@/services/bay-check.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireAdminApi();
  if (!guard.ok) return guard.response;
  const ids = await getAccessibleLocationIds();
  const [items, stats] = await Promise.all([listBaySurveys(ids), baySurveyStats(ids)]);
  return NextResponse.json({ ok: true, items, stats });
}

export async function POST(req: NextRequest) {
  const guard = await requireAdminApi();
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(body.id ?? "");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  const report = await getPrisma().bayCheckReport.findUnique({ where: { id }, select: { locationId: true } });
  if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const loc = await requireLocationAdminApi({ locationId: report.locationId });
  if (!loc.ok) return loc.response;

  const action = String(body.action ?? "");
  if (action !== "handle" && action !== "reopen") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) || null : null;
  return NextResponse.json(await setBaySurveyHandled(id, { handled: action === "handle", adminId: guard.admin.id, note }));
}
