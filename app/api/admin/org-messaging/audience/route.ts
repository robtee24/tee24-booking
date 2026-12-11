import { NextRequest, NextResponse } from "next/server";
import { buildOrgAudience, normalizeAudienceInput } from "@/services/org-messaging.service";
import { apiError, guardOrgMessaging, readJson } from "../_shared";

export const dynamic = "force-dynamic";

/** POST { locationIds, groups, tiers, windowDays, includeFrozen, channel, excludeIds } → the list and its counts. Sends nothing. */
export async function POST(req: NextRequest) {
  const g = await guardOrgMessaging();
  if (!g.ok) return g.response;
  try {
    const input = normalizeAudienceInput(await readJson(req), g.access.locationIds);
    return NextResponse.json(await buildOrgAudience(input));
  } catch (e) {
    return apiError(e);
  }
}
