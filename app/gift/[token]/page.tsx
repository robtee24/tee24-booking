/**
 * /gift/[token] — the buyer's page for a gift they bought: the certificate to
 * download or print, and how the recipient redeems it. The token in the address
 * is the long random one issued at purchase, so only the buyer has it.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Download, Printer } from "lucide-react";
import { Money } from "@/components/ui";
import { formatUsPhone, giftProductName, giftSummary } from "@/lib/gift";
import { getGiftView } from "@/services/gift.service";
import { CertificatePreview } from "./CertificatePreview";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your gift certificate | Tee24 Indoor Golf", robots: { index: false, follow: false } };

const longDate = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

export default async function GiftConfirmationPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await params;
  const sp = await searchParams;
  const gift = token && token.length >= 20 ? await getGiftView(token) : null;
  if (!gift) notFound();

  const pdf = `/gift/${encodeURIComponent(gift.token)}/certificate`;
  const valid = gift.status === "PAID";
  const firstName = gift.recipientName.split(" ")[0] || gift.recipientName;
  const steps = [
    <>Go to <a href={gift.redeemUrl} className="font-medium text-apple-blue hover:underline">{gift.redeemShortUrl}</a>, or scan the code on the certificate.</>,
    <>Enter the mobile number the gift is for, <span className="font-medium">{formatUsPhone(gift.recipientPhone)}</span>, and the code we text to it.</>,
    <>Fill in their details and sign the waiver. Nothing to pay and no card needed.{gift.discountIdRequired ? " Because you chose a discounted rate for them, they'll be asked to upload a photo of the ID that qualifies them for it." : ""}{gift.months ? " The membership starts that day and ends by itself; it never renews. If they're already a member there's nothing to fill in: the gift's value comes off their membership payments." : " The 24 hours start then, so they should redeem it on the day they want to play."}</>,
  ];

  return (
    <div className="min-h-screen bg-apple-bg pb-12">
      <header className="bg-[#0a1a0f] text-white">
        <div className="mx-auto max-w-3xl px-4 py-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" className="mb-5 h-12 w-auto" />
          {valid ? (
            <>
              <p className="flex items-center gap-2 text-apple-sm font-medium text-[#62cb26]"><CheckCircle2 className="h-4 w-4" /> {sp.new === "1" ? "Payment received. Thank you!" : "Paid"}</p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">Your gift for {gift.recipientName} is ready</h1>
              <p className="mt-2 text-apple-base text-white/75">{giftSummary(gift)} at {gift.locationName}. We&apos;ve also emailed the certificate to {gift.buyerEmail}.</p>
            </>
          ) : (
            <>
              <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Gift certificate {gift.number}</h1>
              <p className="mt-2 text-apple-base text-white/75">
                {gift.status === "REDEEMED" ? `${gift.recipientName} has redeemed this gift. Enjoy the golf!` : "This gift certificate has been cancelled and can no longer be redeemed."}
              </p>
            </>
          )}
        </div>
      </header>

      <div className="mx-auto mt-6 max-w-3xl space-y-4 px-4">
        {valid && (
          <section className="rounded-apple border border-apple-border bg-white p-5">
            <h2 className="text-apple-lg font-semibold text-apple-text">The certificate</h2>
            <p className="mt-1 text-apple-sm text-apple-text-secondary">A full page, ready to print and wrap, or to forward as a file.</p>
            <div className="mt-4 flex flex-wrap gap-3">
              <a href={`${pdf}?download=1`} data-testid="gift-download" className="inline-flex items-center gap-2 rounded-full bg-apple-blue px-5 py-2.5 text-apple-sm font-semibold text-white hover:opacity-90">
                <Download className="h-4 w-4" /> Download the certificate
              </a>
              <a href={pdf} target="_blank" rel="noopener" className="inline-flex items-center gap-2 rounded-full border border-apple-border bg-white px-5 py-2.5 text-apple-sm font-semibold text-apple-text hover:bg-apple-fill-secondary">
                <Printer className="h-4 w-4" /> Open to print
              </a>
            </div>
            <CertificatePreview src={pdf} title={`Gift certificate ${gift.number}`} />
          </section>
        )}

        {valid && (
          <section className="rounded-apple border border-apple-border bg-white p-5">
            <h2 className="text-apple-lg font-semibold text-apple-text">How {firstName} redeems it</h2>
            <ol className="mt-3 space-y-3 text-apple-sm text-apple-text">
              {steps.map((step, i) => (
                <li key={i} className="flex gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#62cb26] text-apple-xs font-semibold text-white">{i + 1}</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            {gift.expiresAt && <p className="mt-4 text-apple-xs text-apple-text-tertiary">Redeem by {longDate(gift.expiresAt)}. Wrong mobile number? Call us{gift.locationPhone ? ` at ${gift.locationPhone}` : ""} and we&apos;ll correct it.</p>}
          </section>
        )}

        <section className="rounded-apple border border-apple-border bg-white p-5">
          <h2 className="text-apple-lg font-semibold text-apple-text">Receipt</h2>
          <dl className="mt-3 space-y-1.5 text-apple-sm">
            <Row label={`${giftProductName(gift)}${gift.months ? `, ${gift.months === 12 ? "1 year" : `${gift.months} month${gift.months === 1 ? "" : "s"}`}` : ""}`} value={<Money cents={gift.subtotalCents + gift.discountCents} />} />
            {gift.discountCents > 0 && <Row label={gift.discountName ?? "Discount"} value={<span className="text-apple-green">−<Money cents={gift.discountCents} /></span>} />}
            {gift.taxCents > 0 && <Row label="Sales tax" value={<Money cents={gift.taxCents} />} />}
            {gift.surchargeCents > 0 && <Row label="Card surcharge" value={<Money cents={gift.surchargeCents} />} />}
            <div className="my-1 border-t border-apple-divider" />
            <Row label="Paid" value={<span className="font-semibold"><Money cents={gift.totalCents} /></span>} />
          </dl>
          <p className="mt-3 text-apple-xs text-apple-text-tertiary">Certificate {gift.number} · {longDate(gift.purchasedAt)} · {gift.locationName} · from {gift.buyerName}</p>
        </section>

        <p className="text-center text-apple-sm"><Link href="/gift" className="font-medium text-apple-blue hover:underline">Give another gift</Link></p>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-apple-text-secondary">{label}</dt>
      <dd className="shrink-0 text-right font-medium text-apple-text">{value}</dd>
    </div>
  );
}
