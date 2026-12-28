"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { BadgeCheck, CalendarPlus, ExternalLink, FileCheck, Pause, Pencil, Play, Plus, RotateCcw, Shuffle, TicketPlus, Users, XCircle } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, Input, Modal, Money, Select, StatusBadge, Textarea, useToast } from "@/components/ui";
import { Checkbox, ErrorBanner, LoadingRows, api, errMsg, fmtDate, fmtDateTime, todayInput } from "./shared";
import { earlyCancelFeeDue, guestCentsFor, maxGuestsFor, membershipDisplayName } from "@/lib/membership-pricing";
import { billsOnUnfreeze } from "@/lib/unfreeze-billing";

type Plan = {
  id: string; name: string; priceCents: number; signupFeeCents: number; billingCadence: string; productType: string; category: string | null; durationDays: number | null;
  guestAddonCents: number | null; maxGuests: number; dayPassGuestPricing: unknown;
  visitsPerPeriod?: number | null; visitPeriod?: string | null;
};
/** Visits on a visit-based membership (a limited plan, a day pass) for the cycle it is in. */
type Visits = {
  kind: "period" | "pass";
  /** What uses a visit: a day with a bay sign-in (limited memberships) or any check-in, door or bay (day passes). */
  counts: "bay" | "check-in";
  planLimit: number; added: number; limit: number; used: number; remaining: number;
  periodStart: string; periodEnd: string; periodLabel: string;
  todayCounted: boolean; visitDays: string[];
  extraVisitCents: number | null;
  /** A day pass with no added visits isn't held to its one visit. */
  enforced: boolean;
  timezone: string;
  grants: { id: string; visits: number; reason: string | null; createdAt: string; createdBy: string | null }[];
};
type Sub = {
  id: string; status: string; startDate: string; endDate: string | null; paidThroughDate: string | null; nextInvoiceDate: string | null; priceCents: number; billingCadence: string;
  cancelScheduledFor: string | null; cancellationReason: string | null; cancellationNotes: string | null; cancelledAt: string | null;
  freezeStartDate: string | null; freezeResumeDate: string | null; freezeReason: string | null; freezeFeeCents: number | null; autoRenew: boolean;
  guestCount: number; guestCents: number; promoDiscountId: string | null; commitmentMonths: number | null; commitmentEndsAt: string | null; earlyCancelFeeCents: number | null;
  /** A family member's membership: billed on the account holder's invoice. */
  familyOfSubscriptionId: string | null; billedToMemberId: string | null;
  promo?: { id: string; code: string; name: string; label: string } | null;
  /** Ongoing discounts renewals are billed with, and the price after them. */
  standing?: { discounts: { id: string; code: string; name: string; label: string }[]; netPriceCents: number } | null;
  pendingChange?: { displayName: string; priceCents: number; effectiveAt: string } | null;
  visits?: Visits | null;
  plan: Plan;
};
type Upload = { id: string; kind: string; label: string | null; mimeType: string; sizeBytes: number; status: string; createdAt: string; reviewedAt: string | null; reviewNotes: string | null; discountId: string | null };

type DiscountOption = { id: string; code: string; name: string; label: string; terms: string; oneTime: boolean; planIds: string[] };
type DiscountRow = { key: number; kind: "standard" | "custom"; discountId: string; type: "PERCENT" | "FIXED"; amount: string; label: string; timing: "signup" | "ongoing" };
const MAX_SWITCH_DISCOUNTS = 8;
type CardOnFile = { brand: string | null; last4: string | null };
type SubscriptionsData = { subscriptions: Sub[]; plans: Plan[]; canDiscount?: boolean; discountOptions?: DiscountOption[]; card?: CardOnFile | null };

const subName = (s: Sub) => membershipDisplayName(s.plan.name, s.guestCount, s.plan.productType);

const CURRENT = new Set(["ACTIVE", "PENDING", "FROZEN", "FREEZE_SCHEDULED", "CANCEL_SCHEDULED", "COMP"]);
/** Memberships that open the door today: visits can be added to these. */
const OPEN_NOW = new Set(["ACTIVE", "CANCEL_SCHEDULED", "COMP"]);
const plural = (n: number, word = "visit") => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "Dec 14" for a YYYY-MM-DD visit day, without shifting it across time zones. */
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
/** The last day a cycle covers ("Jan 10, 2027"), in the club's time zone. */
const lastDayOf = (v: Visits) => new Date(new Date(v.periodEnd).getTime() - 1).toLocaleDateString("en-US", { timeZone: v.timezone, month: "short", day: "numeric", year: "numeric" });
const CANCEL_REASONS = ["Moving", "Too expensive", "Not using enough", "Injury / health", "Schedule change", "Dissatisfied", "Switching gyms", "Other"];

type ModalKind = null | { kind: "add" } | { kind: "cancel" | "freeze" | "unfreeze" | "extend" | "change" | "edit" | "visits"; sub: Sub };

