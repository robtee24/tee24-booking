import { NextRequest, NextResponse } from "next/server";
import { normalizeAudienceInput, queueOrgBroadcast } from "@/services/org-messaging.service";
import { sendDueScheduledMessages } from "@/services/marketing.service";
import { keepAlive } from "@/lib/background";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";
// Long enough to queue the list and then send the first batch before the function is stopped.
export const maxDuration = 300;
/** How long the first batch may keep sending after the answer has gone back to the browser. */
const FIRST_BATCH_BUDGET_MS = 200_000;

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
    // Start sending now rather than waiting for the next five-minute run (which then carries on with the rest).
    // Not for a scheduled send: its messages are not due yet.
    if (new Date(result.startsAt).getTime() <= Date.now()) {
      void keepAlive(sendDueScheduledMessages(new Date(), { budgetMs: FIRST_BATCH_BUDGET_MS }).catch((err) => console.error("[org-messaging] first batch failed; the five-minute run will send it", err)));
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return apiError(e);
  }
}
