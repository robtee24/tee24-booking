// POST /api/unsubscribe/:token — turn marketing email off (or back on) from the link in an email.
//
// No login: the token is signed for one person and can do nothing else. Mail apps that show their own
// "Unsubscribe" button post here directly (List-Unsubscribe-Post), which is why a plain POST with any
// body unsubscribes. Only POST changes anything, so a mail scanner that merely opens links does not.
import { NextRequest, NextResponse } from "next/server";
import { verifyUnsubscribeToken } from "@/lib/unsubscribe-link";
import { setEmailMarketing } from "@/services/unsubscribe.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const { token } = await ctx.params;
  const memberId = verifyUnsubscribeToken(decodeURIComponent(token));
  if (!memberId) return NextResponse.json({ error: "This link isn't valid." }, { status: 400 });
  let resubscribe = false;
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    const body = (await req.json().catch(() => null)) as { resubscribe?: unknown } | null;
    resubscribe = body?.resubscribe === true;
  }
  const res = await setEmailMarketing(memberId, resubscribe);
  if (!res.ok) return NextResponse.json({ error: "We couldn't find that address." }, { status: 404 });
  return NextResponse.json({ ok: true, subscribed: resubscribe });
}
