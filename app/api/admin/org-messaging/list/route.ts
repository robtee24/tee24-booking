import { NextRequest, NextResponse } from "next/server";
import { searchMessageList, setMessageList } from "@/services/message-list.service";
import type { MessageChannel } from "@/lib/message-consent";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";

/** GET ?q=&removed=1 → people matching a search, or everyone who has been taken off texts or email. */
export async function GET(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const sp = req.nextUrl.searchParams;
    return NextResponse.json(await searchMessageList({ locationIds: g.access.locationIds, q: sp.get("q") ?? "", removedOnly: sp.get("removed") === "1", limit: sp.get("removed") === "1" ? 500 : 100 }));
  } catch (e) {
    return apiError(e);
  }
}

/** POST { memberIds, channels: ("SMS" | "EMAIL")[], action: "remove" | "restore" } → take people off the list, or add them back. */
export async function POST(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const body = await readJson(req);
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    if (body.action !== "remove" && body.action !== "restore") return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    const res = await setMessageList({
      memberIds: list(body.memberIds),
      allowedLocationIds: g.access.locationIds,
      channels: list(body.channels).filter((c): c is MessageChannel => c === "SMS" || c === "EMAIL"),
      onList: body.action === "restore",
      adminId: g.access.admin.id,
    });
    return NextResponse.json(res);
  } catch (e) {
    return apiError(e);
  }
}
