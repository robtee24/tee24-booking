import { NextRequest, NextResponse } from "next/server";
import { normalizeAudienceInput, queueOrgBroadcast } from "@/services/org-messaging.service";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST { audience, subject, body, scheduledFor?, expected } → queues one message per person on the list.
 * `expected` is the number the admin saw on screen; if the list has changed by more than a few people since,
 * nothing is queued and the admin is asked to look again.
 */
export async function POST(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const body = await readJson(req);
    const audience = normalizeAudienceInput(body.audience, g.access.locationIds);
    if (audience.locationIds.length === 0) return NextResponse.json({ error: "Pick at least one location." }, { status: 400 });
    if (audience.groups.length === 0) return NextResponse.json({ error: "Pick who to send to." }, { status: 400 });
    const scheduledFor = typeof body.scheduledFor === "string" && body.scheduledFor ? new Date(body.scheduledFor) : null;
    if (scheduledFor && Number.isNaN(scheduledFor.getTime())) return NextResponse.json({ error: "That send time is not a valid date." }, { status: 400 });

    const result = await queueOrgBroadcast({
      audience,
      subject: typeof body.subject === "string" ? body.subject : null,
      body: typeof body.body === "string" ? body.body.slice(0, 100_000) : "",
      scheduledFor,
      actorId: g.access.admin.id,
      organizationId: g.access.organizationId,
      expected: typeof body.expected === "number" ? body.expected : null,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return apiError(e);
  }
}
