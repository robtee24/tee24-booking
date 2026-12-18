// app/admin/locations/[slug]/sales/gift-certificates/page.tsx
import { GiftCertificatesScreen } from "@/components/admin/sales/GiftCertificatesScreen";

export const dynamic = "force-dynamic";

export default async function Page({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string | string[] }> }) {
  const [{ slug }, { q }] = await Promise.all([params, searchParams]);
  // The members list links here with ?q=GC-1042 to open on one certificate.
  return <GiftCertificatesScreen slug={decodeURIComponent(slug)} initialSearch={typeof q === "string" ? q : ""} />;
}
