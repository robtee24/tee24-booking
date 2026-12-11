// /api/portal/membership/cancel — the member cancellation flow.
//   GET  → { flow }: reasons to pick from, and the stay-with-us offer when there is one
//   POST { action: "accept-offer", reason, details? } → move to the offered plan at the next renewal
//   POST { action: "cancel", reason, details? }       → send the cancellation request to the team
// A reason is always required. See services/retention-offer.service.ts.
import { NextRequest, NextResponse } from "next/server";
import { getCurrentMember, getMemberSession } from "@/lib/member-session";
import { CancelReasonError, parseMemberCancelReason } from "@/lib/cancellation";
import { PortalError } from "@/services/portal.service";
import { acceptCancelOffer, getCancelFlow, requestCancellation } from "@/services/retention-offer.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(err: unknown) {
  if (err instanceof PortalError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
  if (err instanceof CancelReasonError) return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  console.error("[portal/membership/cancel]", err);
  return NextResponse.json({ ok: false, error: "Server error" }, { status: 500 });
}

export async function GET() {
  const member = await getCurrentMember();
  if (!member) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, flow: await getCancelFlow(member.id) });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest) {
  const member = await getCurrentMember();
  if (!member) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const session = await getMemberSession();
  if (session?.role === "IMPERSONATED") return NextResponse.json({ error: "Requests are disabled while impersonating" }, { status: 403 });
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    if (action === "accept-offer") {
      const reason = parseMemberCancelReason(body.reason, body.details);
      return NextResponse.json({ ok: true, offer: await acceptCancelOffer(member.id, { reason }) });
    }
    if (action === "cancel") {
      return NextResponse.json({ ok: true, ...(await requestCancellation(member.id, { reason: body.reason, details: body.details })) });
    }
    return NextResponse.json({ ok: false, error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return fail(err);
  }
}
