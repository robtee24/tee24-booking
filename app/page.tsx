// app/page.tsx
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, CalendarDays, Clock, Flag, MapPin, Navigation, Phone } from "lucide-react";
import { getPrisma } from "@/lib/db";

export const dynamic = "force-dynamic"; // always SSR

export const metadata: Metadata = {
  title: "Reserve a bay · Tee24 Indoor Golf",
  description: "Choose your Tee24 club and reserve a simulator bay.",
};

type Club = {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  street: string | null;
  cityLine: string | null;
  open24Hours: boolean;
  singleBays: number;
  groupBays: number;
};

async function loadClubs(): Promise<Club[] | null> {
  try {
    const rows = await getPrisma().location.findMany({
      where: { disabled: false },
      orderBy: { name: "asc" },
      select: {
        id: true, name: true, slug: true, phone: true, open24Hours: true,
        addressLine1: true, addressLine2: true, city: true, state: true, zip: true,
        bays: { where: { disabled: false }, select: { kind: true } },
      },
    });
    return rows.map((l) => ({
      id: l.id,
      name: l.name,
      slug: l.slug,
      phone: l.phone,
      street: [l.addressLine1, l.addressLine2].filter(Boolean).join(", ") || null,
      cityLine: [[l.city, l.state].filter(Boolean).join(", "), l.zip].filter(Boolean).join(" ") || null,
      open24Hours: l.open24Hours,
      singleBays: l.bays.filter((b) => b.kind === "SINGLE").length,
      groupBays: l.bays.filter((b) => b.kind === "GROUP").length,
    }));
  } catch {
    return null;
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function bayLine(club: Club): string | null {
  const parts = [club.singleBays ? plural(club.singleBays, "single bay") : null, club.groupBays ? plural(club.groupBays, "group bay") : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function Fact({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-apple-sm text-apple-text-secondary">
      <span className="mt-0.5 shrink-0 text-brand-600">{icon}</span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}

function ClubCard({ club, staging }: { club: Club; staging: boolean }) {
  const bookHref = `/book/${club.slug}${staging ? "?staging=1" : ""}`;
  const address = [club.street, club.cityLine].filter(Boolean).join(", ");
  const bays = bayLine(club);
  const quiet = "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-apple-xs font-medium text-apple-text-secondary transition-colors hover:bg-apple-fill-secondary hover:text-apple-text";

  return (
    <li className="flex flex-col rounded-2xl border border-apple-border bg-white p-5 shadow-apple transition-shadow duration-200 hover:shadow-apple-md sm:p-6">
      <h2 className="text-apple-xl font-semibold tracking-tight text-apple-text">{club.name}</h2>

      <ul className="mt-3 flex-1 space-y-2">
        {address && (
          <Fact icon={<MapPin className="h-4 w-4" />}>
            {club.street && <span className="block">{club.street}</span>}
            {club.cityLine && <span className="block">{club.cityLine}</span>}
          </Fact>
        )}
        {club.open24Hours && <Fact icon={<Clock className="h-4 w-4" />}>Open 24 hours, every day</Fact>}
        {bays && <Fact icon={<Flag className="h-4 w-4" />}>{bays}</Fact>}
        {club.phone && (
          <Fact icon={<Phone className="h-4 w-4" />}>
            <a href={`tel:${club.phone.replace(/[^\d+]/g, "")}`} className="hover:text-apple-text hover:underline">{club.phone}</a>
          </Fact>
        )}
      </ul>

      <Link href={bookHref} className="btn-primary mt-5 w-full gap-2 !py-3 !text-base">
        Reserve a bay
        <ArrowRight className="h-4 w-4" />
      </Link>

      <div className="-mx-1 mt-3 flex flex-wrap items-center justify-center gap-x-1 gap-y-1">
        <Link href={`/schedule?slug=${encodeURIComponent(club.slug)}`} className={quiet}>
          <CalendarDays className="h-3.5 w-3.5" />
          Today&apos;s schedule
        </Link>
        {address && (
          <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${club.name}, ${address}`)}`} target="_blank" rel="noopener noreferrer" className={quiet}>
            <Navigation className="h-3.5 w-3.5" />
            Directions
          </a>
        )}
      </div>
    </li>
  );
}

/**
 * Club picker: the front door of the reservation site. `?staging=1` is carried
 * through to the booking page (previews a signup form that isn't published yet).
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ staging?: string }> }) {
  const staging = (await searchParams).staging === "1";
  const clubs = await loadClubs();

  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-50/70 via-apple-bg to-apple-bg pb-16">
      <header className="border-b border-apple-border/70 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center px-4 py-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" className="h-9 w-auto" />
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pt-10 sm:pt-14">
        <p className="text-apple-xs font-semibold uppercase tracking-wider text-brand-700">Reserve a bay</p>
        <h1 className="mt-2 text-apple-3xl font-semibold tracking-tight text-apple-text">Where would you like to play?</h1>

        {clubs && clubs.length > 0 ? (
          <>
            <p className="mt-2 text-apple-base text-apple-text-secondary">Choose your club to see open times.</p>
            <ul className={`mt-8 grid gap-4 ${clubs.length > 1 ? "sm:grid-cols-2" : ""}`}>
              {clubs.map((club) => <ClubCard key={club.id} club={club} staging={staging} />)}
            </ul>
            <p className="mt-8 text-center text-apple-sm text-apple-text-tertiary">Members and guests book here. We&apos;ll look you up by mobile number on the next screen.</p>
          </>
        ) : (
          <div className="mt-8 rounded-2xl border border-apple-border bg-white p-6 text-apple-base text-apple-text-secondary shadow-apple">
            {clubs ? "Online reservations aren't open at any club right now. Please check back soon." : "We couldn't load our clubs just now. Please refresh the page in a moment."}
          </div>
        )}
      </main>
    </div>
  );
}
