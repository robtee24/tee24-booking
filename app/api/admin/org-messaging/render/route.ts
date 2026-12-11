import { NextRequest, NextResponse } from "next/server";
import { renderForMember } from "@/services/org-messaging.service";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";

/** POST { channel, subject, body, memberId } → the message with the merge fields filled in for that person. Sends nothing. */
export async function POST(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const body = await readJson(req);
    const rendered = await renderForMember({
      channel: body.channel === "SMS" ? "SMS" : "EMAIL",
      subject: typeof body.subject === "string" ? body.subject : null,
      body: typeof body.body === "string" ? body.body.slice(0, 100_000) : "",
      memberId: typeof body.memberId === "string" ? body.memberId : null,
      allowedLocationIds: g.access.locationIds,
    });
    return NextResponse.json(rendered);
  } catch (e) {
    return apiError(e);
  }
}