export function MembershipsTab({ memberId }: { slug: string; memberId: string }) {
  const { toast } = useToast();
  const router = useRouter();
  const [data, setData] = React.useState<SubscriptionsData | null>(null);
  const [uploads, setUploads] = React.useState<Upload[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<ModalKind>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  // Arriving from Cancellation Requests ("Review & cancel"): open the cancel dialog for that membership once.
  const autoOpened = React.useRef(false);
  const load = React.useCallback(() => {
    setError(null);
    api<SubscriptionsData>(`/api/admin/members/${memberId}/subscriptions`)
      .then((d) => {
        setData(d);
        if (autoOpened.current) return;
        autoOpened.current = true;
        const wanted = new URLSearchParams(window.location.search).get("cancel");
        const sub = wanted ? d.subscriptions.find((s) => s.id === wanted && CURRENT.has(s.status) && s.status !== "CANCEL_SCHEDULED") : null;
        if (sub) setModal({ kind: "cancel", sub });
      })
      .catch((e) => setError(errMsg(e)));
    api<{ uploads: Upload[] }>(`/api/admin/members/${memberId}/uploads`).then((r) => setUploads(r.uploads)).catch(() => setUploads([]));
  }, [memberId]);
  React.useEffect(load, [load]);

  async function run(label: string, fn: () => Promise<unknown>, success: string | ((result: unknown) => { title: string; description?: string; tone?: "success" | "error" | "info" })) {
    setBusy(label);
    try {
      const result = await fn();
      if (typeof success === "string") toast({ tone: "success", title: success });
      else {
        const t = success(result);
        toast({ tone: t.tone ?? "success", title: t.title, description: t.description });
      }
      setModal(null);
      load();
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Action failed", description: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorBanner message={error} onRetry={load} />;
  if (!data) return <LoadingRows n={2} />;

  const current = data.subscriptions.filter((s) => CURRENT.has(s.status));
  const past = data.subscriptions.filter((s) => !CURRENT.has(s.status));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-apple-lg font-semibold text-apple-text">Memberships</h2>
        <Button iconLeft={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: "add" })}>Add membership</Button>
      </div>

      {current.length === 0 ? (
        <EmptyState title="No active membership" description="Add a plan to start billing and grant door access." action={<Button onClick={() => setModal({ kind: "add" })}>Add membership</Button>} />
      ) : (
        current.map((s) => (
          <Card key={s.id}>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-apple-base font-semibold text-apple-text">{subName(s)}</span>
                  <StatusBadge status={s.status} size="sm" />
                  {!s.autoRenew && <Badge tone="muted" size="sm">No auto-renew</Badge>}
                  {s.guestCount > 0 && <Badge tone="info" size="sm"><Users className="mr-1 inline h-3 w-3" />{s.guestCount} guest{s.guestCount === 1 ? "" : "s"} per visit</Badge>}
                  {s.standing
                    ? s.standing.discounts.map((d) => <span key={d.id} title={`Ongoing discount: ${d.name}`}><Badge tone="success" size="sm">{d.label}</Badge></span>)
                    : s.promo && <span title={s.promo.name}><Badge tone="success" size="sm">{s.promo.label}</Badge></span>}
                  {s.pendingChange && <span title={`Member scheduled this change in the clubhouse. Applies at the next renewal.`}><Badge tone="warn" size="sm">→ {s.pendingChange.displayName} · ${(s.pendingChange.priceCents / 100).toFixed(2)} from {fmtDate(s.pendingChange.effectiveAt)}</Badge></span>}
                  {earlyCancelFeeDue(s) > 0 && <Badge tone="warn" size="sm">Min. term through {fmtDate(s.commitmentEndsAt)}</Badge>}
                </div>
                <div className="text-apple-sm text-apple-text-secondary">
                  <Money cents={s.priceCents} /> / {s.billingCadence.toLowerCase()}
                  {s.guestCents > 0 && <span className="text-apple-text-tertiary"> (incl. <Money cents={s.guestCents} /> guests)</span>}
                  {s.standing && s.standing.netPriceCents !== s.priceCents && <span className="text-apple-green"> · <Money cents={s.standing.netPriceCents} /> after ongoing discounts</span>}
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1 pt-1 text-apple-xs text-apple-text-tertiary sm:grid-cols-4">
                  <Item label="Started" value={fmtDate(s.startDate)} />
                  <Item label="Paid through" value={fmtDate(s.paidThroughDate)} />
                  <Item label="Next invoice" value={fmtDate(s.nextInvoiceDate)} />
                  <Item label="Ends" value={fmtDate(s.endDate)} />
                </dl>
                {s.visits && <VisitsLine v={s.visits} />}
                {s.status === "CANCEL_SCHEDULED" && (
                  <p className="text-apple-xs text-apple-orange">Cancels {fmtDate(s.cancelScheduledFor)}{s.cancellationReason ? ` · ${s.cancellationReason}` : ""}</p>
                )}
                {(s.status === "FROZEN" || s.status === "FREEZE_SCHEDULED") && (
                  <p className="text-apple-xs text-apple-blue">
                    Frozen {fmtDate(s.freezeStartDate)} → {fmtDate(s.freezeResumeDate)}{s.freezeReason ? ` · ${s.freezeReason}` : ""}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                {s.status === "CANCEL_SCHEDULED" ? (
                  <Button size="sm" variant="secondary" iconLeft={<RotateCcw className="h-3.5 w-3.5" />} loading={busy === "undo"} onClick={() => void run("undo", () => api(`/api/admin/memberships/${s.id}/undo-cancel`, { method: "POST" }), "Cancellation undone")}>
                    Undo cancel
                  </Button>
                ) : (
                  <Button size="sm" variant="danger" iconLeft={<XCircle className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "cancel", sub: s })}>Cancel</Button>
                )}
                {s.status === "FROZEN" || s.status === "FREEZE_SCHEDULED" ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    iconLeft={<Play className="h-3.5 w-3.5" />}
                    loading={busy === "unfreeze"}
                    onClick={() => {
                      // Unfreezing a frozen membership charges the card, so it is confirmed first.
                      // Calling off a freeze that has not started bills nothing.
                      if (s.status === "FROZEN" && billsOnUnfreeze(s)) setModal({ kind: "unfreeze", sub: s });
                      else void run("unfreeze", () => api(`/api/admin/memberships/${s.id}/freeze`, { method: "DELETE" }), unfrozenToast);
                    }}
                  >
                    Unfreeze
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" iconLeft={<Pause className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "freeze", sub: s })}>Freeze</Button>
                )}
                <Button size="sm" variant="secondary" iconLeft={<CalendarPlus className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "extend", sub: s })}>Extend</Button>
                {s.visits && OPEN_NOW.has(s.status) && <Button size="sm" variant="secondary" iconLeft={<TicketPlus className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "visits", sub: s })}>Add visits</Button>}
                <Button size="sm" variant="secondary" iconLeft={<Shuffle className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "change", sub: s })}>Switch membership</Button>
                <Button size="sm" variant="secondary" iconLeft={<Pencil className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "edit", sub: s })}>Edit</Button>
              </div>
            </div>
          </Card>
        ))
      )}

      {past.length > 0 && (
        <Card padded={false}>
          <div className="px-4 pt-4"><CardHeader title="Past memberships" /></div>
          <ul className="mt-2 divide-y divide-apple-divider">
            {past.map((s) => (
              <li key={s.id} className="flex flex-col gap-1 px-4 py-3 text-apple-sm sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <span className="font-medium text-apple-text">{subName(s)}</span>
                  {s.promo && <Badge tone="success" size="sm" className="ml-2">{s.promo.label}</Badge>}
                  <span className="ml-2 text-apple-xs text-apple-text-tertiary">{fmtDate(s.startDate)} → {fmtDate(s.cancelledAt ?? s.endDate)}</span>
                  {s.cancellationReason && <div className="text-apple-xs text-apple-text-tertiary">{s.cancellationReason}{s.cancellationNotes ? ` — ${s.cancellationNotes}` : ""}</div>}
                </div>
                <div className="flex items-center gap-3">
                  <Money cents={s.priceCents} className="text-apple-text-secondary" />
                  <StatusBadge status={s.status} size="sm" />
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {uploads.length > 0 && (
        <Card>
          <CardHeader title="ID verification" subtitle="Uploaded at signup for a promotional rate. Approve once you've checked it; reject to flag for follow-up." />
          <ul className="mt-3 divide-y divide-apple-divider">
            {uploads.map((u) => (
              <li key={u.id} className="flex flex-col gap-2 py-3 text-apple-sm sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <FileCheck className="h-4 w-4 text-apple-text-tertiary" />
                    <span className="font-medium text-apple-text">{u.label ?? "ID upload"}</span>
                    <StatusBadge status={u.status} size="sm" />
                  </div>
                  <div className="text-apple-xs text-apple-text-tertiary">
                    {u.mimeType.replace("image/", "").replace("application/", "").toUpperCase()} · {(u.sizeBytes / 1024).toFixed(0)} KB · uploaded {fmtDate(u.createdAt)}
                    {u.reviewedAt ? ` · reviewed ${fmtDate(u.reviewedAt)}` : ""}
                    {u.reviewNotes ? ` — ${u.reviewNotes}` : ""}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a href={`/api/admin/members/${memberId}/uploads/${u.id}`} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-apple-sm border border-apple-border px-3 text-apple-sm text-apple-text hover:bg-apple-fill-secondary">
                    <ExternalLink className="h-3.5 w-3.5" /> View
                  </a>
                  {u.status === "PENDING" && (
                    <>
                      <Button size="sm" iconLeft={<BadgeCheck className="h-3.5 w-3.5" />} loading={busy === `approve-${u.id}`} onClick={() => void run(`approve-${u.id}`, () => api(`/api/admin/members/${memberId}/uploads/${u.id}`, { method: "PATCH", json: { status: "APPROVED" } }), "ID approved")}>Approve</Button>
                      <Button size="sm" variant="danger" loading={busy === `reject-${u.id}`} onClick={() => { const notes = window.prompt("Why is this ID being rejected? (shown internally)") ?? ""; void run(`reject-${u.id}`, () => api(`/api/admin/members/${memberId}/uploads/${u.id}`, { method: "PATCH", json: { status: "REJECTED", notes } }), "ID rejected"); }}>Reject</Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {modal?.kind === "add" && <AddMembershipModal memberId={memberId} plans={data.plans} canDiscount={!!data.canDiscount} discountOptions={data.discountOptions ?? []} card={data.card ?? null} busy={busy === "add"} onClose={() => setModal(null)} onSubmit={(body) => run("add", () => api(`/api/admin/members/${memberId}/subscriptions`, { method: "POST", json: body }), addedToast)} />}
      {modal?.kind === "edit" && <EditModal sub={modal.sub} busy={busy === "edit"} onClose={() => setModal(null)} onSubmit={(body) => run("edit", () => api(`/api/admin/memberships/${modal.sub.id}/edit`, { method: "POST", json: body }), "Membership updated")} />}
      {modal?.kind === "cancel" && (
        <CancelModal
          sub={modal.sub}
          busy={busy === "cancel"}
          onClose={() => setModal(null)}
          onSubmit={(body) =>
            run(
              "cancel",
              () => api(`/api/admin/memberships/${modal.sub.id}/cancel`, { method: "POST", json: body }),
              (r) => {
                const refund = (r as { refund?: { amountCents: number } | null; refundError?: string | null })?.refund;
                const refundError = (r as { refundError?: string | null })?.refundError;
                if (refund && !refundError) return { title: "Cancelled and refunded", description: `$${(refund.amountCents / 100).toFixed(2)} is on the way back to their card.` };
                if (refundError) return { tone: "error", title: "Cancelled — refund failed", description: refundError };
                const fee = (r as { earlyCancelFee?: { feeCents: number; charged: boolean; failureReason: string | null; invoiceNumber: number } | null })?.earlyCancelFee;
                const cleared = (r as { clearedInvoices?: { count: number; totalCents: number } | null })?.clearedInvoices;
                const clearedNote = cleared?.count ? `${cleared.count} unpaid invoice${cleared.count === 1 ? "" : "s"} ($${(cleared.totalCents / 100).toFixed(2)}) cleared.` : undefined;
                if (!fee) return { title: "Cancellation recorded", description: clearedNote };
                return fee.charged
                  ? { title: "Cancellation recorded", description: [`Early-cancellation fee of $${(fee.feeCents / 100).toFixed(2)} charged (invoice #${fee.invoiceNumber}).`, clearedNote].filter(Boolean).join(" ") }
                  : { tone: "error", title: "Cancelled — fee not collected", description: `Invoice #${fee.invoiceNumber} for $${(fee.feeCents / 100).toFixed(2)} is open: ${fee.failureReason ?? "no card on file"}.` };
              },
            )
          }
        />
      )}
      {modal?.kind === "freeze" && <FreezeModal sub={modal.sub} busy={busy === "freeze"} onClose={() => setModal(null)} onSubmit={(body) => run("freeze", () => api(`/api/admin/memberships/${modal.sub.id}/freeze`, { method: "POST", json: body }), "Freeze scheduled")} />}
      {modal?.kind === "unfreeze" && <UnfreezeModal sub={modal.sub} card={data.card ?? null} busy={busy === "unfreeze"} onClose={() => setModal(null)} onSubmit={() => run("unfreeze", () => api(`/api/admin/memberships/${modal.sub.id}/freeze`, { method: "DELETE" }), unfrozenToast)} />}
      {modal?.kind === "extend" && <ExtendModal sub={modal.sub} busy={busy === "extend"} onClose={() => setModal(null)} onSubmit={(body) => run("extend", () => api(`/api/admin/memberships/${modal.sub.id}/extend`, { method: "POST", json: body }), "Membership extended")} />}
      {modal?.kind === "visits" && modal.sub.visits && (
        <AddVisitsModal
          sub={modal.sub}
          visits={modal.sub.visits}
          busy={busy === "visits" || busy === "visits-remove"}
          onClose={() => setModal(null)}
          onSubmit={(body) => run("visits", () => api(`/api/admin/memberships/${modal.sub.id}/visits`, { method: "POST", json: body }), (r) => {
            const v = (r as { visits?: Visits }).visits;
            return { title: `${plural(Number(body.visits))} added`, description: v ? `${plural(v.remaining)} left ${v.kind === "pass" ? "on this pass" : "this cycle"}.` : undefined };
          })}
          onRemove={(grantId) => run("visits-remove", () => api(`/api/admin/memberships/${modal.sub.id}/visits?grantId=${encodeURIComponent(grantId)}`, { method: "DELETE" }), "Added visits removed")}
        />
      )}
      {modal?.kind === "change" && <ChangePlanModal sub={modal.sub} plans={data.plans} busy={busy === "change"} onClose={() => setModal(null)} onSubmit={(body) => run("change", () => api(`/api/admin/memberships/${modal.sub.id}/change-plan`, { method: "POST", json: body }), (r) => {
                const result = (r as { result?: { applied?: string; displayName?: string; chargedCents?: number; effectiveAt?: string } }).result;
                if (result?.applied === "scheduled") return { title: "Change scheduled", description: `${result.displayName} starts ${result.effectiveAt ? fmtDate(result.effectiveAt) : "at the next renewal"}.` };
                if (result?.chargedCents) return { title: "Plan upgraded", description: `${result.displayName} — charged $${(result.chargedCents / 100).toFixed(2)} today.` };
                return { title: "Plan changed", description: result?.displayName };
              })} />}
    </div>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="uppercase tracking-wide">{label}</dt>
      <dd className="text-apple-sm text-apple-text">{value}</dd>
    </div>
  );
}

function Footer({ onClose, onSubmit, busy, label, danger, disabled }: { onClose: () => void; onSubmit: () => void; busy: boolean; label: string; danger?: boolean; disabled?: boolean }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button variant={danger ? "danger" : "primary"} onClick={onSubmit} loading={busy} disabled={disabled}>{label}</Button>
    </div>
  );
}

/* ---------------- Add membership ---------------- */
type FirstPayment = "charge" | "invoice" | "none";
type AddPreview = {
  displayName: string;
  recurring: boolean;
  cadence: string;
  comp: boolean;
  priceCents: number;
  periodLabel: string | null;
  startsInFuture: boolean;
  held: { label: string; name: string; perPeriodCents: number }[];
  ongoing: { label: string; name: string; custom: boolean; perPeriodCents: number }[];
  signup: { label: string; name: string; custom: boolean; savedCents: number }[];
  first: { subtotalCents: number; discountCents: number; taxCents: number; surchargeCents: number; totalCents: number };
  renewal: { totalCents: number; dateLabel: string } | null;
  card: CardOnFile | null;
  canChargeNow: boolean;
  chargeBlockedReason: string | null;
};
type AddResult = {
  displayName: string;
  status: string;
  firstPayment: FirstPayment;
  invoice: { id: string; number: number; totalCents: number } | null;
  paid: boolean;
  chargedCents: number;
  chargeError: string | null;
};
const cardName = (c: CardOnFile) => `${c.brand ? c.brand.charAt(0) + c.brand.slice(1).toLowerCase().replace(/_/g, " ") : "Card"} •••• ${c.last4 ?? "????"}`;
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** What to tell the team member once a membership has been added. */
function addedToast(r: unknown): { title: string; description?: string; tone?: "success" | "error" | "info" } {
  const res = (r as { result?: AddResult }).result;
  if (!res) return { title: "Membership added" };
  const inv = res.invoice;
  if (res.chargeError && inv) return { tone: "error", title: "Membership added — card not charged", description: `${res.chargeError}. Invoice #${inv.number} for ${usd(inv.totalCents)} is open on the Payments tab${res.status === "PENDING" ? ", and the membership stays pending until it is paid" : ""}.` };
  if (res.chargedCents > 0 && inv) return { title: "Membership added", description: `${res.displayName} — charged ${usd(res.chargedCents)} to the card on file (invoice #${inv.number}).` };
  if (inv && res.paid) return { title: "Membership added", description: `${res.displayName} — nothing to pay for the first period after discounts.` };
  if (inv) return { title: "Membership added", description: `Invoice #${inv.number} for ${usd(inv.totalCents)} is open on the Payments tab${res.status === "PENDING" ? ". The membership starts when it is paid." : "."}` };
  return { title: "Membership added", description: res.status === "COMP" ? `${res.displayName} — complimentary.` : `${res.displayName} — nothing was billed for the first period.` };
}

function AddMembershipModal({ memberId, plans, canDiscount, discountOptions, card, busy, onClose, onSubmit }: { memberId: string; plans: Plan[]; canDiscount: boolean; discountOptions: DiscountOption[]; card: CardOnFile | null; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [planId, setPlanId] = React.useState(plans[0]?.id ?? "");
  const [startDate, setStartDate] = React.useState(todayInput());
  const [price, setPrice] = React.useState("");
  const [comp, setComp] = React.useState(false);
  const [activate, setActivate] = React.useState(true);
  const [guests, setGuests] = React.useState(0);
  const [rows, setRows] = React.useState<DiscountRow[]>([]);
  // Until the team member chooses: charge the card when there is one, otherwise leave the invoice open.
  const [chosen, setChosen] = React.useState<FirstPayment | null>(null);
  const [preview, setPreview] = React.useState<AddPreview | null>(null);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const plan = plans.find((p) => p.id === planId);
  const maxG = plan ? maxGuestsFor(plan) : 0;
  const guestCount = Math.min(guests, maxG);
  const computed = plan ? plan.priceCents + guestCentsFor(plan, guestCount) : 0;
  const recurring = !!plan && plan.productType === "RECURRING" && plan.billingCadence.toUpperCase() !== "ONE_OFF";
  const future = startDate > todayInput();
  const canCharge = preview ? preview.canChargeNow : !!card && !future;
  const wanted: FirstPayment = chosen ?? "charge";
  const firstPayment: FirstPayment = comp ? "none" : wanted === "charge" && !canCharge ? "invoice" : wanted;

  const payloads = comp ? [] : rows.map(discountPayload);
  const incomplete = payloads.some((p) => p === null);
  const discounts = payloads.filter((p): p is Record<string, unknown> => p !== null);
  const discountsKey = JSON.stringify(discounts);
  const priceBad = price !== "" && (!Number.isFinite(Number(price)) || Number(price) < 0);
  const signupWasted = firstPayment === "none" && discounts.some((d) => d.timing === "signup");
  const body = React.useMemo(
    () => ({ planId, startDate, guestCount, priceOverrideCents: price !== "" && !priceBad ? Math.round(Number(price) * 100) : undefined, comp, activate, discounts: JSON.parse(discountsKey) as Record<string, unknown>[], firstPayment }),
    [planId, startDate, guestCount, price, priceBad, comp, activate, discountsKey, firstPayment],
  );
  React.useEffect(() => {
    if (!body.planId || !body.startDate) return;
    const t = setTimeout(() => {
      api<{ preview: AddPreview }>(`/api/admin/members/${memberId}/subscriptions/preview`, { method: "POST", json: body })
        .then((r) => { setPreview(r.preview); setPreviewError(null); })
        .catch((e) => { setPreview(null); setPreviewError(errMsg(e)); });
    }, 250);
    return () => clearTimeout(t);
  }, [memberId, body]);

  const every = preview?.cadence ?? "month";
  const billed = !!preview && !preview.comp && firstPayment !== "none";
  const charging = billed && firstPayment === "charge" && preview.first.totalCents > 0;
  const label = charging ? `Charge ${usd(preview.first.totalCents)} & add` : "Add membership";
  const shownCard = preview?.card ?? card;
  return (
    <Modal open onClose={onClose} title="Add membership" description="Starts the plan on this member's account and bills its first payment." footer={<Footer onClose={onClose} busy={busy} label={label} disabled={!planId || !startDate || incomplete || priceBad || signupWasted || !preview} onSubmit={() => onSubmit(body)} />}>
      <div className="space-y-3">
        <Select label="Plan" value={planId} onChange={(e) => { setPlanId(e.target.value); setGuests(0); }}>
          {plans.length === 0 && <option value="">No plans available</option>}
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {(p.priceCents / 100).toFixed(2)} / {p.billingCadence.toLowerCase()}</option>)}
        </Select>
        {plan && maxG > 0 && <GuestSelect plan={plan} value={guestCount} onChange={setGuests} />}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Start date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          <Input label="Price override ($)" type="number" min={0} step="0.01" placeholder={plan ? (computed / 100).toFixed(2) : ""} value={price} onChange={(e) => setPrice(e.target.value)} hint={guestCount > 0 ? `Leave blank for plan + guests ($${(computed / 100).toFixed(2)})` : "Leave blank for plan price. Discounts come off this price."} disabled={comp} />
        </div>
        <Checkbox label="Complimentary (no billing)" checked={comp} onChange={setComp} hint="Requires the comp permission" />

        {!comp && canDiscount && (
          <DiscountRowsEditor
            rows={rows}
            setRows={setRows}
            options={discountOptions}
            planId={planId}
            intro={recurring ? "Signup: off the first payment only. Ongoing: off the first payment and every renewal." : "Signup: off this payment."}
            signupLabel="Signup: first payment only"
            ongoingLabel={recurring ? "Ongoing: every payment" : "Ongoing: not for a one-time purchase"}
            ongoingBlocked={!recurring}
            signupBlocked={firstPayment === "none"}
          />
        )}

        {!comp && (
          <Select
            label="First payment"
            value={firstPayment}
            onChange={(e) => setChosen(e.target.value as FirstPayment)}
            hint={
              firstPayment === "charge"
                ? "The card is charged as soon as you add the membership."
                : firstPayment === "invoice"
                  ? `The invoice shows on the Payments tab, where it can be marked paid (cash, check). ${shownCard ? "Otherwise the card on file is charged for it automatically about a day after it is due." : "To charge it, add a card there and tick \"charge the unpaid balance\". With no card on file it is marked overdue about a day after it is due."}`
                  : `Use this only when the first ${recurring ? every : "payment"} was paid another way or is free. ${recurring ? "Billing starts with the first renewal." : "Nothing will be billed."}`
            }
          >
            <option value="charge" disabled={!canCharge}>Charge the card on file today{shownCard ? ` (${cardName(shownCard)})` : ""}{!canCharge ? ` — ${future ? "start date is in the future" : !shownCard ? "no card on file" : "not available"}` : ""}</option>
            <option value="invoice">Create the invoice and collect it later</option>
            <option value="none">Nothing to bill for the first {recurring ? every : "payment"}</option>
          </Select>
        )}
        <Checkbox label="Activate immediately" checked={activate} onChange={setActivate} hint={firstPayment === "charge" ? "A successful charge always activates it. Uncheck to leave it Pending if the card is declined." : "Uncheck to leave Pending until first payment"} />

        {previewError && <p className="rounded-apple bg-apple-red/5 p-3 text-apple-sm text-apple-red">{previewError}</p>}
        {signupWasted && !previewError && <p className="text-apple-xs text-apple-orange">Nothing is billed for the first {recurring ? every : "payment"}, so a signup discount has nothing to come off. Make it ongoing, remove it, or bill the first payment.</p>}
        {preview && !preview.comp && (
          <div className="space-y-1 rounded-apple bg-apple-fill-secondary p-3 text-apple-sm">
            <div className="flex justify-between"><span className="text-apple-text-secondary">{preview.displayName}</span><span><Money cents={preview.priceCents} />{preview.recurring ? ` / ${every}` : ""}</span></div>
            {preview.held.map((d, i) => <div key={`h${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Ongoing, already on their account · {d.name} ({d.label})</span><span>−<Money cents={d.perPeriodCents} /> every {every}</span></div>)}
            {preview.ongoing.map((d, i) => <div key={`o${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Ongoing · {d.name} ({d.label})</span><span>−<Money cents={d.perPeriodCents} /> every {every}</span></div>)}
            {billed && preview.signup.map((d, i) => <div key={`s${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Signup · {d.name} ({d.label})</span><span>−<Money cents={d.savedCents} /></span></div>)}
            {billed && preview.first.taxCents > 0 && <div className="flex justify-between text-apple-xs text-apple-text-secondary"><span>Sales tax</span><span><Money cents={preview.first.taxCents} /></span></div>}
            {billed && preview.first.surchargeCents > 0 && <div className="flex justify-between text-apple-xs text-apple-text-secondary"><span>Card fee</span><span><Money cents={preview.first.surchargeCents} /></span></div>}
            {billed ? (
              <div className="flex justify-between gap-3 border-t border-apple-border pt-1">
                <span className="text-apple-text-secondary">{firstPayment === "charge" ? "Charged today" : "First invoice"}{preview.periodLabel ? ` (${preview.periodLabel})` : ""}</span>
                <span className="font-medium text-apple-text"><Money cents={preview.first.totalCents} /></span>
              </div>
            ) : (
              <p className="border-t border-apple-border pt-1 text-apple-xs text-apple-text-secondary">Nothing is billed{preview.periodLabel ? ` for ${preview.periodLabel}` : ""}.</p>
            )}
            {preview.renewal && <div className="flex justify-between gap-3"><span className="text-apple-text-secondary">Then every {every}, from {preview.renewal.dateLabel}</span><span><Money cents={preview.renewal.totalCents} /></span></div>}
            {billed && firstPayment === "invoice" && !activate && <p className="text-apple-xs text-apple-text-secondary">The membership and door access start when this invoice is paid.</p>}
            {billed && firstPayment === "invoice" && activate && <p className="text-apple-xs text-apple-text-secondary">The membership and door access start now. If the invoice goes overdue, door access is switched off until it is paid.</p>}
          </div>
        )}
        {plan?.signupFeeCents ? <p className="text-apple-xs text-apple-text-tertiary">Plan has a signup fee of ${(plan.signupFeeCents / 100).toFixed(2)}. Create it as a one-off charge from Payments if needed.</p> : null}
      </div>
    </Modal>
  );
}

/* ---------------- Cancel ---------------- */
function CancelModal({ sub, busy, onClose, onSubmit }: { sub: Sub; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [mode, setMode] = React.useState<"renewal" | "now">("renewal");
  const [reason, setReason] = React.useState(CANCEL_REASONS[0]);
  const [notes, setNotes] = React.useState("");
  const [waive, setWaive] = React.useState(false);
  const [last, setLast] = React.useState<{ refundableCents: number; amountCents: number; paidAt: string; invoiceNumber: number | null } | null | undefined>(undefined);
  const [unpaid, setUnpaid] = React.useState<{ count: number; totalCents: number } | null>(null);
  const earlyFee = earlyCancelFeeDue(sub);
  React.useEffect(() => {
    api<{ lastPayment: { refundableCents: number; amountCents: number; paidAt: string; invoiceNumber: number | null } | null; unpaid?: { count: number; totalCents: number } }>(`/api/admin/memberships/${sub.id}/cancel`)
      .then((r) => { setLast(r.lastPayment); setUnpaid(r.unpaid ?? null); })
      .catch(() => setLast(null));
  }, [sub.id]);
  const canRefund = mode === "now" && last && last.refundableCents > 0;
  const label = mode === "now" ? (canRefund ? `Cancel now & refund $${(last!.refundableCents / 100).toFixed(2)}` : "Cancel now") : `Cancel on ${fmtDate(sub.paidThroughDate ?? sub.nextInvoiceDate)}`;
  return (
    <Modal open onClose={onClose} title={`Cancel ${subName(sub)}`} footer={<Footer danger onClose={onClose} busy={busy} label={label} disabled={mode === "now" && last === undefined} onSubmit={() => onSubmit({ timing: mode === "now" ? "immediate" : "end_of_period", refundLastPayment: mode === "now" && !!last && last.refundableCents > 0, reason, notes: notes || undefined, waiveEarlyCancelFee: waive || mode === "now" })} />}>
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" onClick={() => setMode("renewal")} className={`rounded-apple border p-3 text-left text-apple-sm ${mode === "renewal" ? "border-apple-text bg-apple-fill-secondary" : "border-apple-border hover:border-apple-text/40"}`}>
            <div className="font-medium text-apple-text">Cancel at next renewal</div>
            <p className="mt-1 text-apple-xs text-apple-text-secondary">Access stays through {fmtDate(sub.paidThroughDate ?? sub.nextInvoiceDate)}. They won&apos;t be charged again. We&apos;ll email them that the cancellation is scheduled.</p>
          </button>
          <button type="button" onClick={() => setMode("now")} className={`rounded-apple border p-3 text-left text-apple-sm ${mode === "now" ? "border-apple-red bg-apple-red/5" : "border-apple-border hover:border-apple-text/40"}`}>
            <div className="font-medium text-apple-text">Cancel now & refund</div>
            <p className="mt-1 text-apple-xs text-apple-text-secondary">Ends immediately, removes door access, and refunds their last payment. They get emails for both the cancel and the refund.</p>
          </button>
        </div>
        {mode === "now" && last === undefined && <p className="text-apple-xs text-apple-text-tertiary">Looking up their last payment…</p>}
        {mode === "now" && last && <p className="rounded-apple bg-apple-fill-secondary p-3 text-apple-sm text-apple-text">Last payment: <Money cents={last.amountCents} />{last.invoiceNumber ? ` · invoice #${last.invoiceNumber}` : ""} · {fmtDate(last.paidAt)}. Refundable now: <Money cents={last.refundableCents} />.</p>}
        {mode === "now" && last === null && <p className="rounded-apple bg-apple-orange/10 p-3 text-apple-sm text-apple-orange">No refundable card payment on file. Cancelling now will still end access; refund a specific charge from Payments if needed.</p>}
        {unpaid && unpaid.count > 0 && (
          <p className="rounded-apple bg-apple-fill-secondary p-3 text-apple-sm text-apple-text">
            They have {unpaid.count} unpaid invoice{unpaid.count === 1 ? "" : "s"} totalling <Money cents={unpaid.totalCents} />. Cancelling clears {unpaid.count === 1 ? "it" : "them"}: nothing further is collected.
          </p>
        )}
        {earlyFee > 0 && mode === "renewal" && (
          <div className="rounded-apple border border-apple-orange/40 bg-apple-orange/5 p-3 text-apple-sm text-apple-text">
            <p className="font-medium text-apple-orange">Inside promotional minimum term</p>
            <p className="mt-0.5 text-apple-xs text-apple-text-secondary">Cancelling before {fmtDate(sub.commitmentEndsAt)} would charge the <Money cents={earlyFee} /> promotional discount back. Scheduling for renewal avoids that.</p>
            <div className="mt-2"><Checkbox label="Waive the early-cancellation fee if they cancel sooner" checked={waive} onChange={setWaive} /></div>
          </div>
        )}
        <Select label="Reason" value={reason} onChange={(e) => setReason(e.target.value)}>
          {CANCEL_REASONS.map((r) => <option key={r}>{r}</option>)}
        </Select>
        <Textarea label="Notes (internal)" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}

/* ---------------- Freeze ---------------- */
function FreezeModal({ sub, busy, onClose, onSubmit }: { sub: Sub; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [startDate, setStartDate] = React.useState(todayInput());
  const [resumeDate, setResumeDate] = React.useState("");
  const [fee, setFee] = React.useState("");
  const [reason, setReason] = React.useState("");
  return (
    <Modal open onClose={onClose} title={`Freeze ${subName(sub)}`} description="Billing and door access pause for the freeze window." footer={<Footer onClose={onClose} busy={busy} label="Freeze" disabled={!resumeDate} onSubmit={() => onSubmit({ startDate, resumeDate, feeCents: fee ? Math.round(Number(fee) * 100) : undefined, reason: reason || undefined })} />}>
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Freeze from" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          <Input label="Resume on" type="date" value={resumeDate} min={startDate} onChange={(e) => setResumeDate(e.target.value)} />
        </div>
        <Input label="Freeze fee ($)" type="number" min={0} step="0.01" value={fee} onChange={(e) => setFee(e.target.value)} hint="Optional one-off invoice" />
        <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Travel, injury…" />
      </div>
    </Modal>
  );
}

/* ---------------- Unfreeze ---------------- */
type UnfreezeBilling = {
  billingDate: string;
  invoice: { id: string; number: number; totalCents: number } | null;
  outcome: "paid" | "failed" | "open" | "none";
  chargedCents: number;
  note: string | null;
};
/** "month" for MONTHLY, as in "a full month". */
const PERIOD_WORDS: Record<string, string> = { WEEKLY: "week", QUARTERLY: "quarter", YEARLY: "year", ANNUAL: "year", ANNUALLY: "year" };
const periodWord = (cadence: string) => PERIOD_WORDS[cadence.toUpperCase()] ?? "month";

/** What to tell the team member once a membership is off its freeze: what was charged, or why nothing was. */
function unfrozenToast(r: unknown): { title: string; description?: string; tone?: "success" | "error" | "info" } {
  const res = r as { billing?: UnfreezeBilling | null; subscription?: { nextInvoiceDate?: string | null } };
  const b = res.billing;
  if (!b) return { title: "Membership resumed" };
  const inv = b.invoice;
  const renews = res.subscription?.nextInvoiceDate ? ` Renews ${fmtDate(res.subscription.nextInvoiceDate)}.` : "";
  if (b.outcome === "paid" && inv) return { title: "Membership resumed", description: `${b.chargedCents > 0 ? `${usd(b.chargedCents)} charged to the card on file` : "Nothing to pay today"} (invoice #${inv.number}).${renews}` };
  if (b.outcome === "failed" && inv) return { tone: "error", title: "Resumed — payment failed", description: `${b.note ?? "The card was declined"}. Invoice #${inv.number} for ${usd(inv.totalCents)} is past due: door access stays off until it is paid, and the card will be retried.` };
  if (b.outcome === "open" && inv) return { tone: "error", title: "Resumed — not charged", description: `${b.note ?? "There is no card on file."} Invoice #${inv.number} for ${usd(inv.totalCents)} is open on the Payments tab.` };
  return { tone: "info", title: "Membership resumed", description: b.note ?? undefined };
}

function UnfreezeModal({ sub, card, busy, onClose, onSubmit }: { sub: Sub; card: CardOnFile | null; busy: boolean; onClose: () => void; onSubmit: () => void }) {
  const period = periodWord(sub.billingCadence);
  const rateCents = sub.standing?.netPriceCents ?? sub.priceCents;
  const rate = rateCents > 0 ? `${usd(rateCents)} plus tax${sub.standing && sub.standing.netPriceCents !== sub.priceCents ? ", after their ongoing discounts" : ""}` : null;
  return (
    <Modal open onClose={onClose} title={`Unfreeze ${subName(sub)}`} description="The membership starts again today." footer={<Footer onClose={onClose} busy={busy} label={rate && card ? "Unfreeze and charge" : "Unfreeze"} onSubmit={onSubmit} />}>
      <div className="space-y-2 text-apple-sm text-apple-text-secondary">
        {!rate ? (
          <p>This membership has no charge, so nothing is billed.</p>
        ) : card ? (
          <p>Their card on file ({cardName(card)}) is charged today for a full {period} at their usual rate: <span className="font-medium text-apple-text">{rate}</span>.</p>
        ) : (
          <p>There is no card on file that can be charged, so an invoice for a full {period} at their usual rate (<span className="font-medium text-apple-text">{rate}</span>) is left open for them to pay. Door access goes off if it is not paid.</p>
        )}
        <p>Today becomes their renewal date: the next payment is a {period} from today.</p>
      </div>
    </Modal>
  );
}

/* ---------------- Visits ---------------- */
/** What uses a visit, in words. Any number of door opens and sign-ins on one calendar day is one visit. */
const visitRule = (v: Visits) =>
  v.counts === "bay"
    ? "A visit is a day they sign in on a bay. Opening the door doesn't use one, and signing in more than once on the same day counts once."
    : "A visit is a day they open the door or sign in on a bay. However many times they do that day, it counts once.";

function VisitsLine({ v }: { v: Visits }) {
  const tone = v.remaining > 0 ? "success" : v.extraVisitCents != null || !v.enforced ? "muted" : "warn";
  const head = v.kind === "pass" ? "Visits on this pass" : `Visits this cycle (${v.periodLabel})`;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-apple-xs text-apple-text-secondary">
      <span className="uppercase tracking-wide text-apple-text-tertiary">{head}</span>
      <Badge tone={tone} size="sm">{v.remaining} left</Badge>
      <span>{v.used} of {v.limit} used{v.added > 0 ? ` (${v.planLimit} included + ${v.added} added)` : ""}</span>
      {v.visitDays.length > 0 && <span className="text-apple-text-tertiary">· {v.visitDays.map(dayLabel).join(", ")}</span>}
      <span className="text-apple-text-tertiary" title={visitRule(v)}>· {v.counts === "bay" ? "counted by bay sign-in" : "counted by door check-in or bay sign-in"}</span>
      {v.kind === "period" && v.extraVisitCents != null && <span className="text-apple-text-tertiary">· further visits are billed at <Money cents={v.extraVisitCents} /> each</span>}
      {v.kind === "pass" && <span className="text-apple-text-tertiary">· {v.enforced ? `good through ${lastDayOf(v)} or until the visits are used` : `door access until ${fmtDateTime(v.periodEnd)}`}</span>}
    </div>
  );
}

function AddVisitsModal({ sub, visits: v, busy, onClose, onSubmit, onRemove }: { sub: Sub; visits: Visits; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void; onRemove: (grantId: string) => void }) {
  const isPass = v.kind === "pass";
  const today = todayInput();
  const plusDays = (days: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
  const [count, setCount] = React.useState("1");
  const [goodThrough, setGoodThrough] = React.useState(plusDays(30));
  const [reason, setReason] = React.useState("");
  const n = Number(count);
  const valid = Number.isInteger(n) && n >= 1 && n <= 31 && (!isPass || (!!goodThrough && goodThrough >= today));
  const where = isPass ? "on this pass" : "this cycle";
  return (
    <Modal
      open
      onClose={onClose}
      title={`Add visits to ${subName(sub)}`}
      description={isPass ? "Each added visit is one more day at the club on this pass." : `For the cycle they are in: ${v.periodLabel}. Added visits don't carry over to the next cycle.`}
      footer={<Footer onClose={onClose} busy={busy} label={valid ? `Add ${plural(n)}` : "Add visits"} disabled={!valid} onSubmit={() => onSubmit({ visits: n, reason: reason.trim() || undefined, goodThrough: isPass ? goodThrough : undefined })} />}
    >
      <div className="space-y-3">
        <div className="rounded-apple bg-apple-fill-secondary p-3 text-apple-sm space-y-1">
          <div className="flex justify-between"><span className="text-apple-text-secondary">Included{isPass ? " with the pass" : " with the plan"}</span><span>{plural(v.planLimit)}</span></div>
          {v.added > 0 && <div className="flex justify-between"><span className="text-apple-text-secondary">Already added</span><span>{plural(v.added)}</span></div>}
          <div className="flex justify-between"><span className="text-apple-text-secondary">Used {where}</span><span>{v.used}{v.visitDays.length ? ` (${v.visitDays.map(dayLabel).join(", ")})` : ""}</span></div>
          <div className="flex justify-between"><span className="text-apple-text-secondary">Left now</span><span className="font-medium">{v.remaining}</span></div>
          {valid && <div className="flex justify-between text-apple-green"><span>Left after adding</span><span className="font-medium">{Math.max(0, v.limit + n - v.used)}</span></div>}
        </div>
        <Input label="Visits to add" type="number" min={1} max={31} step={1} value={count} onChange={(e) => setCount(e.target.value)} hint={visitRule(v)} />
        {isPass && <Input label="Good through" type="date" min={today} value={goodThrough} onChange={(e) => setGoodThrough(e.target.value)} hint="The pass stays open through this day, or until the visits are used, whichever comes first. From now on the pass is limited to its visits." />}
        <Input label="Reason (optional)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Why they are getting them" />
        {!isPass && v.extraVisitCents != null && <p className="text-apple-xs text-apple-text-tertiary">Added visits are used before any further visit is billed at <Money cents={v.extraVisitCents} />.</p>}
        <p className="text-apple-xs text-apple-text-tertiary">Nothing is charged for added visits. Door access is updated straight away.</p>
        {v.grants.length > 0 && (
          <div className="space-y-1">
            <div className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">Added {where}</div>
            <ul className="divide-y divide-apple-divider rounded-apple border border-apple-border">
              {v.grants.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-2 px-3 py-2 text-apple-sm">
                  <span>+{plural(g.visits)} <span className="text-apple-text-tertiary">· {fmtDate(g.createdAt)}{g.createdBy ? ` · ${g.createdBy}` : ""}{g.reason ? ` · ${g.reason}` : ""}</span></span>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => onRemove(g.id)}>Remove</Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ---------------- Extend ---------------- */
function ExtendModal({ sub, busy, onClose, onSubmit }: { sub: Sub; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [days, setDays] = React.useState("30");
  const [charge, setCharge] = React.useState("");
  const [reason, setReason] = React.useState("");
  return (
    <Modal open onClose={onClose} title={`Extend ${subName(sub)}`} description={`Currently paid through ${fmtDate(sub.paidThroughDate)}.`} footer={<Footer onClose={onClose} busy={busy} label="Extend" disabled={!Number(days)} onSubmit={() => onSubmit({ days: Number(days), chargeCents: charge ? Math.round(Number(charge) * 100) : undefined, reason: reason || undefined })} />}>
      <div className="space-y-3">
        <Input label="Days" type="number" value={days} onChange={(e) => setDays(e.target.value)} hint="Negative values shorten the period" />
        <Input label="Charge ($)" type="number" min={0} step="0.01" value={charge} onChange={(e) => setCharge(e.target.value)} hint="Leave blank for a free extension" />
        <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

/* ---------------- Change plan ---------------- */
type Preview = {
  kind: "upgrade" | "downgrade" | "none";
  /** When it takes effect: an upgrade starts now and a downgrade at the next renewal, unless Starts says otherwise. */
  starts: "now" | "renewal";
  backdatedTo: string | null;
  /** A lower price starting now: what they have paid above it for the rest of the period. Not refunded automatically. */
  overpaidCents: number;
  currentPeriod: { start: string; end: string } | null;
  dueTodayCents: number;
  taxCents?: number;
  effectiveAt: string | null;
  current: { displayName: string; netPriceCents: number; billingCadence: string };
  target: { displayName: string; netPriceCents: number; guestCount: number; billingCadence: string };
  requiresCard: boolean;
  hasCard: boolean;
  periodDiscount: { label: string; savedCents: number; fullCents: number } | null;
  proration: { remainingDays: number; totalDays: number } | null;
  /** Every ongoing discount on the new price: the ones they already have plus the ones being added. */
  discount?: { label: string; name: string } | null;
  /** What the discounts added to this switch do. */
  adjustments?: {
    ongoing: { label: string; name: string; custom: boolean; perPeriodCents: number }[];
    signup: { label: string; name: string; custom: boolean; savedCents: number }[];
    proratedCents: number;
    signupSavedCents: number;
    signupUnused: boolean;
  } | null;
};
type StartChoice = "auto" | "now" | "period" | "date";
/** YYYY-MM-DD for a date input, in the viewer's own time zone (the server checks it against the club's). */
const inputDay = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** A row as the server expects it, or null while it is still being filled in. */
function discountPayload(r: DiscountRow): Record<string, unknown> | null {
  if (r.kind === "standard") return r.discountId ? { kind: "standard", discountId: r.discountId, timing: r.timing } : null;
  const n = Number(r.amount);
  if (!r.amount || !Number.isFinite(n) || n <= 0) return null;
  if (r.type === "PERCENT") return Number.isInteger(n) && n <= 100 ? { kind: "custom", type: "PERCENT", value: n, label: r.label.trim() || null, timing: r.timing } : null;
  return { kind: "custom", type: "FIXED", value: Math.round(n * 100), label: r.label.trim() || null, timing: r.timing };
}

/** The list of discounts a team member is adding (to a switch, or to a membership being added). */
function DiscountRowsEditor({ rows, setRows, options, planId, intro, signupLabel, ongoingLabel, ongoingBlocked, signupBlocked }: {
  rows: DiscountRow[];
  setRows: React.Dispatch<React.SetStateAction<DiscountRow[]>>;
  options: DiscountOption[];
  planId: string;
  intro: string;
  signupLabel: string;
  ongoingLabel: string;
  /** Why an ongoing discount can't be used here (a one-time purchase has no renewals), when it can't. */
  ongoingBlocked?: boolean;
  /** Nothing is billed up front, so a signup discount has nothing to come off. */
  signupBlocked?: boolean;
}) {
  const patch = (key: number, change: Partial<DiscountRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const addRow = () => setRows((rs) => [...rs, { key: rs.reduce((m, r) => Math.max(m, r.key), 0) + 1, kind: options.length ? "standard" : "custom", discountId: "", type: "PERCENT", amount: "", label: "", timing: signupBlocked && !ongoingBlocked ? "ongoing" : "signup" }]);
  const optionById = new Map(options.map((o) => [o.id, o]));
  const incomplete = rows.some((r) => discountPayload(r) === null);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-apple-sm font-medium text-apple-text">Discounts</div>
          <p className="text-apple-xs text-apple-text-tertiary">{intro}</p>
        </div>
        <Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap" iconLeft={<Plus className="h-3.5 w-3.5" />} disabled={rows.length >= MAX_SWITCH_DISCOUNTS} onClick={addRow}>Add discount</Button>
      </div>
      {rows.map((r, i) => {
        const opt = r.kind === "standard" ? optionById.get(r.discountId) : undefined;
        return (
          <div key={r.key} className="space-y-2 rounded-apple border border-apple-border p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">Discount {i + 1}</span>
              <button type="button" aria-label={`Remove discount ${i + 1}`} className="text-apple-text-tertiary hover:text-apple-red" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><XCircle className="h-4 w-4" /></button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Select label="Type" value={r.kind} onChange={(e) => patch(r.key, { kind: e.target.value as DiscountRow["kind"] })}>
                <option value="standard" disabled={!options.length}>Standard (from Discounts)</option>
                <option value="custom">Custom</option>
              </Select>
              <Select label="Applies" value={r.timing} onChange={(e) => patch(r.key, { timing: e.target.value as DiscountRow["timing"] })}>
                <option value="signup" disabled={!!signupBlocked}>{signupLabel}</option>
                <option value="ongoing" disabled={!!opt?.oneTime || !!ongoingBlocked}>{ongoingLabel}</option>
              </Select>
            </div>
            {r.kind === "standard" ? (
              <Select
                label="Discount"
                value={r.discountId}
                onChange={(e) => { const o = optionById.get(e.target.value); patch(r.key, { discountId: e.target.value, ...(o?.oneTime ? { timing: "signup" as const } : {}) }); }}
                hint={opt?.oneTime ? "A first-payment discount: it can only be a signup discount." : undefined}
              >
                <option value="">Choose a discount…</option>
                {options.map((o) => {
                  const wrongPlan = o.planIds.length > 0 && !o.planIds.includes(planId);
                  const taken = rows.some((x) => x.key !== r.key && x.kind === "standard" && x.discountId === o.id);
                  return <option key={o.id} value={o.id} disabled={wrongPlan || taken}>{o.name} — {o.terms}{wrongPlan ? " (not for this plan)" : ""}</option>;
                })}
              </Select>
            ) : (
              <div className="grid gap-2 sm:grid-cols-3">
                <Select label="Amount in" value={r.type} onChange={(e) => patch(r.key, { type: e.target.value as DiscountRow["type"], amount: "" })}>
                  <option value="PERCENT">Percent (%)</option>
                  <option value="FIXED">Dollars ($)</option>
                </Select>
                <Input label={r.type === "PERCENT" ? "Percent off" : "Dollars off"} type="number" min={0} max={r.type === "PERCENT" ? 100 : undefined} step={r.type === "PERCENT" ? 1 : 0.01} value={r.amount} onChange={(e) => patch(r.key, { amount: e.target.value })} placeholder={r.type === "PERCENT" ? "50" : "10.00"} />
                <Input label="Label (optional)" value={r.label} maxLength={80} onChange={(e) => patch(r.key, { label: e.target.value })} placeholder="Why they get it" />
              </div>
            )}
            {r.kind === "custom" && r.timing === "ongoing" && <p className="text-apple-xs text-apple-text-tertiary">Saved on the Discounts list for this member and this plan, so it can be ended later.</p>}
          </div>
        );
      })}
      {incomplete && <p className="text-apple-xs text-apple-orange">Finish or remove the discount that isn&apos;t filled in yet{rows.some((r) => r.kind === "custom" && r.type === "PERCENT" && r.amount && !Number.isInteger(Number(r.amount))) ? " (percent must be a whole number)" : ""}.</p>}
    </div>
  );
}

function ChangePlanModal({ sub, plans, busy, onClose, onSubmit }: { sub: Sub; plans: Plan[]; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const list = (plans.length ? plans : [sub.plan]).filter((p) => p.productType === "RECURRING" || p.id === sub.plan.id);
  const [newPlanId, setNewPlanId] = React.useState(sub.plan.id);
  const [guests, setGuests] = React.useState(sub.guestCount);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [options, setOptions] = React.useState<DiscountOption[]>([]);
  const [canDiscount, setCanDiscount] = React.useState(false);
  const [rows, setRows] = React.useState<DiscountRow[]>([]);
  const [starts, setStarts] = React.useState<StartChoice>("auto");
  const [startDate, setStartDate] = React.useState("");
  // The billing period they are in, kept from the last good preview so the choices stay put while a new one loads.
  const [period, setPeriod] = React.useState<{ start: string; end: string } | null>(null);
  const newPlan = list.find((p) => p.id === newPlanId) ?? sub.plan;
  const maxG = maxGuestsFor(newPlan);
  const guestCount = Math.min(guests, maxG);
  const payloads = rows.map(discountPayload);
  const incomplete = payloads.some((p) => p === null);
  const discounts = payloads.filter((p): p is Record<string, unknown> => p !== null);
  const discountsKey = JSON.stringify(discounts);
  const dateMissing = starts === "date" && !startDate;
  const startBody = starts === "auto" ? {} : { starts, ...(starts === "date" ? { startDate } : {}) };
  React.useEffect(() => {
    const t = setTimeout(() => {
      const extra = discountsKey !== "[]" ? `&discounts=${encodeURIComponent(discountsKey)}` : "";
      // Until a date is picked, show the standing rule rather than an error.
      const when = starts === "auto" || (starts === "date" && !startDate) ? "" : `&starts=${starts}${starts === "date" ? `&startDate=${encodeURIComponent(startDate)}` : ""}`;
      api<{ preview: Preview; canDiscount?: boolean; discountOptions?: DiscountOption[] }>(`/api/admin/memberships/${sub.id}/change-plan?planId=${encodeURIComponent(newPlanId)}&guestCount=${guestCount}${extra}${when}`)
        .then((r) => { setPreview(r.preview); setPreviewError(null); setCanDiscount(!!r.canDiscount); if (r.discountOptions) setOptions(r.discountOptions); setPeriod(r.preview.currentPeriod); })
        .catch((e) => { setPreview(null); setPreviewError(errMsg(e)); });
    }, 250);
    return () => clearTimeout(t);
  }, [sub.id, newPlanId, guestCount, discountsKey, starts, startDate]);

  const adj = preview?.adjustments ?? null;
  const cadence = preview?.target.billingCadence.toLowerCase().replace("ly", "") ?? "month";

  const changing = !!preview && preview.kind !== "none";
  const startsNow = changing && preview.starts === "now";
  // Money is only taken when the new price is higher and the switch starts now (today or backdated).
  const charging = startsNow && preview.kind === "upgrade";
  const backdated = startsNow && preview.backdatedTo ? fmtDate(preview.backdatedTo) : null;
  const daysNote = preview?.proration ? (backdated ? ` for ${preview.proration.remainingDays} of ${preview.proration.totalDays} days, from ${backdated}` : ` prorated (${preview.proration.remainingDays} of ${preview.proration.totalDays} days left)`) : "";
  const label = !changing
    ? "Switch membership"
    : charging && preview.dueTodayCents > 0
      ? `Charge $${(preview.dueTodayCents / 100).toFixed(2)} & switch`
      : !startsNow
        ? "Schedule for next renewal"
        : backdated
          ? `Switch from ${backdated}`
          : "Switch today";
  return (
    <Modal open onClose={onClose} title="Switch membership" description="Unless you choose otherwise under Starts, an upgrade (including adding a guest) starts today for the prorated difference, charged to the card on file, and a downgrade starts at the next renewal date." footer={<Footer onClose={onClose} busy={busy} label={label} disabled={!preview || preview.kind === "none" || incomplete || dateMissing} onSubmit={() => onSubmit({ newPlanId, guestCount, discounts, ...startBody })} />}>
      <div className="space-y-3">
        <Select label="Plan" value={newPlanId} onChange={(e) => { setNewPlanId(e.target.value); setGuests(0); }}>
          {list.map((p) => <option key={p.id} value={p.id}>{p.name} — {(p.priceCents / 100).toFixed(2)} / {p.billingCadence.toLowerCase()}{p.id === sub.plan.id ? " (current)" : ""}</option>)}
        </Select>
        {maxG > 0 && <GuestSelect plan={newPlan} value={guestCount} onChange={setGuests} />}

        <Select
          label="Starts"
          value={starts}
          onChange={(e) => { const v = e.target.value as StartChoice; setStarts(v); if (v === "date" && !startDate && period) setStartDate(inputDay(period.start)); }}
          hint={starts === "period" || starts === "date" ? "Backdated: they are charged the difference from that day to the end of the billing period, as if they had been on the new plan since then." : starts === "now" ? "Starts today even when the new price is lower. Nothing is refunded for the days already paid." : undefined}
        >
          <option value="auto">Standard: an upgrade today, a downgrade at the next renewal</option>
          <option value="now">Today, whichever way the price goes</option>
          <option value="period" disabled={!period}>Backdated to the start of this billing period{period ? ` (${fmtDate(period.start)})` : ""}</option>
          <option value="date" disabled={!period}>Backdated to another date in this billing period</option>
        </Select>
        {starts === "date" && <Input label="Counts from" type="date" min={period ? inputDay(period.start) : undefined} max={todayInput()} value={startDate} onChange={(e) => setStartDate(e.target.value)} />}

        {canDiscount && (
          <DiscountRowsEditor
            rows={rows}
            setRows={setRows}
            options={options}
            planId={newPlanId}
            intro="Signup: off today's charge, once. Ongoing: off every renewal, which lowers today's prorated charge too."
            signupLabel="Signup: today's charge only"
            ongoingLabel="Ongoing: every renewal"
          />
        )}

        {previewError && <p className="rounded-apple bg-apple-red/5 p-3 text-apple-sm text-apple-red">{previewError}</p>}
        {preview && (
          <div className="rounded-apple bg-apple-fill-secondary p-3 text-apple-sm space-y-1">
            <div className="flex justify-between"><span className="text-apple-text-secondary">Now</span><span>{preview.current.displayName} · <Money cents={preview.current.netPriceCents} /> / {preview.current.billingCadence.toLowerCase()}</span></div>
            <div className="flex justify-between"><span className="text-apple-text-secondary">New</span><span className="font-medium text-apple-text">{preview.target.displayName} · <Money cents={preview.target.netPriceCents} /> / {preview.target.billingCadence.toLowerCase()}</span></div>
            {preview.kind !== "none" && preview.discount && <p className="text-right text-apple-xs text-apple-text-secondary">New price includes ongoing {preview.discount.label} ({preview.discount.name})</p>}
            {adj?.ongoing.map((d, i) => <div key={`o${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Ongoing · {d.name} ({d.label})</span><span>−<Money cents={d.perPeriodCents} /> every {cadence}</span></div>)}
            {charging && adj && adj.signup.length > 0 && !adj.signupUnused && (
              <>
                <div className="flex justify-between"><span className="text-apple-text-secondary">{backdated ? `Difference${daysNote}` : `Prorated${preview.proration ? ` (${preview.proration.remainingDays} of ${preview.proration.totalDays} days left)` : ""}`}</span><span><Money cents={adj.proratedCents} /></span></div>
                {adj.signup.map((d, i) => <div key={`s${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Signup · {d.name} ({d.label})</span><span>−<Money cents={d.savedCents} /></span></div>)}
                {preview.taxCents ? <div className="flex justify-between text-apple-xs text-apple-text-secondary"><span>Sales tax</span><span><Money cents={preview.taxCents} /></span></div> : null}
                <div className="flex justify-between"><span className="text-apple-text-secondary">Due today</span><span className="font-medium"><Money cents={preview.dueTodayCents} /></span></div>
              </>
            )}
            {charging && !(adj && adj.signup.length > 0 && !adj.signupUnused) && <div className="flex justify-between gap-3"><span className="text-apple-text-secondary">Due today</span><span className="text-right font-medium"><Money cents={preview.dueTodayCents} />{daysNote}{preview.taxCents ? `, incl. $${(preview.taxCents / 100).toFixed(2)} tax` : ""}</span></div>}
            {charging && preview.periodDiscount && <p className="text-apple-xs text-apple-green">This period&apos;s discount ({preview.periodDiscount.label}) applies to the upgrade: <Money cents={preview.periodDiscount.fullCents} /> becomes <Money cents={preview.periodDiscount.fullCents - preview.periodDiscount.savedCents} />{adj?.signupSavedCents ? " before signup discounts" : ""}{preview.taxCents ? " before tax" : ""}.</p>}
            {changing && !startsNow && <p className="text-apple-xs text-apple-text-secondary">Starts {preview.effectiveAt ? fmtDate(preview.effectiveAt) : "at the next renewal"}. Nothing is charged today.{adj?.ongoing.length ? " Ongoing discounts start with that renewal." : ""} To switch them now instead, change Starts.</p>}
            {startsNow && !charging && (
              <p className="text-apple-xs text-apple-text-secondary">
                Starts today{backdated ? `, counted from ${backdated}` : ""}. Nothing is charged and nothing is refunded.
                {preview.overpaidCents > 0 ? <> They have already paid <Money cents={preview.overpaidCents} /> above the new price for {preview.proration ? `${preview.proration.remainingDays} of ${preview.proration.totalDays} days` : "the rest"} of this billing period. To give it back, refund it from the Payments tab.</> : null}
              </p>
            )}
            {startsNow && newPlan.id !== sub.plan.id && newPlan.visitsPerPeriod != null && <p className="text-apple-xs text-apple-orange">{newPlan.name} includes {plural(newPlan.visitsPerPeriod)} a {newPlan.visitPeriod === "ROLLING_WEEK" ? "week" : "month"}. Visits they have already made this cycle count toward it.</p>}
            {adj?.signupUnused && <p className="text-apple-xs text-apple-orange">Nothing is charged today, so the signup discount{adj.signup.length === 1 ? " has" : "s have"} nothing to come off. {preview.kind === "downgrade" ? "Make it ongoing to lower the renewals, or remove it." : "Remove it, or make it ongoing to lower the renewals."}</p>}
            {preview.kind === "none" && <p className="text-apple-xs text-apple-text-tertiary">That&apos;s already their current plan.</p>}
            {preview.requiresCard && !preview.hasCard && <p className="text-apple-xs text-apple-orange">No card on file — add one on the Payments tab first.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ---------------- Guests ---------------- */
function GuestSelect({ plan, value, onChange }: { plan: Plan; value: number; onChange: (n: number) => void }) {
  const max = maxGuestsFor(plan);
  const isDayPass = plan.productType === "DAY_PASS";
  return (
    <Select label={isDayPass ? "Guests today" : "Guests on every visit"} value={String(value)} onChange={(e) => onChange(Number(e.target.value))} hint={isDayPass ? "Tiered guest pricing from the plan." : `Added to the price every ${plan.billingCadence.toLowerCase().replace("ly", "")}.`}>
      {Array.from({ length: max + 1 }, (_, n) => (
        <option key={n} value={n}>
          {n === 0 ? "No guests" : n === 1 ? "1 guest" : `${n} guests`}{n > 0 ? ` (+$${(guestCentsFor(plan, n) / 100).toFixed(2)})` : ""}
        </option>
      ))}
    </Select>
  );
}

/* ---------------- Edit membership ---------------- */
function EditModal({ sub, busy, onClose, onSubmit }: { sub: Sub; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const max = maxGuestsFor(sub.plan);
  const [guests, setGuests] = React.useState(sub.guestCount);
  const [price, setPrice] = React.useState("");
  const [autoRenew, setAutoRenew] = React.useState(sub.autoRenew);
  const [clearCommitment, setClearCommitment] = React.useState(false);
  const basePrice = sub.priceCents - sub.guestCents;
  const recomputed = Math.max(0, basePrice + guestCentsFor(sub.plan, guests));
  const guestsChanged = guests !== sub.guestCount;
  const hasCommitment = !!sub.commitmentEndsAt;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${subName(sub)}`}
      description="Adjust guests, price or auto-renew without changing the plan. Takes effect on the next invoice."
      footer={<Footer onClose={onClose} busy={busy} label="Save" onSubmit={() => onSubmit({ guestCount: guestsChanged ? guests : undefined, priceCents: price ? Math.round(Number(price) * 100) : undefined, autoRenew: autoRenew !== sub.autoRenew ? autoRenew : undefined, clearCommitment })} />}
    >
      <div className="space-y-3">
        {max > 0 ? (
          <GuestSelect plan={sub.plan} value={Math.min(guests, max)} onChange={setGuests} />
        ) : (
          sub.guestCount > 0 && <p className="text-apple-xs text-apple-text-tertiary">This plan no longer offers guests; the current {sub.guestCount} guest{sub.guestCount === 1 ? "" : "s"} stay until changed via a plan change.</p>
        )}
        <Input
          label="Price per period ($)"
          type="number"
          min={0}
          step="0.01"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          placeholder={(recomputed / 100).toFixed(2)}
          hint={guestsChanged ? `Leave blank to keep the member's base rate ($${(basePrice / 100).toFixed(2)}) and update the guest portion → $${(recomputed / 100).toFixed(2)}.` : `Currently $${(sub.priceCents / 100).toFixed(2)}. Leave blank to keep.`}
        />
        <Checkbox label="Auto-renew" checked={autoRenew} onChange={setAutoRenew} hint="When off, the membership ends at the paid-through date instead of invoicing again." />
        {hasCommitment && (
          <Checkbox label="Clear promotional minimum term" checked={clearCommitment} onChange={setClearCommitment} hint={`Minimum term runs through ${fmtDate(sub.commitmentEndsAt)}${sub.earlyCancelFeeCents ? ` with a $${(sub.earlyCancelFeeCents / 100).toFixed(2)} early-cancellation fee` : ""}. Clearing it waives the fee.`} />
        )}
      </div>
    </Modal>
  );
}
