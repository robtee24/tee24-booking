import { NextRequest, NextResponse } from "next/server";
import { appStoreUrlFor } from "@/lib/system-templates";

export const dynamic = "force-dynamic";

/**
 * GET /app
 * One link to the Tee24 app that works on any phone, short enough for a text
 * message ({app_url} in the welcome text): an Android phone is sent to Google
 * Play, everything else to the App Store.
 */
export function GET(req: NextRequest) {
  const res = NextResponse.redirect(appStoreUrlFor(req.headers.get("user-agent")), { status: 302 });
  // The answer depends on the phone asking, so nothing in between may reuse it for the next one.
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Vary", "User-Agent");
  return res;
}
