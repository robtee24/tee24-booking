"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { BadgeCheck, CalendarPlus, ExternalLink, FileCheck, Pause, Pencil, Play, Plus, RotateCcw, Shuffle, Users, XCircle } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, Input, Modal, Money, Select, StatusBadge, Textarea, useToast } from "@/components/ui";
import { Checkbox, ErrorBanner, LoadingRows, api, errMsg, fmtDate, todayInput } from "./shared";
import { earlyCancelFeeDue, guestCentsFor, maxGuestsFor, membershipDisplayName } from "@/lib/membership-pricing";

type Plan = {
  id: string; name: string; priceCents: number; signupFeeCents: number; billingCadence: string; productType: string; category: string | null; durationDays: number | null;
  guestAddonCents: number | null; maxGuests: number; dayPassGuestPricing: unknown;
};
type Sub = {
  id: string; status: string; startDate: string; endDate: string | null; paidThroughDate: string | null; nextInvoiceDate: string | null; priceCents: number; billingCadence: string;
  cancelScheduledFor: string | null; cancellationReason: string | null; cancellationNotes: string | null; cancelledAt: string | null;
  freezeStartDate: string | null; freezeResumeDate: string | null; freezeReason: string | null; freezeFeeCents: number | null; autoRenew: boolean;
  guestCount: number; guestCents: number; promoDiscountId: string | null; commitmentMonths: number | null; commitmentEndsAt: string | null; earlyCancelFeeCents: number | null;
  promo?: { id: string; code: string; name: string; label: string } | null;
  /** Ongoing discounts renewals are billed with, and the price after them. */
  standing?: { discounts: { id: string; code: string; name: string; label: string }[]; netPriceCents: number } | null;
  pendingChange?: { displayName: string; priceCents: number; effectiveAt: string } | null;
  plan: Plan;
};
type Upload = { id: string; kind: string; label: string | null; mimeType: string; sizeBytes: number; status: string; createdAt: string; reviewedAt: string | null; reviewNotes: string | null; discountId: string | null };

const subName = (s: Sub) => membershipDisplayName(s.plan.name, s.guestCount, s.plan.productType);

const CURRENT = new Set(["ACTIVE", "PENDING", "FROZEN", "FREEZE_SCHEDULED", "CANCEL_SCHEDULED", "COMP"]);
const CANCEL_REASONS = ["Moving", "Too expensive", "Not using enough", "Injury / health", "Schedule change", "Dissatisfied", "Switching gyms", "Other"];

type ModalKind = null | { kind: "add" } | { kind: "cancel" | "freeze" | "extend" | "change" | "edit"; sub: Sub };

