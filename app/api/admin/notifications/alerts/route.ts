// GET /api/admin/notifications/alerts → { ok, alerts: { general, surveys, cancellations, unauthorizedPlayers } }
//
// What is waiting on each page under Notifications, for the admin asking. The
// menu asks every minute, so a new alert shows up without reloading the page.
import { NextResponse } from "next/server";
import { getAccessibleLocationIds } from "@/lib/access";
import { requireAdminApi } from "@/lib/api-auth";
import { getAdminAlertCounts } from "@/services/admin-alerts.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireAdminApi();
  if (!guard.ok) return guard.response;
  const alerts = await getAdminAlertCounts({ id: guard.admin.id, role: guard.admin.role }, await getAccessibleLocationIds());
  return NextResponse.json({ ok: true, alerts }, { headers: { "Cache-Control": "no-store" } });
}
