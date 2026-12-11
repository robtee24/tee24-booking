import { NextRequest, NextResponse } from "next/server";
import { cancelOrgBroadcast, listOrgBroadcasts } from "@/services/org-messaging.service";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";

/** GET → the latest organization broadcasts and how far each has got. */
export async function GET() {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    return NextResponse.json({ items: await listOrgBroadcasts({ locationIds: g.access.locationIds }) });
  } catch (e) {
    return apiError(e);
  }
}

/** POST { batchAt, action: "stop" } → removes the messages of that broadcast that have not gone out yet. */
export async function POST(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const body = await readJson(req);
    if (body.action !== "stop" || typeof body.batchAt !== "string") return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    // Only a broadcast this admin can see (every location in it is one of theirs) can be stopped.
    const visible = await listOrgBroadcasts({ locationIds: g.access.locationIds, take: 50 });
    if (!visible.some((b) => b.batchAt === body.batchAt)) return NextResponse.json({ error: "Broadcast not found." }, { status: 404 });
    const stopped = await cancelOrgBroadcast({ batchAt: body.batchAt, actorId: g.access.admin.id, organizationId: g.access.organizationId });
    return NextResponse.json({ ok: true, stopped });
  } catch (e) {
    return apiError(e);
  }
}
