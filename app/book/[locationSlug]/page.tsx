// app/book/[locationSlug]/page.tsx
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { getSquarePublicConfig } from "@/lib/square";
import { bookingSignupForm } from "@/services/web-booking.service";
import { loadSignupProps, type SignupSearchParams } from "@/app/signup/[formSlug]/SignupPage";
import { BookingWizard } from "@/components/book/BookingWizard";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ locationSlug: string }>; searchParams: Promise<SignupSearchParams> };

async function loadLocation(slug: string) {
  return getPrisma().location.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, timezone: true, disabled: true, phone: true, addressLine1: true, city: true, state: true, zip: true },
  });
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locationSlug } = await params;
  const location = await loadLocation(locationSlug);
  return { title: location ? `Reserve a bay · ${location.name}` : "Reserve a bay" };
}

/**
 * Public reservation page. `?staging=1` previews the flow with a signup form
 * that hasn't been published yet (same idea as /signup-staging).
 */
export default async function BookPage({ params, searchParams }: Props) {
  const { locationSlug } = await params;
  const sp = await searchParams;
  const staging = sp.staging === "1";

  const location = await loadLocation(locationSlug);
  if (!location || location.disabled) notFound();

  const [square, form] = await Promise.all([getSquarePublicConfig(location.id), bookingSignupForm(location, { staging })]);
  // New guests finish this club's signup form inside the flow.
  const signup = form ? await loadSignupProps({ formSlug: form.slug, sp: {}, staging }) : null;

  const address = [location.addressLine1, [location.city, location.state].filter(Boolean).join(", "), location.zip].filter(Boolean).join(" · ") || null;

  return (
    <BookingWizard
      location={{ slug: location.slug, name: location.name, timezone: location.timezone, phone: location.phone, address }}
      signup={signup}
      square={square}
      staging={staging}
    />
  );
}
