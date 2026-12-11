// Guard for the organization messaging API routes.
import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError } from "@/lib/permissions";
import { resolveOrgMessagingAccess, type OrgMessagingAccess } from "@/lib/org-messaging-access";

export type OrgMessagingGuard = { ok: true; access: OrgMessagingAccess } | { ok: false; response: NextResponse };

export async function guardOrgMessaging(): Promise<OrgMessagingGuard> {
  const access = await resolveOrgMessagingAccess();
  if (!access) return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (access.locationIds.length === 0) return { ok: false, response: NextResponse.json({ error: "You don't have permission to send bulk messages." }, { status: 403 }) };
  return { ok: true, access };
}

export function apiError(e: unknown, status = 400) {
  const msg = e instanceof Error ? e.message : String(e);
  return NextResponse.json({ error: msg }, { status: e instanceof ForbiddenError ? 403 : status });
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
