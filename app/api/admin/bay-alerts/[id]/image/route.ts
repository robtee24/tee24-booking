// GET /api/admin/bay-alerts/[id]/image
// The screenshot of GSPro a too-many-players alert was raised from (kiosk 1.5.6+).
// Only for an admin who can manage the alert's location.
import { NextResponse } from "next/server";
import { requireAdminApi, requireLocationAdminApi } from "@/lib/api-auth";
import { getGuestViolationImage } from "@/services/bay-players.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  // Signed in first: nothing is looked up for anyone else.
  const admin = await requireAdminApi();
  if (!admin.ok) return admin.response;

  const { id } = await ctx.params;
  const found = await getGuestViolationImage(id);
  if (!found) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const guard = await requireLocationAdminApi({ locationId: found.locationId });
  if (!guard.ok) return guard.response;
  if (!found.image) return NextResponse.json({ error: "No screenshot came with this alert" }, { status: 404 });

  return new NextResponse(new Uint8Array(found.image.data), {
    headers: {
      // Stored only after its first bytes were checked to be a JPEG or a PNG (lib/guest-violation-evidence.ts).
      "Content-Type": found.image.mimeType === "image/png" ? "image/png" : "image/jpeg",
      "Content-Length": String(found.image.data.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // The picture of an alert never changes; keep it in this admin's browser only.
      "Cache-Control": "private, max-age=86400, immutable",
    },
  });
}
