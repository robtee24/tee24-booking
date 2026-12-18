// app/admin/locations/[slug]/sales/gift-certificates/page.tsx
import { GiftCertificatesScreen } from "@/components/admin/sales/GiftCertificatesScreen";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <GiftCertificatesScreen slug={decodeURIComponent(slug)} />;
}
