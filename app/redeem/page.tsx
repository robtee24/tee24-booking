/**
 * /redeem — the short address printed on a gift certificate.
 * Sends the recipient to their club's signup form, opened ready to redeem.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getPrisma } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Redeem a gift | Tee24 Indoor Golf" };

export default async function RedeemPage() {
  const forms = await getPrisma().signupForm.findMany({
    where: { active: true, location: { disabled: false } },
    orderBy: { createdAt: "asc" },
    select: { slug: true, location: { select: { id: true, name: true, city: true } } },
  });
  // One form per club: the one that club's certificates point at.
  const clubs = forms.filter((f, i) => f.location && forms.findIndex((x) => x.location?.id === f.location!.id) === i);
  if (clubs.length === 1) redirect(`/signup/${encodeURIComponent(clubs[0]!.slug)}?gift=1`);

  return (
    <div className="min-h-screen bg-apple-bg py-10">
      <div className="mx-auto max-w-md px-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" className="mb-5 h-16 w-auto" />
        <h1 className="text-apple-3xl font-semibold tracking-tight text-apple-text">Redeem your gift</h1>
        <p className="mt-2 text-apple-base text-apple-text-secondary">Which club is your gift certificate for? It&apos;s printed under the Tee24 logo.</p>
        <div className="mt-6 space-y-3">
          {clubs.length === 0 && <p className="text-apple-sm text-apple-text-secondary">Gifts can&apos;t be redeemed online right now. Please call us.</p>}
          {clubs.map((c) => (
            <a key={c.slug} href={`/signup/${encodeURIComponent(c.slug)}?gift=1`} className="block rounded-apple border border-apple-border bg-white p-4 transition-colors hover:border-apple-blue/40">
              <span className="block text-apple-base font-semibold text-apple-text">{c.location!.name}</span>
              {c.location!.city && <span className="mt-0.5 block text-apple-sm text-apple-text-tertiary">{c.location!.city}</span>}
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
