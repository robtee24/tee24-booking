import Link from "next/link";
import { familyAddonFor, isRecurringMembership, maxGuestsFor, membershipDisplayName } from "@/lib/membership-pricing";
import { getPrisma } from "@/lib/db";
import { Card, CardHeader, Money, StatusBadge } from "@/components/ui";
import { getCurrentMember, getMemberSession } from "@/lib/member-session";
import { getMembershipOverview } from "@/services/portal.service";
import { listSwitchOptions } from "@/services/portal-membership.service";
import { giftCreditBalance } from "@/services/gift-credit.service";
import { PortalSubNav } from "@/components/portal/PortalSubNav";
import { MembershipActions, PendingChangeBanner, RenewBanner, SwitchMembership } from "./MembershipClient";

export const dynamic = "force-dynamic";

export default async function PortalMembershipPage() {
  const [member, session] = await Promise.all([getCurrentMember(), getMemberSession()]);
  if (!member) return null;
  const { sub, openInvoice, lastPaid, history, pendingChange } = await getMembershipOverview(member.id);
  const canRequest = session?.role !== "IMPERSONATED";
  // A gift (or any membership paid for up front) doesn't renew: there is no price per month to show and nothing to switch or add to.
  const renews = sub ? isRecurringMembership(sub.billingCadence, sub.plan.productType) : false;
  const prepaid = !!sub && sub.plan.productType === "RECURRING" && !renews;
  const giftFrom = prepaid ? (await getPrisma().giftCertificate.findFirst({ where: { redeemedSubscriptionId: sub!.id }, select: { buyerName: true } }))?.buyerName ?? null : null;
  // A gift this member put toward the membership they already had: what is still to come off their payments.
  const giftBalance = sub && renews ? await giftCreditBalance(member.id).catch(() => null) : null;
  const familyAddon = sub && !prepaid ? familyAddonFor(sub.plan) : null;
  const familyCount = sub && familyAddon && !sub.billedToMemberId
    ? await getPrisma().membershipSubscription.count({ where: { familyOfSubscriptionId: sub.id, status: { in: ["PENDING", "ACTIVE", "CANCEL_SCHEDULED", "FROZEN"] } } })
    : 0;
  const switchOptions = sub ? await listSwitchOptions(member.id).catch(() => []) : [];
  const family = sub?.billedToMemberId ? ("managed" as const) : familyAddon ? { count: familyCount, max: familyAddon.maxAdditional, percentOff: familyAddon.percentOff } : null;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h1 className="text-apple-2xl font-semibold tracking-tight">Membership</h1>
        <PortalSubNav />
      </div>

      {openInvoice && <RenewBanner payToken={openInvoice.payToken} totalCents={openInvoice.totalCents} dueDate={openInvoice.dueDate.toISOString()} status={openInvoice.status} />}
      {pendingChange && <PendingChangeBanner pending={pendingChange} canCancel={canRequest} />}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Your plan" />
          {sub ? (
            <div className="mt-3 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-apple-lg font-semibold text-apple-text">{membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType)}</div>
                  {sub.plan.description && <div className="text-apple-sm text-apple-text-secondary">{sub.plan.description}</div>}
                </div>
                <StatusBadge status={sub.status} size="sm" />
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-apple-sm">
                <dt className="text-apple-text-secondary">Price</dt>
                <dd className="text-right">{prepaid ? (giftFrom ? `A gift from ${giftFrom}, paid in full` : "Paid in full") : <><Money cents={sub.priceCents} /> / {sub.billingCadence.toLowerCase()}</>}</dd>
                <dt className="text-apple-text-secondary">Guests</dt>
                <dd className="text-right">{sub.guestCount > 0 ? `${sub.guestCount} complimentary guest${sub.guestCount === 1 ? "" : "s"} every visit` : "Member only"}</dd>
                <dt className="text-apple-text-secondary">Started</dt>
                <dd className="text-right">{sub.startDate.toLocaleDateString()}</dd>
                {sub.paidThroughDate && (
                  <>
                    <dt className="text-apple-text-secondary">{prepaid ? "Ends" : "Paid through"}</dt>
                    <dd className="text-right">{sub.paidThroughDate.toLocaleDateString()}{prepaid ? " (doesn't renew)" : ""}</dd>
                  </>
                )}
                {sub.nextInvoiceDate && sub.status === "ACTIVE" && (
                  <>
                    <dt className="text-apple-text-secondary">Next invoice</dt>
                    <dd className="text-right">{sub.nextInvoiceDate.toLocaleDateString()}</dd>
                  </>
                )}
                {giftBalance && giftBalance.cents > 0 && (
                  <>
                    <dt className="text-apple-text-secondary">Gift balance</dt>
                    <dd className="text-right text-apple-green" data-testid="gift-balance">
                      <Money cents={giftBalance.cents} /> from {[...new Set(giftBalance.gifts.map((g) => g.fromName))].join(" and ")}
                      <span className="block text-apple-xs text-apple-text-tertiary">Comes off your payments before your card is charged</span>
                    </dd>
                  </>
                )}
                {sub.cancelScheduledFor && (
                  <>
                    <dt className="text-apple-text-secondary">Ends</dt>
                    <dd className="text-right text-apple-red">{sub.cancelScheduledFor.toLocaleDateString()}</dd>
                  </>
                )}
                {sub.status === "FROZEN" && sub.freezeResumeDate && (
                  <>
                    <dt className="text-apple-text-secondary">Resumes</dt>
                    <dd className="text-right">{sub.freezeResumeDate.toLocaleDateString()}</dd>
                  </>
                )}
                {sub.cancelRequestedAt && !sub.cancelledAt && (
                  <>
                    <dt className="text-apple-text-secondary">Cancellation requested</dt>
                    <dd className="text-right">{sub.cancelRequestedAt.toLocaleDateString()}</dd>
                  </>
                )}
              </dl>
            </div>
          ) : (
            <div className="mt-3 space-y-3">
              <p className="text-apple-sm text-apple-text-tertiary">You don&apos;t have an active membership.</p>
              <Link href="/portal/contact" className="inline-block text-apple-sm font-medium text-apple-blue hover:underline">Ask us about joining →</Link>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title="Billing" />
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-apple-sm">
            <dt className="text-apple-text-secondary">Last payment</dt>
            <dd className="text-right">{lastPaid?.paidAt ? <><Money cents={lastPaid.totalCents} /> · {lastPaid.paidAt.toLocaleDateString()}</> : "—"}</dd>
            <dt className="text-apple-text-secondary">Next due</dt>
            <dd className="text-right">{openInvoice ? <><Money cents={openInvoice.totalCents} /> · {openInvoice.dueDate.toLocaleDateString()}</> : "Nothing scheduled"}</dd>
          </dl>
          <div className="mt-4 flex flex-wrap gap-3 text-apple-sm font-medium">
            <Link href="/portal/billing" className="text-apple-blue hover:underline">Payment history & cards →</Link>
          </div>
        </Card>
      </div>

      {switchOptions.length > 0 && <SwitchMembership options={switchOptions} canRequest={canRequest} pendingPlanId={pendingChange?.planId ?? null} />}

      {sub && prepaid && (
        <Card>
          <CardHeader title={giftFrom ? "About your gift" : "About your membership"} />
          <p className="mt-2 text-apple-sm text-apple-text-secondary">
            {giftFrom ? "Your gift membership" : "Your membership"} is paid in full{sub.paidThroughDate ? <> and ends by itself on {sub.paidThroughDate.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</> : null}.
            Nothing will be charged and there is nothing to cancel.
          </p>
          <p className="mt-2 text-apple-sm text-apple-text-secondary">
            Want to keep playing after that, add a guest, or change anything before then? Ask the front desk and we&apos;ll set it up.
          </p>
        </Card>
      )}

      {sub && !prepaid && (
        <MembershipActions
          showSwitch={switchOptions.length === 0}
          canRequest={canRequest}
          cancelPending={!!sub.cancelRequestedAt && !sub.cancelledAt}
          currentPlanId={sub.plan.id}
          currentGuestCount={sub.guestCount}
          maxGuests={maxGuestsFor(sub.plan)}
          frozen={sub.status === "FROZEN"}
          recurring={renews}
          family={family}
        />
      )}

      {history.length > 1 && (
        <Card>
          <CardHeader title="History" />
          <ul className="mt-3 divide-y divide-apple-divider text-apple-sm">
            {history.map((h) => (
              <li key={h.id} className="flex items-center justify-between py-2">
                <span className="text-apple-text">{membershipDisplayName(h.plan.name, h.guestCount, h.plan.productType)}</span>
                <span className="text-apple-text-tertiary">
                  {h.startDate.toLocaleDateString()}{h.endDate ? ` – ${h.endDate.toLocaleDateString()}` : ""} · <StatusBadge status={h.status} size="sm" />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