export function MembershipsTab({ memberId }: { slug: string; memberId: string }) {
  const { toast } = useToast();
  const router = useRouter();
  const [data, setData] = React.useState<{ subscriptions: Sub[]; plans: Plan[] } | null>(null);
  const [uploads, setUploads] = React.useState<Upload[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<ModalKind>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  // Arriving from Cancellation Requests ("Review & cancel"): open the cancel dialog for that membership once.
  const autoOpened = React.useRef(false);
  const load = React.useCallback(() => {
    setError(null);
    api<{ subscriptions: Sub[]; plans: Plan[] }>(`/api/admin/members/${memberId}/subscriptions`)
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
                  <Button size="sm" variant="secondary" iconLeft={<Play className="h-3.5 w-3.5" />} loading={busy === "unfreeze"} onClick={() => void run("unfreeze", () => api(`/api/admin/memberships/${s.id}/freeze`, { method: "DELETE" }), "Membership resumed")}>
                    Unfreeze
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" iconLeft={<Pause className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "freeze", sub: s })}>Freeze</Button>
                )}
                <Button size="sm" variant="secondary" iconLeft={<CalendarPlus className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "extend", sub: s })}>Extend</Button>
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

      {modal?.kind === "add" && <AddMembershipModal plans={data.plans} busy={busy === "add"} onClose={() => setModal(null)} onSubmit={(body) => run("add", () => api(`/api/admin/members/${memberId}/subscriptions`, { method: "POST", json: body }), "Membership added")} />}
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
      {modal?.kind === "extend" && <ExtendModal sub={modal.sub} busy={busy === "extend"} onClose={() => setModal(null)} onSubmit={(body) => run("extend", () => api(`/api/admin/memberships/${modal.sub.id}/extend`, { method: "POST", json: body }), "Membership extended")} />}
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
function AddMembershipModal({ plans, busy, onClose, onSubmit }: { plans: Plan[]; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [planId, setPlanId] = React.useState(plans[0]?.id ?? "");
  const [startDate, setStartDate] = React.useState(todayInput());
  const [price, setPrice] = React.useState("");
  const [comp, setComp] = React.useState(false);
  const [activate, setActivate] = React.useState(true);
  const [guests, setGuests] = React.useState(0);
  const plan = plans.find((p) => p.id === planId);
  const maxG = plan ? maxGuestsFor(plan) : 0;
  const guestCount = Math.min(guests, maxG);
  const computed = plan ? plan.priceCents + guestCentsFor(plan, guestCount) : 0;
  return (
    <Modal open onClose={onClose} title="Add membership" description="Starts the plan on this member's account." footer={<Footer onClose={onClose} busy={busy} label="Add membership" disabled={!planId} onSubmit={() => onSubmit({ planId, startDate, guestCount, priceOverrideCents: price ? Math.round(Number(price) * 100) : undefined, comp, activate })} />}>
      <div className="space-y-3">
        <Select label="Plan" value={planId} onChange={(e) => { setPlanId(e.target.value); setGuests(0); }}>
          {plans.length === 0 && <option value="">No plans available</option>}
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {(p.priceCents / 100).toFixed(2)} / {p.billingCadence.toLowerCase()}</option>)}
        </Select>
        {plan && maxG > 0 && <GuestSelect plan={plan} value={guestCount} onChange={setGuests} />}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Start date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          <Input label="Price override ($)" type="number" min={0} step="0.01" placeholder={plan ? (computed / 100).toFixed(2) : ""} value={price} onChange={(e) => setPrice(e.target.value)} hint={guestCount > 0 ? `Leave blank for plan + guests ($${(computed / 100).toFixed(2)})` : "Leave blank for plan price"} disabled={comp} />
        </div>
        <Checkbox label="Complimentary (no billing)" checked={comp} onChange={setComp} hint="Requires the comp permission" />
        <Checkbox label="Activate immediately" checked={activate} onChange={setActivate} hint="Uncheck to leave Pending until first payment" />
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
type DiscountOption = { id: string; code: string; name: string; label: string; terms: string; oneTime: boolean; planIds: string[] };
type DiscountRow = { key: number; kind: "standard" | "custom"; discountId: string; type: "PERCENT" | "FIXED"; amount: string; label: string; timing: "signup" | "ongoing" };
const MAX_SWITCH_DISCOUNTS = 8;

/** A row as the server expects it, or null while it is still being filled in. */
function discountPayload(r: DiscountRow): Record<string, unknown> | null {
  if (r.kind === "standard") return r.discountId ? { kind: "standard", discountId: r.discountId, timing: r.timing } : null;
  const n = Number(r.amount);
  if (!r.amount || !Number.isFinite(n) || n <= 0) return null;
  if (r.type === "PERCENT") return Number.isInteger(n) && n <= 100 ? { kind: "custom", type: "PERCENT", value: n, label: r.label.trim() || null, timing: r.timing } : null;
  return { kind: "custom", type: "FIXED", value: Math.round(n * 100), label: r.label.trim() || null, timing: r.timing };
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
  const nextKey = React.useRef(1);
  const newPlan = list.find((p) => p.id === newPlanId) ?? sub.plan;
  const maxG = maxGuestsFor(newPlan);
  const guestCount = Math.min(guests, maxG);
  const payloads = rows.map(discountPayload);
  const incomplete = payloads.some((p) => p === null);
  const discounts = payloads.filter((p): p is Record<string, unknown> => p !== null);
  const discountsKey = JSON.stringify(discounts);
  React.useEffect(() => {
    const t = setTimeout(() => {
      const extra = discountsKey !== "[]" ? `&discounts=${encodeURIComponent(discountsKey)}` : "";
      api<{ preview: Preview; canDiscount?: boolean; discountOptions?: DiscountOption[] }>(`/api/admin/memberships/${sub.id}/change-plan?planId=${encodeURIComponent(newPlanId)}&guestCount=${guestCount}${extra}`)
        .then((r) => { setPreview(r.preview); setPreviewError(null); setCanDiscount(!!r.canDiscount); if (r.discountOptions) setOptions(r.discountOptions); })
        .catch((e) => { setPreview(null); setPreviewError(errMsg(e)); });
    }, 250);
    return () => clearTimeout(t);
  }, [sub.id, newPlanId, guestCount, discountsKey]);

  const patch = (key: number, change: Partial<DiscountRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const addRow = () => setRows((rs) => [...rs, { key: nextKey.current++, kind: options.length ? "standard" : "custom", discountId: "", type: "PERCENT", amount: "", label: "", timing: "signup" }]);
  const optionById = new Map(options.map((o) => [o.id, o]));
  const adj = preview?.adjustments ?? null;
  const cadence = preview?.target.billingCadence.toLowerCase().replace("ly", "") ?? "month";

  const label = preview?.kind === "upgrade" && preview.dueTodayCents > 0
    ? `Charge $${(preview.dueTodayCents / 100).toFixed(2)} & switch`
    : preview?.kind === "downgrade"
      ? "Schedule for next renewal"
      : preview?.kind === "upgrade"
        ? "Switch today"
        : "Switch membership";
  return (
    <Modal open onClose={onClose} title="Switch membership" description="An upgrade (including adding a guest) starts today and the prorated difference is charged to the card on file. A downgrade starts at the next renewal date." footer={<Footer onClose={onClose} busy={busy} label={label} disabled={!preview || preview.kind === "none" || incomplete} onSubmit={() => onSubmit({ newPlanId, guestCount, discounts })} />}>
      <div className="space-y-3">
        <Select label="Plan" value={newPlanId} onChange={(e) => { setNewPlanId(e.target.value); setGuests(0); }}>
          {list.map((p) => <option key={p.id} value={p.id}>{p.name} — {(p.priceCents / 100).toFixed(2)} / {p.billingCadence.toLowerCase()}{p.id === sub.plan.id ? " (current)" : ""}</option>)}
        </Select>
        {maxG > 0 && <GuestSelect plan={newPlan} value={guestCount} onChange={setGuests} />}

        {canDiscount && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-apple-sm font-medium text-apple-text">Discounts</div>
                <p className="text-apple-xs text-apple-text-tertiary">Signup: off today&apos;s charge, once. Ongoing: off every renewal, which lowers today&apos;s prorated charge too.</p>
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
                      <option value="signup">Signup: today&apos;s charge only</option>
                      <option value="ongoing" disabled={!!opt?.oneTime}>Ongoing: every renewal</option>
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
                        const wrongPlan = o.planIds.length > 0 && !o.planIds.includes(newPlanId);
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
        )}

        {previewError && <p className="rounded-apple bg-apple-red/5 p-3 text-apple-sm text-apple-red">{previewError}</p>}
        {preview && (
          <div className="rounded-apple bg-apple-fill-secondary p-3 text-apple-sm space-y-1">
            <div className="flex justify-between"><span className="text-apple-text-secondary">Now</span><span>{preview.current.displayName} · <Money cents={preview.current.netPriceCents} /> / {preview.current.billingCadence.toLowerCase()}</span></div>
            <div className="flex justify-between"><span className="text-apple-text-secondary">New</span><span className="font-medium text-apple-text">{preview.target.displayName} · <Money cents={preview.target.netPriceCents} /> / {preview.target.billingCadence.toLowerCase()}</span></div>
            {preview.kind !== "none" && preview.discount && <p className="text-right text-apple-xs text-apple-text-secondary">New price includes ongoing {preview.discount.label} ({preview.discount.name})</p>}
            {adj?.ongoing.map((d, i) => <div key={`o${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Ongoing · {d.name} ({d.label})</span><span>−<Money cents={d.perPeriodCents} /> every {cadence}</span></div>)}
            {preview.kind === "upgrade" && adj && adj.signup.length > 0 && !adj.signupUnused && (
              <>
                <div className="flex justify-between"><span className="text-apple-text-secondary">Prorated{preview.proration ? ` (${preview.proration.remainingDays} of ${preview.proration.totalDays} days left)` : ""}</span><span><Money cents={adj.proratedCents} /></span></div>
                {adj.signup.map((d, i) => <div key={`s${i}`} className="flex justify-between text-apple-xs text-apple-green"><span>Signup · {d.name} ({d.label})</span><span>−<Money cents={d.savedCents} /></span></div>)}
                {preview.taxCents ? <div className="flex justify-between text-apple-xs text-apple-text-secondary"><span>Sales tax</span><span><Money cents={preview.taxCents} /></span></div> : null}
                <div className="flex justify-between"><span className="text-apple-text-secondary">Due today</span><span className="font-medium"><Money cents={preview.dueTodayCents} /></span></div>
              </>
            )}
            {preview.kind === "upgrade" && !(adj && adj.signup.length > 0 && !adj.signupUnused) && <div className="flex justify-between"><span className="text-apple-text-secondary">Due today</span><span className="font-medium"><Money cents={preview.dueTodayCents} /> prorated{preview.proration ? ` (${preview.proration.remainingDays} of ${preview.proration.totalDays} days left)` : ""}{preview.taxCents ? `, incl. $${(preview.taxCents / 100).toFixed(2)} tax` : ""}</span></div>}
            {preview.kind === "upgrade" && preview.periodDiscount && <p className="text-apple-xs text-apple-green">This period&apos;s discount ({preview.periodDiscount.label}) applies to the upgrade: <Money cents={preview.periodDiscount.fullCents} /> becomes <Money cents={preview.periodDiscount.fullCents - preview.periodDiscount.savedCents} />{adj?.signupSavedCents ? " before signup discounts" : ""}{preview.taxCents ? " before tax" : ""}.</p>}
            {preview.kind === "downgrade" && <p className="text-apple-xs text-apple-text-secondary">Starts {preview.effectiveAt ? fmtDate(preview.effectiveAt) : "at the next renewal"}. Nothing is charged today.{adj?.ongoing.length ? " Ongoing discounts start with that renewal." : ""}</p>}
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
