// app/admin/locations/[slug]/members/gift-certificates/page.tsx
import { GiftCertificatesScreen } from "@/components/admin/sales/GiftCertificatesScreen";

export const dynamic = "force-dynamic";

// The same screen as Sales > Gift certificates, reachable from the Members menu too:
// it answers "who bought a gift, who is it for, and have they redeemed it yet".
export default async function Page({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string | string[] }> }) {
  const [{ slug }, { q }] = await Promise.all([params, searchParams]);
  // The members list links here with ?q=GC-1042 to open on one certificate.
  return <GiftCertificatesScreen slug={decodeURIComponent(slug)} initialSearch={typeof q === "string" ? q : ""} />;
}
