// GET /api/admin/gift-certificates?locationSlug= — gift certificates bought for this club (newest first).
import { NextResponse, type NextRequest } from "next/server";
import { listGiftCertificates } from "@/services/gift.service";
import { guardPos, posErrorResponse } from "../sales/_lib";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const g = await guardPos(req);
  if (!g.ok) return g.response;
  try {
    return NextResponse.json({ giftCertificates: await listGiftCertificates(g.location.id) });
  } catch (e) {
    return posErrorResponse(e);
  }
}
