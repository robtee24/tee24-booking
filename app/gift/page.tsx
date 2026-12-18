/**
 * Public gift page: /gift
 *
 * Buy a membership (for a number of months) or a day pass for someone else. The
 * buyer gets a certificate to print; the recipient redeems it by signing up with
 * the mobile number it was bought for. ?club=<slug> opens on that club.
 */
import type { Metadata } from "next";
import { getGiftCatalog } from "@/services/gift.service";
import { GiftClient } from "./GiftClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Give the gift of golf | Tee24 Indoor Golf",
  description: "Give a Tee24 membership or day pass. Pay once, print the certificate, and they redeem it with their mobile number.",
};

export default async function GiftPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const catalog = await getGiftCatalog();
  const club = typeof sp.club === "string" ? sp.club.trim().toLowerCase() : "";
  return <GiftClient catalog={catalog} initialClub={catalog.locations.some((l) => l.slug === club) ? club : null} />;
}
