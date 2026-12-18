// GET /gift/[token]/certificate — the gift certificate as a PDF.
//
// The token is the long random one issued when the gift was bought; only the buyer
// (and whoever they pass the link to) has it. Add ?download=1 to save rather than view.
//
// It lives beside the confirmation page rather than under /api so that page can show
// it in a frame (everything under /api refuses to be framed).
import { NextRequest, NextResponse } from "next/server";
import { renderGiftCertificatePdf } from "@/lib/gift-certificate-pdf";
import { getGiftView } from "@/services/gift.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const gift = token && token.length >= 20 ? await getGiftView(token) : null;
  if (!gift) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (gift.status === "REFUNDED" || gift.status === "VOID") return NextResponse.json({ error: "This gift certificate is no longer valid." }, { status: 410 });
  const pdf = await renderGiftCertificatePdf(gift);
  const disposition = req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposition}; filename="Tee24-gift-certificate-${gift.number}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
