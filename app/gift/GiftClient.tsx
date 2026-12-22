"use client";
/**
 * The gift page: choose a club, a membership (and how many months) or a day pass,
 * guests, a discount the recipient qualifies for (first responder, senior…), who it
 * is for, then pay. The certificate is on the next page.
 *
 * Prices shown here are a preview; /api/gift works the charge out again from the
 * club's own prices.
 */
import React, { useMemo, useState } from "react";
import { BadgePercent, Check, Gift, Printer, Smartphone, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { Card, CardHeader, Input, Money, Textarea } from "@/components/ui";
import { CardForm } from "@/components/payments/CardForm";
import { GIFT_VALID_YEARS, giftDiscountAmountLabel, giftDiscountCents, giftDurationLabel, giftProductName, giftSummary } from "@/lib/gift";
import type { GiftCatalog, GiftCatalogPlan } from "@/services/gift.service";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const digits = (v: string) => v.replace(/\D/g, "");

function formatPhone(v: string): string {
  const d = digits(v).replace(/^1(?=\d{10})/, "").slice(0, 10);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

function newAttemptId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

const monthsLabel = (m: number) => (m === 12 ? "1 year" : m === 1 ? "1 month" : `${m} months`);
const bps = (cents: number, rate: number) => Math.round((cents * Math.max(0, rate)) / 10_000);

export function GiftClient({ catalog, initialClub }: { catalog: GiftCatalog; initialClub: string | null }) {
  const [clubSlug, setClubSlug] = useState(initialClub ?? (catalog.locations.length === 1 ? catalog.locations[0]!.slug : ""));
  const club = catalog.locations.find((l) => l.slug === clubSlug) ?? null;
  const [planId, setPlanId] = useState("");
  const plan: GiftCatalogPlan | null = club?.plans.find((p) => p.id === planId) ?? null;
  const [months, setMonths] = useState(3);
  const [guestCount, setGuestCount] = useState(0);
  // A discount the recipient qualifies for. It only counts while the chosen club and plan offer it.
  const [discountId, setDiscountId] = useState("");
  const discounts = useMemo(() => (club && plan ? club.discounts.filter((d) => d.planIds.length === 0 || d.planIds.includes(plan.id)) : []), [club, plan]);
  const discount = discounts.find((d) => d.id === discountId) ?? null;
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [message, setMessage] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);
  const router = useRouter();
  // Names this checkout attempt: sending it again can never charge the card twice.
  const attemptId = React.useRef(newAttemptId());

  function chooseClub(slug: string) {
    setClubSlug(slug);
    const next = catalog.locations.find((l) => l.slug === slug);
    // Keep the same gift when the other club sells it too (matched by name), otherwise start over.
    const same = next?.plans.find((p) => p.name === plan?.name);
    setPlanId(same?.id ?? "");
    setGuestCount((g) => Math.min(g, same?.maxGuests ?? 0));
  }
  function choosePlan(p: GiftCatalogPlan) {
    setPlanId(p.id);
    setGuestCount((g) => Math.min(g, p.maxGuests));
  }

  const isPass = plan?.kind === "DAY_PASS";
  const totals = useMemo(() => {
    if (!plan || !club) return null;
    const guests = guestCount > 0 ? plan.guestTotalsCents[Math.min(guestCount, plan.guestTotalsCents.length) - 1] ?? 0 : 0;
    const unit = plan.priceCents + guests;
    const quantity = plan.kind === "MEMBERSHIP" ? months : 1;
    // The discount comes off every month, as it would on the recipient's own membership.
    const eachOff = giftDiscountCents(discount, unit);
    const full = unit * quantity;
    const subtotal = (unit - eachOff) * quantity;
    const tax = bps(subtotal, club.taxRateBps);
    const surcharge = bps(subtotal + tax, club.cardSurchargeBps);
    return { unit, unitNet: unit - eachOff, guests, quantity, full, discount: eachOff * quantity, subtotal, tax, surcharge, total: subtotal + tax + surcharge };
  }, [plan, club, guestCount, months, discount]);

  const described = plan ? { planName: plan.name, productType: isPass ? "DAY_PASS" : "RECURRING", guestCount, months: isPass ? null : months } : null;

  const problem = !club
    ? "Choose a club."
    : !plan
      ? "Choose what you'd like to give."
      : recipientName.trim().length < 2
        ? "Enter the name of the person the gift is for."
        : digits(recipientPhone).length !== 10
          ? "Enter their 10-digit mobile number. They redeem the gift with it."
          : buyerName.trim().length < 2
            ? "Enter your name, so they know who the gift is from."
            : !EMAIL.test(buyerEmail.trim())
              ? "Enter your email address. We send the certificate and your receipt there."
              : null;

  async function pay(card: { sourceId: string; verificationToken: string | null }) {
    if (!club || !plan || problem) throw new Error(problem ?? "Check the details above.");
    setSubmitting(true);
    try {
      let res: Response;
      try {
        res = await fetch("/api/gift", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            attemptId: attemptId.current,
            locationSlug: club.slug,
            planId: plan.id,
            guestCount,
            months: isPass ? null : months,
            discountId: discount?.id ?? null,
            recipientName: recipientName.trim(),
            recipientPhone,
            message: message.trim() || null,
            buyerName: buyerName.trim(),
            buyerEmail: buyerEmail.trim(),
            sourceId: card.sourceId,
            verificationToken: card.verificationToken,
          }),
        });
      } catch {
        // We don't know whether the payment went through. Trying again with the same attempt is safe.
        throw new Error("We lost the connection while paying. Check your internet and press Pay again: you won't be charged twice.");
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.token) {
        // A definite "no" (declined card, a detail to fix): the next try is a new attempt.
        if (res.status === 400 || res.status === 402 || res.status === 404) attemptId.current = newAttemptId();
        throw new Error(json.error ?? "Something went wrong. Please try again.");
      }
      router.push(`/gift/${encodeURIComponent(json.token)}?new=1`);
    } finally {
      setSubmitting(false);
    }
  }

  const chip = (selected: boolean) =>
    ["rounded-apple border px-3 py-2 text-left text-apple-sm transition-colors", selected ? "border-apple-blue bg-apple-blue/5 ring-2 ring-apple-blue/30" : "border-apple-border bg-white hover:border-apple-blue/30"].join(" ");

  return (
    <div className="min-h-screen bg-apple-bg pb-12">
      <header className="bg-[#0a1a0f] text-white">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-9 sm:flex-row sm:items-center sm:justify-between sm:py-11">
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" className="mb-5 h-14 w-auto" />
            <p className="text-apple-xs font-semibold uppercase tracking-[0.2em] text-[#62cb26]">Gift certificates</p>
            <h1 className="mt-1 text-4xl font-semibold tracking-tight sm:text-5xl">Give the gift of golf</h1>
            <p className="mt-3 max-w-md text-apple-base text-white/75">A Tee24 membership or day pass, ready to print in two minutes. Indoor simulators, open 24/7, whatever the weather.</p>
          </div>
          <ul className="shrink-0 space-y-2.5 text-apple-sm text-white/85">
            <li className="flex items-center gap-2.5"><Gift className="h-4 w-4 text-[#62cb26]" /> Choose a membership or a day pass</li>
            <li className="flex items-center gap-2.5"><Printer className="h-4 w-4 text-[#62cb26]" /> Print or email the certificate</li>
            <li className="flex items-center gap-2.5"><Smartphone className="h-4 w-4 text-[#62cb26]" /> They redeem with their mobile number</li>
          </ul>
        </div>
      </header>

      <div className="mx-auto mt-6 max-w-3xl space-y-4 px-4">
        {catalog.locations.length === 0 && (
          <Card>
            <p className="text-apple-base text-apple-text">Gift certificates aren&apos;t available online right now. Please call us and we&apos;ll set one up for you.</p>
          </Card>
        )}

        {catalog.locations.length > 1 && (
          <Card>
            <CardHeader title="Which club is it for?" subtitle="A gift is redeemed at the club you choose here." />
            <div className="mt-4 grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Club">
              {catalog.locations.map((l) => (
                <button key={l.slug} type="button" role="radio" aria-checked={clubSlug === l.slug} onClick={() => chooseClub(l.slug)} className={chip(clubSlug === l.slug) + " p-4"}>
                  <span className="flex items-center justify-between gap-3">
                    <span>
                      <span className="block text-apple-base font-medium text-apple-text">{l.name}</span>
                      {l.city && <span className="block text-apple-xs text-apple-text-tertiary">{l.city}</span>}
                    </span>
                    <span className={["flex h-5 w-5 shrink-0 items-center justify-center rounded-full border", clubSlug === l.slug ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border"].join(" ")}>{clubSlug === l.slug && <Check className="h-3 w-3" />}</span>
                  </span>
                </button>
              ))}
            </div>
          </Card>
        )}

        {club && (
          <Card>
            <CardHeader title="What would you like to give?" subtitle="A membership for as many months as you like, or a single day pass." />
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {club.plans.map((p) => {
                const selected = planId === p.id;
                return (
                  <button key={p.id} type="button" onClick={() => choosePlan(p)} aria-pressed={selected} data-testid={`gift-plan-${p.kind}`} className={["rounded-apple border p-4 text-left transition-colors", selected ? "border-apple-blue bg-apple-blue/5 ring-2 ring-apple-blue/30" : "border-apple-border bg-white hover:border-apple-blue/30"].join(" ")}>
                    <span className="flex items-start justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">{p.kind === "DAY_PASS" ? "Day pass" : "Membership"}</span>
                        <span className="mt-0.5 block font-medium text-apple-text">{p.name}</span>
                        {p.description && <span className="mt-1 block text-apple-xs text-apple-text-tertiary">{p.description}</span>}
                      </span>
                      <span className={["mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border", selected ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border"].join(" ")}>{selected && <Check className="h-3 w-3" />}</span>
                    </span>
                    <span className="mt-3 flex items-baseline gap-2">
                      <Money cents={p.priceCents} currency={club.currency} className="text-apple-xl font-semibold text-apple-text" />
                      <span className="text-apple-xs text-apple-text-tertiary">{p.kind === "DAY_PASS" ? "one day" : "per month"}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {plan && !isPass && (
              <div className="mt-6 border-t border-apple-divider pt-5">
                <h3 className="font-medium text-apple-text">For how long?</h3>
                <p className="mt-0.5 text-apple-xs text-apple-text-tertiary">Their membership starts the day they redeem it and ends by itself. It never renews and they&apos;re never charged. If they&apos;re already a member, the gift&apos;s value comes off their membership payments instead.</p>
                <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Months">
                  {catalog.monthOptions.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={months === m} onClick={() => setMonths(m)} className={chip(months === m)}>
                      <span className="block font-medium text-apple-text">{monthsLabel(m)}</span>
                      <span className="block text-apple-xs text-apple-text-tertiary"><Money cents={(totals?.unitNet ?? plan.priceCents) * m} currency={club.currency} /></span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {plan && plan.maxGuests > 0 && (
              <div className="mt-6 border-t border-apple-divider pt-5">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-apple-blue/10 text-apple-blue"><Users className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-medium text-apple-text">{isPass ? "Add guests to the pass?" : "Add a guest to the membership?"}</h3>
                    <p className="mt-0.5 text-apple-xs text-apple-text-tertiary">{isPass ? `They can bring up to ${plan.maxGuests} ${plan.maxGuests === 1 ? "friend" : "friends"} along on the day.` : `They can bring ${plan.maxGuests === 1 ? "a guest" : `up to ${plan.maxGuests} guests`} with them on every visit.`}</p>
                    <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Guests">
                      {Array.from({ length: plan.maxGuests + 1 }, (_, n) => (
                        <button key={n} type="button" role="radio" aria-checked={guestCount === n} onClick={() => setGuestCount(n)} className={chip(guestCount === n)}>
                          <span className="block font-medium text-apple-text">{n === 0 ? (isPass ? "Just them" : "No guest") : n === 1 ? "1 guest" : `${n} guests`}</span>
                          <span className="block text-apple-xs text-apple-text-tertiary">{n === 0 ? "—" : <>+<Money cents={plan.guestTotalsCents[n - 1] ?? 0} currency={club.currency} />{isPass ? "" : " per month"}</>}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {plan && discounts.length > 0 && (
              <div className="mt-6 border-t border-apple-divider pt-5" data-testid="gift-discounts">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-apple-green/10 text-apple-green"><BadgePercent className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-medium text-apple-text">Discounts</h3>
                    <p className="mt-0.5 text-apple-xs text-apple-text-tertiary">Choose this if the person you&apos;re giving it to qualifies. It&apos;s the same rate they would get signing up themselves.</p>
                    <div className="mt-3 space-y-2">
                      {discounts.map((d) => {
                        const selected = discount?.id === d.id;
                        return (
                          <button key={d.id} type="button" aria-pressed={selected} data-testid="gift-discount" onClick={() => setDiscountId(selected ? "" : d.id)} className={["flex w-full items-start justify-between gap-3 rounded-apple border p-4 text-left transition-colors", selected ? "border-apple-green bg-apple-green/5 ring-2 ring-apple-green/20" : "border-apple-border bg-white hover:border-apple-green/40"].join(" ")}>
                            <span className="min-w-0">
                              <span className="block font-medium text-apple-text">{d.title}</span>
                              <span className="mt-1 block text-apple-xs text-apple-text-secondary">
                                {giftDiscountAmountLabel(d)}{isPass ? " the pass" : " every month of the gift"}.
                                {d.requiresIdUpload ? " They upload a photo of their ID when they redeem the gift, and we check it before their first visit." : ""}
                              </span>
                            </span>
                            <span className={["mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border", selected ? "border-apple-green bg-apple-green text-white" : "border-apple-border"].join(" ")}>{selected && <Check className="h-3 w-3" />}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </Card>
        )}

        {club && plan && (
          <>
            <Card>
              <CardHeader title="Who is it for?" subtitle="Their name goes on the certificate. They redeem it by signing up with this mobile number, so it needs to be theirs." />
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input label="Their full name" required autoComplete="off" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} maxLength={80} />
                <Input label="Their mobile number" required type="tel" inputMode="tel" autoComplete="off" placeholder="(555) 123-4567" value={recipientPhone} onChange={(e) => setRecipientPhone(formatPhone(e.target.value))} hint="We don't text them. The surprise is yours to give." error={touched && recipientPhone && digits(recipientPhone).length !== 10 ? "Enter a 10-digit US mobile number" : undefined} onBlur={() => setTouched(true)} />
                <div className="sm:col-span-2">
                  <Textarea label="A short message for the certificate (optional)" rows={2} maxLength={160} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Merry Christmas! See you on the tee." hint={`${message.length}/160`} />
                </div>
              </div>
            </Card>

            <Card>
              <CardHeader title="From" subtitle="Your name goes on the certificate. We email the certificate and your receipt to you." />
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input label="Your name" required autoComplete="name" value={buyerName} onChange={(e) => setBuyerName(e.target.value)} maxLength={80} />
                <Input label="Your email" required type="email" inputMode="email" autoComplete="email" value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} error={buyerEmail && !EMAIL.test(buyerEmail.trim()) ? "Enter a valid email address" : undefined} />
              </div>
            </Card>

            {totals && described && (
              <Card>
                <CardHeader title="Review and pay" subtitle="You pay once, today. Nothing renews, and the person you're giving it to is never charged." />
                <dl className="mt-4 space-y-1.5 rounded-apple bg-apple-fill-secondary p-4 text-apple-sm" data-testid="gift-summary">
                  <Row label={<><span className="font-medium text-apple-text">{giftProductName(described)}</span><span className="block text-apple-xs text-apple-text-tertiary">{isPass ? giftDurationLabel(described) : <>{monthsLabel(months)} × <Money cents={totals.unit} currency={club.currency} /></>} · {club.name}</span></>} value={<Money cents={totals.full} currency={club.currency} />} />
                  {discount && totals.discount > 0 && <Row label={<>{discount.title}<span className="block text-apple-xs text-apple-text-tertiary">{giftDiscountAmountLabel(discount)}{isPass ? "" : " every month"}</span></>} value={<span className="text-apple-green">−<Money cents={totals.discount} currency={club.currency} /></span>} />}
                  {totals.tax > 0 && <Row label="Sales tax" value={<Money cents={totals.tax} currency={club.currency} />} />}
                  {totals.surcharge > 0 && <Row label="Card surcharge" value={<Money cents={totals.surcharge} currency={club.currency} />} />}
                  <div className="my-1 border-t border-apple-divider" />
                  <Row label={<span className="font-medium text-apple-text">Total today</span>} value={<span className="text-apple-lg font-semibold text-apple-text"><Money cents={totals.total} currency={club.currency} /></span>} />
                </dl>
                {recipientName.trim() && (
                  <p className="mt-3 text-apple-sm text-apple-text-secondary">
                    {giftSummary(described)} for <span className="font-medium text-apple-text">{recipientName.trim()}</span>
                    {digits(recipientPhone).length === 10 ? <>, redeemed with <span className="font-medium text-apple-text">{recipientPhone}</span></> : null}.
                    {discount?.requiresIdUpload ? ` You chose a discounted rate, so ${recipientName.trim().split(" ")[0]} will be asked to upload their qualifying ID when they redeem it.` : ""}
                  </p>
                )}
                <div className="mt-5">
                  {problem ? (
                    <p role="status" className="rounded-apple-sm border border-apple-orange/40 bg-apple-orange/5 p-3 text-apple-sm font-medium text-apple-text">{problem}</p>
                  ) : (
                    <CardForm
                      square={club.square}
                      intent="CHARGE"
                      amountCents={totals.total}
                      currency={club.currency}
                      billingContact={{ givenName: buyerName.trim().split(" ")[0], familyName: buyerName.trim().split(" ").slice(1).join(" ") || undefined, email: buyerEmail.trim(), countryCode: "US" }}
                      submitting={submitting}
                      onToken={(card) => pay(card)}
                      buttonLabel={<>Pay <Money cents={totals.total} currency={club.currency} /> and get the certificate</>}
                    />
                  )}
                </div>
                <p className="mt-4 text-apple-xs text-apple-text-tertiary">
                  Gift certificates can be redeemed for {GIFT_VALID_YEARS} years, at {club.name} only, by the person they were bought for. They can&apos;t be exchanged for cash.
                </p>
              </Card>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-apple-text-secondary">{label}</dt>
      <dd className="shrink-0 text-right font-medium text-apple-text">{value}</dd>
    </div>
  );
}
