"use client";

/**
 * Cancellation Requests list (Organization: every location; location: just that club).
 * Open requests wait for a team member; each one can be cancelled (opens the member's
 * cancel dialog, so end date, fees and refunds are handled the usual way), moved to the
 * stay-with-us plan, or closed because the member is staying.
 */
import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, EmptyState, Modal, useToast } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import type { CancellationRequestRow } from "@/services/cancellation-requests.service";

type Confirm = { kind: "keep" | "offer"; row: CancellationRequestRow } | null;

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`.replace(/\.00$/, "");
const per = (cadence: string) => (cadence === "MONTHLY" ? "mo" : cadence === "ANNUAL" || cadence === "YEARLY" ? "yr" : cadence.toLowerCase());
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");

function waiting(iso: string | null): string {
  if (!iso) return "";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
}

function offerBadge(outcome: string | null) {
  if (outcome === "DECLINED") return <Badge tone="warn" size="sm" className="whitespace-nowrap">Turned down the offer</Badge>;
  if (outcome === "ACCEPTED") return <Badge tone="success" size="sm" className="whitespace-nowrap">Took the offer</Badge>;
  if (outcome === "KEPT") return <Badge tone="success" size="sm" className="whitespace-nowrap">Kept by the team</Badge>;
  return null;
}

function outcomeCell(row: CancellationRequestRow) {
  const o = row.outcome;
  if (o.kind === "ending") return <span className="text-apple-red">Ends {day(o.endsAt)}</span>;
  if (o.kind === "cancelled") return <span className="text-apple-red">Cancelled {day(o.at)}</span>;
  if (o.kind === "moved") return <span className="text-apple-green">{o.effectiveAt ? `Moving to ${o.planName} on ${day(o.effectiveAt)}` : `Now on ${o.planName}`}</span>;
  if (o.kind === "kept") return <span className="text-apple-green">Stayed on their plan</span>;
  return null;
}

export function CancellationRequestsClient({
  rows,
  view,
  openCount,
  basePath,
  showLocation,
}: {
  rows: CancellationRequestRow[];
  view: "open" | "resolved";
  openCount: number;
  /** This page's path, for the Open / Resolved switch. */
  basePath: string;
  showLocation: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [confirm, setConfirm] = React.useState<Confirm>(null);
  const [busy, setBusy] = React.useState(false);

  async function act() {
    if (!confirm) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/memberships/${confirm.row.subscriptionId}/${confirm.kind === "keep" ? "keep" : "retention-offer"}`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
      toast({
        tone: "success",
        title: confirm.kind === "keep" ? `${confirm.row.memberName} is staying` : `${confirm.row.memberName} is moving to ${confirm.row.offer?.planName ?? "the new plan"}`,
      });
      setConfirm(null);
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "That didn't work", description: e instanceof Error ? e.message : "Something went wrong" });
    } finally {
      setBusy(false);
    }
  }

  const pill = (active: boolean) =>
    `inline-flex h-9 items-center rounded-apple-pill px-4 text-apple-sm font-medium transition-colors ${active ? "bg-apple-text text-white" : "bg-apple-fill-secondary text-apple-text-secondary hover:text-apple-text"}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={basePath} className={pill(view === "open")}>Open{openCount > 0 ? ` (${openCount})` : ""}</Link>
        <Link href={`${basePath}?view=resolved`} className={pill(view === "resolved")}>Resolved, last 90 days</Link>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title={view === "open" ? "No open cancellation requests" : "Nothing resolved in the last 90 days"}
          description={view === "open" ? "When a member asks to cancel from the clubhouse or the Tee24 app, the request shows up here." : "Requests that ended in a cancellation, and members who stayed, are listed here."}
        />
      ) : (
        <ul className="divide-y divide-apple-divider overflow-hidden rounded-apple border border-apple-border bg-white">
          {rows.map((r) => {
            const profile = adminRoutes.loc.members.detailTab(r.location.slug, r.memberId, "memberships");
            return (
              <li key={r.subscriptionId} className="flex flex-col gap-3 px-4 py-4 text-apple-sm xl:flex-row xl:items-start xl:gap-6">
                <div className="min-w-0 xl:w-56 xl:shrink-0">
                  <Link href={profile} className="font-medium text-apple-text hover:text-apple-blue hover:underline">{r.memberName}</Link>
                  <div className="truncate text-apple-xs text-apple-text-tertiary">{[r.phone, r.email].filter(Boolean).join(" · ")}</div>
                  {r.memberSince && <div className="text-apple-xs text-apple-text-tertiary">Member since {day(r.memberSince)}</div>}
                </div>

                <div className="xl:w-44 xl:shrink-0">
                  <div className="text-apple-text">{r.planName}</div>
                  <div className="text-apple-xs text-apple-text-tertiary">
                    {money(r.priceCents)}/{per(r.billingCadence)}
                    {showLocation ? ` · ${r.location.name}` : ""}
                  </div>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="text-apple-text">{r.reason ?? "No reason given"}</div>
                  <div className="mt-0.5 text-apple-xs text-apple-text-tertiary">
                    {view === "open" ? `Requested ${day(r.requestedAt)} (${waiting(r.requestedAt)})` : day(r.requestedAt)}
                    {view === "open" && r.paidThroughDate ? ` · Paid through ${day(r.paidThroughDate)}` : ""}
                  </div>
                  {(offerBadge(r.offerOutcome) || view === "resolved") && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {offerBadge(r.offerOutcome)}
                      {view === "resolved" && <span className="text-apple-xs font-medium">{outcomeCell(r)}</span>}
                    </div>
                  )}
                </div>

                {view === "open" && (
                  <div className="flex flex-wrap gap-2 xl:max-w-[300px] xl:shrink-0 xl:justify-end">
                    <Button size="sm" variant="secondary" onClick={() => setConfirm({ kind: "keep", row: r })}>Keep membership</Button>
                    {r.offer && <Button size="sm" variant="secondary" onClick={() => setConfirm({ kind: "offer", row: r })}>Move to {r.offer.planName}</Button>}
                    <Link
                      href={`${profile}?cancel=${encodeURIComponent(r.subscriptionId)}`}
                      className="inline-flex h-8 items-center rounded-apple-sm bg-apple-red px-3 text-apple-xs font-medium text-white hover:opacity-90"
                    >
                      Review &amp; cancel
                    </Link>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        open={confirm !== null}
        onClose={() => (busy ? undefined : setConfirm(null))}
        title={confirm?.kind === "offer" ? `Move ${confirm.row.memberName} to ${confirm.row.offer?.planName}?` : `Keep ${confirm?.row.memberName ?? "this member"} on their membership?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)} disabled={busy}>Back</Button>
            <Button onClick={() => void act()} loading={busy}>{confirm?.kind === "offer" ? "Move them" : "Keep membership"}</Button>
          </>
        }
      >
        {confirm?.kind === "offer" && confirm.row.offer ? (
          <p className="text-apple-sm text-apple-text-secondary">
            They stay on {confirm.row.planName} until {confirm.row.offer.effectiveAt ? day(confirm.row.offer.effectiveAt) : "today"}, then pay {money(confirm.row.offer.priceCents)} a month on {confirm.row.offer.planName}. Nothing is
            charged today. The member gets the usual email and text confirming the change, and this request is closed.
          </p>
        ) : (
          <p className="text-apple-sm text-apple-text-secondary">
            Use this when the member has decided to stay. The request is closed and their membership carries on as before
            {confirm?.row.autoRenewOff ? ", with auto-renew switched back on" : ""}. Nothing is sent to the member.
          </p>
        )}
      </Modal>
    </div>
  );
}
