import { NextRequest, NextResponse } from "next/server";
import { sendOrgTest } from "@/services/org-messaging.service";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";

/** POST { channel, subject, body, sampleMemberId } → sends the message to the signed-in admin only. */
export async function POST(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const body = await readJson(req);
    const text = typeof body.body === "string" ? body.body.trim() : "";
    if (!text) return NextResponse.json({ error: "Write a message first." }, { status: 400 });
    const res = await sendOrgTest({
      channel: body.channel === "SMS" ? "SMS" : "EMAIL",
      subject: typeof body.subject === "string" ? body.subject : null,
      body: text.slice(0, 100_000),
      sampleMemberId: typeof body.sampleMemberId === "string" ? body.sampleMemberId : null,
      adminEmail: g.access.admin.email,
      adminPhone: g.access.admin.phone,
      organizationId: g.access.organizationId,
      allowedLocationIds: g.access.locationIds,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  } catch (e) {
    return apiError(e);
  }
}
