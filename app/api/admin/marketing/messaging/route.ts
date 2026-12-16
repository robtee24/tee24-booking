import { NextRequest, NextResponse } from "next/server";
import { apiError, guardMarketing, readJson } from "../_shared";
import { sendBulk, computeAudience, audienceChannelPreview } from "@/services/marketing.service";

export const dynamic = "force-dynamic";
// Sends for up to 45 seconds while the browser waits (the rest is queued), plus time to build the list.
export const maxDuration = 120;

/** GET ?slug=&audience=<json> computes the audience size without sending. */
export async function GET(req: NextRequest) {
  const g = await guardMarketing(req, ["marketing.send-bulk", "member.bulk-message"]);
  if (!g.ok) return g.response;

  const audienceJson = req.nextUrl.searchParams.get("audience");
  if (!audienceJson) return NextResponse.json({ error: "audience required" }, { status: 400 });

  try {
    const filter = JSON.parse(audienceJson);
    filter.locationId = g.location.id; // never let the client widen scope
    const ids = await computeAudience(filter);
    const channels = filter.channel === "PUSH" ? await audienceChannelPreview(ids) : undefined;
    return NextResponse.json({ size: ids.length, sampleMemberId: ids[0] ?? null, channels });
  } catch (e) {
    return apiError(e);
  }
}

/** POST ?slug= { audience, channel, templateId?, subject?, body?, attachmentUrls?, scheduledFor?, saveAsTemplateName? } */
export async function POST(req: NextRequest) {
  const body = await readJson(req);
  const g = await guardMarketing(req, ["marketing.send-bulk", "member.bulk-message"], { body });
  if (!g.ok) return g.response;

  if (!body.audience || !body.channel) {
    return NextResponse.json({ error: "audience and channel required" }, { status: 400 });
  }
  if (!body.templateId && !body.body) return NextResponse.json({ error: "body or templateId required" }, { status: 400 });

  try {
    const result = await sendBulk({
      audience: { ...body.audience, locationId: g.location.id },
      channel: body.channel,
      templateId: body.templateId || undefined,
      subject: body.subject,
      body: body.body,
      attachmentUrls: Array.isArray(body.attachmentUrls) ? body.attachmentUrls : undefined,
      scheduledFor: body.scheduledFor ? new Date(body.scheduledFor) : undefined,
      saveAsTemplateName: body.saveAsTemplateName || undefined,
      organizationId: g.location.organizationId,
      actorId: g.admin.id,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return apiError(e);
  }
}
