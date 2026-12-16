// POST /api/portal/finish-setup { firstName, lastName, email, dob, gender, photoDataUrl?, signatures[], guardian? }
// A family member added with only their mobile number fills in their own details. That bills the
// account holder for the rest of the current period and starts the membership (family-invite.service).
import { NextRequest, NextResponse } from "next/server";
import { getCurrentMember, getMemberSession } from "@/lib/member-session";
import { FamilyAddonError } from "@/services/family-addon.service";
import { completeFamilySetup, FamilyInviteError } from "@/services/family-invite.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const member = await getCurrentMember();
  if (!member) return NextResponse.json({ ok: false, error: "Please sign in again." }, { status: 401 });
  const session = await getMemberSession();
  if (session?.role === "IMPERSONATED") return NextResponse.json({ ok: false, error: "Changes are disabled while staff are viewing this account" }, { status: 403 });
  try {
    const body = await req.json().catch(() => ({}));
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
    const result = await completeFamilySetup(member.id, body, { ip, userAgent: req.headers.get("user-agent") });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    if (err instanceof FamilyInviteError || err instanceof FamilyAddonError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    console.error("[portal/finish-setup]", err);
    return NextResponse.json({ ok: false, error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
