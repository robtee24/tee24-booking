"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronUp, CreditCard, Plus, Receipt, RefreshCw, Trash2, Undo2, Wallet } from "lucide-react";
import { CardForm } from "@/components/payments/CardForm";
import type { SquarePublicConfig } from "@/lib/square";
import type { CardAccountInfo } from "@/lib/card-account";
import { canRemoveCard } from "@/lib/card-health";
import { adminRoutes } from "@/lib/admin/routes";
import { Badge, Button, Card, CardHeader, EmptyState, Input, Modal, Money, Select, StatusBadge, Textarea, formatMoney, useToast } from "@/components/ui";
import { RETRY_STATUSES } from "@/components/admin/billing/invoice-row";
import { Checkbox, ErrorBanner, LoadingRows, api, errMsg, fmtDate, fmtDateTime, todayInput } from "./shared";

type Refund = { id: string; amountCents: number; status: string; reason: string | null; createdAt: string };
type Charge = { id: string; status: string; amountCents: number; squarePaymentId: string | null; paymentMethodId?: string | null; idempotencyKey?: string | null; failureReason: string | null; createdAt: string; refunds: Refund[] };
type Line = { id: string; description: string; quantity: number; unitCents: number; totalCents: number };
type Invoice = {
  id: string; number: number; status: string; dueDate: string; paidAt: string | null; description: string | null;
  subtotalCents: number; discountCents: number; taxCents: number; refundedCents: number; totalCents: number; adminNotes: string | null; lastFailureReason: string | null; payToken: string | null;
  lineItems: Line[]; charges: Charge[]; subscription: { id: string; plan: { name: string } } | null;
};
type PM = { id: string; brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null; isDefault: boolean; status: string; source: string; squareCardId?: string | null; account?: CardAccountInfo };
type Credit = { id: string; type: string; amountCents: number; reason: string | null; createdAt: string };
/** The card a retry charges: the one the member is billed on. Null when they have no card that can be charged. */
type RetryCard = { id: string; brand: string | null; last4: string | null };
type Data = { invoices: Invoice[]; creditBalanceCents: number; credits: Credit[]; paymentMethods: PM[]; /** Has a membership or an unpaid invoice, so their last chargeable card stays. */ cardRequired?: boolean; retryCard?: RetryCard | null; summary: { outstandingCents: number; overdueCents: number; dueNowCents?: number; counts: Record<string, number> }; taxRateBps: number };

const FILTERS = [
  { value: "ALL", label: "All" },
  { value: "OPEN", label: "Open" },
  { value: "PAID", label: "Paid" },
  { value: "PAST_DUE", label: "Past due" },
  { value: "FAILED", label: "Failed" },
  { value: "REFUNDED", label: "Refunded" },
  { value: "CANCELLED", label: "Cancelled" },
];

type ModalKind = null | { kind: "charge" } | { kind: "credit" } | { kind: "addCard" } | { kind: "removeCard"; pm: PM } | { kind: "markPaid"; inv: Invoice } | { kind: "cancel"; inv: Invoice } | { kind: "refund"; charge: Charge; inv: Invoice } | { kind: "retry"; inv: Invoice };

const cardLabel = (c: { brand: string | null; last4: string | null }) => `${c.brand ?? "Card"} •••• ${c.last4 ?? ""}`;
/** What is still owed on an invoice. */
const owed = (inv: Invoice) => inv.totalCents - inv.refundedCents;

export function PaymentsTab({ slug, memberId }: { slug: string; memberId: string }) {
  const { toast } = useToast();
  const router = useRouter();
  const [filter, setFilter] = React.useState("ALL");
  const [data, setData] = React.useState<Data | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  const [modal, setModal] = React.useState<ModalKind>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => {
    setError(null);
    api<Data>(`/api/admin/members/${memberId}/invoices?status=${filter}`).then(setData).catch((e) => setError(errMsg(e)));
  }, [memberId, filter]);
  React.useEffect(load, [load]);

  async function run(fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      const r = (await fn()) as { chargeError?: string | null } | null;
      if (r?.chargeError) toast({ tone: "info", title: "Invoice created, card charge failed", description: String(r.chargeError) });
      else toast({ tone: "success", title: success });
      setModal(null);
      load();
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Action failed", description: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  /** Charge an overdue invoice again on the member's card, and say plainly whether the money came in. */
  async function retry(inv: Invoice) {
    setBusy(true);
    try {
      const r = await api<{ paid: boolean; card: RetryCard | null; error: string | null }>(`/api/admin/members/${memberId}/invoices/${inv.id}/retry`, { method: "POST" });
      const card = r.card ? cardLabel(r.card) : "the card on file";
      if (r.paid) toast({ tone: "success", title: "Payment received", description: `${formatMoney(owed(inv))} on ${card} · invoice #${inv.number}` });
      else toast({ tone: "error", title: "Payment declined", description: `${card}: ${r.error ?? "the card was not approved"}` });
      setModal(null);
      load();
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Retry failed", description: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function setDefaultPm(paymentMethodId: string) {
    await run(() => api(`/api/admin/members/${memberId}/payment-methods`, { method: "POST", json: { paymentMethodId } }), "Default card updated");
  }

  if (error) return <ErrorBanner message={error} onRetry={load} />;
  if (!data) return <LoadingRows n={3} />;

  const retryCard = data.retryCard ?? null;
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-apple-lg font-semibold text-apple-text">Payments</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" iconLeft={<Wallet className="h-4 w-4" />} onClick={() => setModal({ kind: "credit" })}>Add credit</Button>
          <Button iconLeft={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: "charge" })}>New charge</Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <div className="text-apple-xs uppercase tracking-wide text-apple-text-tertiary">Outstanding</div>
          <Money cents={data.summary.outstandingCents} className="mt-1 block text-apple-xl font-semibold text-apple-text" />
        </Card>
        <Card>
          <div className="text-apple-xs uppercase tracking-wide text-apple-text-tertiary">Overdue</div>
          <Money cents={data.summary.overdueCents} className={`mt-1 block text-apple-xl font-semibold ${data.summary.overdueCents > 0 ? "text-apple-red" : "text-apple-text"}`} />
        </Card>
        <Card>
          <div className="text-apple-xs uppercase tracking-wide text-apple-text-tertiary">Account credit</div>
          <Money cents={data.creditBalanceCents} className="mt-1 block text-apple-xl font-semibold text-apple-green" />
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Cards on file"
          subtitle="The default card is the one charged for the membership and invoices. Add a card to replace it, or pick another card as the default."
          action={<Button size="sm" variant="secondary" iconLeft={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: "addCard" })}>Add card</Button>}
        />
        {data.paymentMethods.length === 0 ? (
          <p className="mt-3 text-apple-sm text-apple-text-tertiary">No card on file. Add one here, or send the member an account access link so they can add their own.</p>
        ) : (
          <ul className="mt-3 divide-y divide-apple-divider">
            {data.paymentMethods.map((pm) => (
              <li key={pm.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-apple-sm">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <CreditCard className="h-4 w-4 shrink-0 text-apple-text-tertiary" />
                  <span className="text-apple-text">{pm.brand ?? pm.source} •••• {pm.last4}</span>
                  {pm.expMonth && pm.expYear && <span className="text-apple-xs text-apple-text-tertiary">exp {String(pm.expMonth).padStart(2, "0")}/{String(pm.expYear).slice(-2)}</span>}
                  {pm.status !== "ACTIVE" && <StatusBadge status={pm.status} size="sm" />}
                  {pm.squareCardId === null && (
                    <span className="text-apple-xs text-apple-text-tertiary" title="This card came over from GymDesk as a record only (brand and last 4). The console has no way to charge it; add the card here to charge it.">
                      Record only · can&apos;t be charged here
                    </span>
                  )}
                  {pm.squareCardId != null && pm.account && <CardAccountNote account={pm.account} />}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {pm.isDefault ? <Badge tone="info" size="sm">Default</Badge> : <Button size="sm" variant="ghost" onClick={() => void setDefaultPm(pm.id)} disabled={busy}>Make default</Button>}
                  <Button size="sm" variant="ghost" iconLeft={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "removeCard", pm })} disabled={busy} aria-label={`Remove card ending ${pm.last4 ?? ""}`}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card padded={false}>
        <div className="flex flex-col gap-2 border-b border-apple-divider p-4 sm:flex-row sm:items-center sm:justify-between">
          <CardHeader title="Invoices" />
          <div className="-mx-1 flex gap-1 overflow-x-auto px-1">
            {FILTERS.map((f) => (
              <button key={f.value} type="button" onClick={() => setFilter(f.value)} className={`shrink-0 rounded-apple-pill px-3 py-1 text-apple-xs font-medium ${filter === f.value ? "bg-apple-text text-white" : "bg-apple-fill-secondary text-apple-text-secondary hover:text-apple-text"}`}>
                {f.label}{f.value !== "ALL" && f.value !== "OPEN" && data.summary.counts[f.value] ? ` ${data.summary.counts[f.value]}` : ""}
              </button>
            ))}
          </div>
        </div>
        {data.invoices.length === 0 ? (
          <div className="p-4"><EmptyState icon={<Receipt className="h-5 w-5" />} title="No invoices" description="Charges and recurring invoices will appear here." /></div>
        ) : (
          <ul className="divide-y divide-apple-divider">
            {data.invoices.map((inv) => {
              const open = expanded.has(inv.id);
              const canMarkPaid = ["SCHEDULED", "PAST_DUE", "FAILED"].includes(inv.status);
              const refundable = inv.charges.filter((c) => c.status === "SUCCEEDED" || c.status === "PARTIALLY_REFUNDED");
              const canRetry = RETRY_STATUSES.includes(inv.status);
              return (
                <li key={inv.id}>
                  <div className="flex items-center hover:bg-apple-fill-secondary/50">
                  <button type="button" onClick={() => toggle(inv.id)} aria-expanded={open} className="flex min-w-0 flex-1 items-center justify-between gap-3 px-4 py-3 text-left">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-apple-sm">
                        <span className="font-medium text-apple-text">#{inv.number}</span>
                        <span className="truncate text-apple-text-secondary">{inv.description ?? inv.subscription?.plan.name ?? "Invoice"}</span>
                      </div>
                      <div className="text-apple-xs text-apple-text-tertiary">
                        Due {fmtDate(inv.dueDate)}{inv.paidAt ? ` · Paid ${fmtDate(inv.paidAt)}` : ""}{inv.lastFailureReason ? ` · ${inv.lastFailureReason}` : ""}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <Money cents={inv.totalCents} className="text-apple-sm font-medium text-apple-text" />
                      <StatusBadge status={inv.status} size="sm" />
                      {open ? <ChevronUp className="h-4 w-4 text-apple-text-tertiary" /> : <ChevronDown className="h-4 w-4 text-apple-text-tertiary" />}
                    </div>
                  </button>
                  {canRetry && !open && (
                    // Beside the row, not inside it: the row itself opens the invoice. Once the invoice is open the button is with its other actions.
                    <div className="shrink-0 pr-4">
                      <Button
                        size="sm"
                        variant="secondary"
                        iconLeft={<RefreshCw className="h-3.5 w-3.5" />}
                        disabled={!retryCard || busy}
                        title={retryCard ? `Charge ${cardLabel(retryCard)} now` : "No card on file that can be charged. Add a card first, or mark the invoice paid."}
                        aria-label={`Retry payment for invoice ${inv.number}`}
                        onClick={() => setModal({ kind: "retry", inv })}
                      >
                        Retry
                      </Button>
                    </div>
                  )}
                  </div>
                  {open && (
                    <div className="space-y-3 bg-apple-fill-secondary/40 px-4 py-3 text-apple-sm">
                      <table className="w-full text-apple-sm">
                        <tbody>
                          {inv.lineItems.map((l) => (
                            <tr key={l.id}>
                              <td className="py-0.5 text-apple-text">{l.description}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</td>
                              <td className="py-0.5 text-right"><Money cents={l.totalCents} /></td>
                            </tr>
                          ))}
                          {inv.discountCents > 0 && <tr><td className="py-0.5 text-apple-text-secondary">Discount</td><td className="py-0.5 text-right text-apple-green">−<Money cents={inv.discountCents} /></td></tr>}
                          {inv.taxCents > 0 && <tr><td className="py-0.5 text-apple-text-secondary">Tax</td><td className="py-0.5 text-right"><Money cents={inv.taxCents} /></td></tr>}
                          {inv.refundedCents > 0 && <tr><td className="py-0.5 text-apple-text-secondary">Refunded</td><td className="py-0.5 text-right text-apple-red">−<Money cents={inv.refundedCents} /></td></tr>}
                          <tr className="border-t border-apple-divider"><td className="pt-1 font-semibold text-apple-text">Total</td><td className="pt-1 text-right font-semibold"><Money cents={inv.totalCents} /></td></tr>
                        </tbody>
                      </table>

                      {inv.charges.length > 0 && (
                        <div>
                          <div className="mb-1 text-apple-xs uppercase tracking-wide text-apple-text-tertiary">Charges</div>
                          <ul className="space-y-1">
                            {inv.charges.map((c) => (
                              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <StatusBadge status={c.status} size="sm" />
                                  <span className="text-apple-text-secondary">{fmtDateTime(c.createdAt)}</span>
                                  <span className="text-apple-xs text-apple-text-tertiary">{c.squarePaymentId ? "card" : c.idempotencyKey?.startsWith("gymdesk-pay:") ? "card, taken by GymDesk" : "manual"}</span>
                                  {c.failureReason && <span className="text-apple-xs text-apple-red">{c.failureReason}</span>}
                                </div>
                                <div className="flex items-center gap-2">
                                  <Money cents={c.amountCents} />
                                  {refundable.includes(c) && (
                                    <Button size="sm" variant="ghost" iconLeft={<Undo2 className="h-3.5 w-3.5" />} onClick={() => setModal({ kind: "refund", charge: c, inv })}>Refund</Button>
                                  )}
                                </div>
                                {c.refunds.length > 0 && (
                                  <ul className="w-full pl-6 text-apple-xs text-apple-text-tertiary">
                                    {c.refunds.map((r) => <li key={r.id}>Refund <Money cents={r.amountCents} /> · {r.status.toLowerCase()} · {fmtDate(r.createdAt)}{r.reason ? ` · ${r.reason}` : ""}</li>)}
                                  </ul>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {inv.adminNotes && <p className="whitespace-pre-wrap text-apple-xs text-apple-text-tertiary">{inv.adminNotes}</p>}
                      {canRetry && !retryCard && <p className="text-apple-xs text-apple-text-tertiary">This payment can&apos;t be retried yet: the member has no card on file that can be charged. Add a card above first.</p>}

                      <div className="flex flex-wrap gap-2">
                        {canRetry && (
                          <Button
                            size="sm"
                            iconLeft={<RefreshCw className="h-3.5 w-3.5" />}
                            disabled={!retryCard || busy}
                            title={retryCard ? `Charge ${cardLabel(retryCard)} now` : "No card on file that can be charged. Add a card first, or mark the invoice paid."}
                            onClick={() => setModal({ kind: "retry", inv })}
                          >
                            Retry payment
                          </Button>
                        )}
                        <Link href={adminRoutes.loc.billing.invoiceDetail(slug, inv.id)} className="inline-flex h-8 items-center rounded-apple-sm border border-apple-border bg-white px-3 text-apple-xs font-medium text-apple-text hover:bg-apple-fill-secondary">Open invoice</Link>
                        {canMarkPaid && <Button size="sm" variant="secondary" onClick={() => setModal({ kind: "markPaid", inv })}>Mark paid</Button>}
                        {canMarkPaid && <Button size="sm" variant="danger" onClick={() => setModal({ kind: "cancel", inv })}>Cancel invoice</Button>}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {data.credits.length > 0 && (
        <Card padded={false}>
          <div className="px-4 pt-4"><CardHeader title="Credit ledger" /></div>
          <ul className="mt-2 divide-y divide-apple-divider">
            {data.credits.map((c) => (
              <li key={c.id} className="flex items-center justify-between px-4 py-2 text-apple-sm">
                <div>
                  <span className="text-apple-text">{c.type.replace(/_/g, " ").toLowerCase()}</span>
                  {c.reason && <span className="ml-2 text-apple-text-tertiary">{c.reason}</span>}
                  <div className="text-apple-xs text-apple-text-tertiary">{fmtDateTime(c.createdAt)}</div>
                </div>
                <Money cents={c.amountCents} className={c.amountCents < 0 ? "text-apple-red" : "text-apple-green"} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {modal?.kind === "charge" && <ChargeModal taxRateBps={data.taxRateBps} hasCard={data.paymentMethods.some((p) => p.status === "ACTIVE")} busy={busy} onClose={() => setModal(null)} onSubmit={(b) => run(() => api(`/api/admin/members/${memberId}/invoices`, { method: "POST", json: b }), b.chargeNow ? "Charged" : "Invoice created")} />}
      {modal?.kind === "credit" && <CreditModal busy={busy} onClose={() => setModal(null)} onSubmit={(b) => run(() => api(`/api/admin/members/${memberId}/credits`, { method: "POST", json: b }), "Credit added")} />}
      {modal?.kind === "addCard" && (
        <AddCardModal
          memberId={memberId}
          hasOtherCards={data.paymentMethods.length > 0}
          dueNowCents={data.summary.dueNowCents ?? data.summary.overdueCents}
          overdue={data.summary.overdueCents > 0}
          onClose={() => setModal(null)}
          onAdded={(collecting) => {
            toast({ tone: "success", title: "Card added", description: collecting ? `The ${data.summary.overdueCents > 0 ? "overdue" : "unpaid"} balance is being charged to it now.` : undefined });
            setModal(null);
            load();
            router.refresh();
          }}
        />
      )}
      {modal?.kind === "removeCard" && (
        <RemoveCardModal pm={modal.pm} staysCovered={canRemoveCard(data.paymentMethods.map((p) => ({ ...p, squareCardId: p.squareCardId ?? null })), modal.pm.id)} cardRequired={data.cardRequired !== false} busy={busy} onClose={() => setModal(null)} onAddCard={() => setModal({ kind: "addCard" })} onSubmit={() => run(() => api(`/api/admin/payment-methods?id=${encodeURIComponent(modal.pm.id)}`, { method: "DELETE" }), "Card removed")} />
      )}
      {modal?.kind === "markPaid" && <MarkPaidModal inv={modal.inv} busy={busy} onClose={() => setModal(null)} onSubmit={(b) => run(() => api(`/api/admin/members/${memberId}/invoices/${modal.inv.id}`, { method: "POST", json: { action: "mark-paid", ...b } }), "Invoice marked paid")} />}
      {modal?.kind === "cancel" && <CancelInvoiceModal inv={modal.inv} busy={busy} onClose={() => setModal(null)} onSubmit={(b) => run(() => api(`/api/admin/members/${memberId}/invoices/${modal.inv.id}`, { method: "POST", json: { action: "cancel", ...b } }), "Invoice cancelled")} />}
      {modal?.kind === "retry" && <RetryModal slug={slug} inv={modal.inv} card={retryCard} busy={busy} onClose={() => setModal(null)} onSubmit={() => void retry(modal.inv)} />}
      {modal?.kind === "refund" && <RefundModal charge={modal.charge} busy={busy} onClose={() => setModal(null)} onSubmit={(b) => run(() => api(`/api/admin/members/${memberId}/refunds`, { method: "POST", json: { chargeId: modal.charge.id, ...b } }), "Refund issued")} />}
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

/**
 * Staff key in a card for the member. It is stored with Square (never here) and,
 * by default, becomes the card the member is billed on.
 */
/** Which Square account holds a card. Quiet when it is the member's own location's, loud when it is not. */
function CardAccountNote({ account }: { account: CardAccountInfo }) {
  const squareName = account.squareName ? ` Named "${account.squareName}" in Square.` : "";
  if (account.kind === "HOME") {
    return <span className="text-apple-xs text-apple-text-tertiary" title={`This card is stored in this location's own Square account, and charges to it land there.${squareName}`}>{account.label}</span>;
  }
  if (account.kind === "OTHER") {
    return (
      <span title={`This card is stored in ${account.locationName}'s Square account, not this location's. It can still be charged, but the money lands in ${account.locationName}'s account. To move it, add the card again here and remove this one.${squareName}`}>
        <Badge tone="warn" size="sm">{account.locationName} Square account · another location</Badge>
      </span>
    );
  }
  if (account.kind === "DISCONNECTED") {
    return (
      <span title="This card is stored in a Square account that is not connected to any location, so it cannot be charged. Add the card again to charge it.">
        <Badge tone="danger" size="sm">Square account no longer connected</Badge>
      </span>
    );
  }
  return <span className="text-apple-xs text-apple-text-tertiary" title="Which Square account holds this card has not been recorded. It is looked up, and recorded, the first time the card is charged.">{account.label}</span>;
}

/** `dueNowCents`: every open invoice that is already due, overdue or not. `overdue`: some of it is overdue. */
function AddCardModal({ memberId, hasOtherCards, dueNowCents, overdue, onClose, onAdded }: { memberId: string; hasOtherCards: boolean; dueNowCents: number; overdue: boolean; onClose: () => void; onAdded: (collecting: boolean) => void }) {
  const [square, setSquare] = React.useState<SquarePublicConfig | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [makeDefault, setMakeDefault] = React.useState(true);
  const [collect, setCollect] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    api<{ square: SquarePublicConfig }>(`/api/admin/payment-methods?memberId=${encodeURIComponent(memberId)}`)
      .then((r) => { if (!cancelled) setSquare(r.square); })
      .catch((e) => { if (!cancelled) setLoadError(errMsg(e)); });
    return () => { cancelled = true; };
  }, [memberId]);

  const willBeDefault = makeDefault || !hasOtherCards;
  const collecting = willBeDefault && collect && dueNowCents > 0;

  return (
    <Modal open onClose={onClose} title="Add a card" description="Enter the member's card. It is stored securely with Square and can be charged for their membership and invoices.">
      {loadError ? (
        <ErrorBanner message={loadError} />
      ) : !square ? (
        <LoadingRows n={2} />
      ) : !square.configured || !square.applicationId ? (
        <p className="rounded-apple-sm bg-apple-fill-secondary p-3 text-apple-sm text-apple-text-secondary">
          Square isn&apos;t connected for this location yet, so cards can&apos;t be stored. Connect it under Billing → Settings.
        </p>
      ) : (
        <CardForm
          square={square}
          intent="STORE"
          skipVerification
          buttonLabel="Save card"
          onToken={async ({ sourceId, verificationToken }) => {
            await api("/api/admin/payment-methods", { method: "POST", json: { memberId, sourceId, verificationToken, setDefault: willBeDefault, collectOverdue: collecting } });
            onAdded(collecting);
          }}
        >
          <div className="space-y-2">
            {hasOtherCards ? (
              <Checkbox label="Make this the default card" hint="The default card is charged for the membership and invoices." checked={makeDefault} onChange={setMakeDefault} />
            ) : (
              <p className="text-apple-xs text-apple-text-tertiary">This will be the member&apos;s default card.</p>
            )}
            {dueNowCents > 0 && willBeDefault && (
              <Checkbox label={<>Charge the {overdue ? "overdue" : "unpaid"} balance (<Money cents={dueNowCents} />) to this card now</>} hint={overdue ? "Leave unticked to save the card without charging anything." : "Leave unticked to save the card without charging anything. Unpaid invoices are charged to the card on file automatically about a day after they are due."} checked={collect} onChange={setCollect} />
            )}
          </div>
        </CardForm>
      )}
    </Modal>
  );
}

/**
 * A member always keeps a card that can be charged, so their only one cannot be removed
 * (the server refuses it too) and staff are pointed at adding the new card first. Someone
 * with no membership who owes nothing has no need of one, so staff can remove theirs.
 *
 * `staysCovered`: another chargeable card stays behind. `cardRequired`: they have a membership
 * or an unpaid invoice.
 */
function RemoveCardModal({ pm, staysCovered, cardRequired, busy, onClose, onAddCard, onSubmit }: { pm: PM; staysCovered: boolean; cardRequired: boolean; busy: boolean; onClose: () => void; onAddCard: () => void; onSubmit: () => void }) {
  const name = `${pm.brand ?? "card"} •••• ${pm.last4 ?? ""}`;
  if (!staysCovered && cardRequired) {
    return (
      <Modal
        open
        onClose={onClose}
        title={`${name} can't be removed`}
        description="They have a membership or an unpaid invoice, and no other card that can be charged."
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={onClose}>Close</Button>
            <Button onClick={onAddCard}>Add a card</Button>
          </div>
        }
      >
        <p className="text-apple-sm text-apple-text-secondary">To change their card, add the new one first. This one can be removed after that.</p>
      </Modal>
    );
  }
  const consequence = !staysCovered
    ? "They have no membership and owe nothing, so this card can be removed even though it leaves no card that can be charged."
    : pm.isDefault
      ? "This is the default card. Their newest card that can be charged becomes the default."
      : "The member's default card stays as it is.";
  return (
    <Modal open onClose={onClose} title={`Remove ${name}?`} description={consequence} footer={<Footer danger onClose={onClose} busy={busy} label="Remove card" onSubmit={onSubmit} />}>
      <p className="text-apple-sm text-apple-text-secondary">The card is removed from the member&apos;s account. Past payments made with it stay on their record.</p>
    </Modal>
  );
}

function ChargeModal({ taxRateBps, hasCard, busy, onClose, onSubmit }: { taxRateBps: number; hasCard: boolean; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [description, setDescription] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [quantity, setQuantity] = React.useState("1");
  const [taxable, setTaxable] = React.useState(taxRateBps > 0);
  const [discountMode, setDiscountMode] = React.useState<"none" | "amount" | "percent">("none");
  const [discount, setDiscount] = React.useState("");
  const [dueDate, setDueDate] = React.useState(todayInput());
  const [chargeNow, setChargeNow] = React.useState(hasCard);
  const [adminNotes, setAdminNotes] = React.useState("");

  const subtotal = Math.round(Number(amount || 0) * 100) * Math.max(1, Number(quantity) || 1);
  const disc = discountMode === "percent" ? Math.round((subtotal * Number(discount || 0)) / 100) : discountMode === "amount" ? Math.round(Number(discount || 0) * 100) : 0;
  const tax = taxable ? Math.round(((subtotal - disc) * taxRateBps) / 10_000) : 0;
  const total = Math.max(0, subtotal - disc + tax);

  return (
    <Modal open onClose={onClose} title="New charge" description="Creates a one-time invoice; optionally charges the default card now." footer={<Footer onClose={onClose} busy={busy} label={chargeNow ? `Charge ${(total / 100).toFixed(2)}` : "Create invoice"} disabled={!description.trim() || subtotal <= 0} onSubmit={() => onSubmit({ description: description.trim(), amount, quantity: Number(quantity) || 1, taxable, discountAmount: discountMode === "amount" ? discount : undefined, discountPercent: discountMode === "percent" ? discount : undefined, dueDate, chargeNow, adminNotes: adminNotes || undefined })} />}>
      <div className="space-y-3">
        <Input label="Description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Guest fee, lesson, merchandise…" />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Unit price ($)" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <Input label="Quantity" type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Select label="Discount" value={discountMode} onChange={(e) => setDiscountMode(e.target.value as never)}>
            <option value="none">None</option>
            <option value="amount">Amount ($)</option>
            <option value="percent">Percent (%)</option>
          </Select>
          {discountMode !== "none" ? <Input label={discountMode === "amount" ? "Discount ($)" : "Discount (%)"} type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /> : <Input label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}
        </div>
        {discountMode !== "none" && <Input label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}
        <Checkbox label={`Taxable (${(taxRateBps / 100).toFixed(2)}%)`} checked={taxable} onChange={setTaxable} />
        <Checkbox label="Charge default card now" checked={chargeNow} onChange={setChargeNow} hint={hasCard ? undefined : "No active card on file — invoice will be left open."} />
        <Textarea label="Internal notes" rows={2} value={adminNotes} onChange={(e) => setAdminNotes(e.target.value)} />
        <div className="rounded-apple-sm bg-apple-fill-secondary p-3 text-apple-sm">
          <div className="flex justify-between text-apple-text-secondary"><span>Subtotal</span><Money cents={subtotal} /></div>
          {disc > 0 && <div className="flex justify-between text-apple-green"><span>Discount</span><span>−<Money cents={disc} /></span></div>}
          {tax > 0 && <div className="flex justify-between text-apple-text-secondary"><span>Tax</span><Money cents={tax} /></div>}
          <div className="mt-1 flex justify-between border-t border-apple-divider pt-1 font-semibold text-apple-text"><span>Total</span><Money cents={total} /></div>
        </div>
      </div>
    </Modal>
  );
}

function CreditModal({ busy, onClose, onSubmit }: { busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [amount, setAmount] = React.useState("");
  const [type, setType] = React.useState("ADJUSTMENT");
  const [reason, setReason] = React.useState("");
  return (
    <Modal open onClose={onClose} title="Add account credit" description="Credit is applied automatically to future invoices. Use a negative amount to remove credit." footer={<Footer onClose={onClose} busy={busy} label="Add credit" disabled={!Number(amount)} onSubmit={() => onSubmit({ amount, type, reason: reason || undefined })} />}>
      <div className="space-y-3">
        <Input label="Amount ($)" type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Select label="Type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="ADJUSTMENT">Adjustment</option>
          <option value="COMP">Comp</option>
          <option value="REFERRAL">Referral</option>
        </Select>
        <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

/** Confirm charging an overdue invoice again: which card, how much, and what happens either way. */
function RetryModal({ slug, inv, card, busy, onClose, onSubmit }: { slug: string; inv: Invoice; card: RetryCard | null; busy: boolean; onClose: () => void; onSubmit: () => void }) {
  const label = card ? cardLabel(card) : "the card on file";
  const last = inv.charges[0];
  // The newest attempt on this invoice failed on the very card a retry would charge.
  const declinedOnIt = Boolean(card && last && last.status === "FAILED" && last.paymentMethodId === card.id);
  const what = inv.description ?? inv.subscription?.plan.name;
  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title={`Retry ${formatMoney(owed(inv))} payment`}
      description={`Charges ${label} now for invoice #${inv.number}${what ? ` (${what})` : ""}.`}
      footer={<Footer onClose={onClose} busy={busy} label={`Charge ${label}`} disabled={!card} onSubmit={onSubmit} />}
    >
      <div className="space-y-2 text-apple-sm text-apple-text-secondary">
        {declinedOnIt && (
          <p className="rounded-apple-sm bg-apple-red/5 px-3 py-2 text-apple-red">
            This is the card that was declined last time{last?.failureReason ?? inv.lastFailureReason ? `: ${last?.failureReason ?? inv.lastFailureReason}` : ""}.
          </p>
        )}
        <p>If it goes through, the invoice is marked paid and door access comes back on, as long as nothing else is owed.</p>
        <p>If it is declined, the member gets the failed-payment text and email again, and it counts as one of the automatic retries.</p>
        <p>
          To charge a different card, make it the default under Cards on file first, or{" "}
          <Link href={adminRoutes.loc.billing.invoiceDetail(slug, inv.id)} className="text-apple-blue hover:underline">open the invoice</Link>.
        </p>
      </div>
    </Modal>
  );
}

function MarkPaidModal({ inv, busy, onClose, onSubmit }: { inv: Invoice; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [method, setMethod] = React.useState("CASH");
  const [note, setNote] = React.useState("");
  return (
    <Modal open onClose={onClose} title={`Mark invoice #${inv.number} paid`} description="Records an off-platform payment (no card is charged)." footer={<Footer onClose={onClose} busy={busy} label="Mark paid" onSubmit={() => onSubmit({ method, note: note || undefined })} />}>
      <div className="space-y-3">
        <div className="flex justify-between rounded-apple-sm bg-apple-fill-secondary p-3 text-apple-sm"><span>Amount</span><Money cents={inv.totalCents} className="font-semibold" /></div>
        <Select label="Paid by" value={method} onChange={(e) => setMethod(e.target.value)}>
          <option value="CASH">Cash</option>
          <option value="CHECK">Check</option>
          <option value="OTHER">Other</option>
        </Select>
        <Input label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
    </Modal>
  );
}

function CancelInvoiceModal({ inv, busy, onClose, onSubmit }: { inv: Invoice; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [reason, setReason] = React.useState("");
  return (
    <Modal open onClose={onClose} title={`Cancel invoice #${inv.number}?`} description="The invoice is written off and will not be charged." footer={<Footer danger onClose={onClose} busy={busy} label="Cancel invoice" onSubmit={() => onSubmit({ reason: reason || undefined })} />}>
      <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}

function RefundModal({ charge, busy, onClose, onSubmit }: { charge: Charge; busy: boolean; onClose: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const refunded = charge.refunds.filter((r) => r.status !== "FAILED").reduce((s, r) => s + r.amountCents, 0);
  const max = charge.amountCents - refunded;
  const [amount, setAmount] = React.useState((max / 100).toFixed(2));
  const [reason, setReason] = React.useState("");
  // GymDesk took its payments through the club's Square account, so they go back to the card too.
  const fromGymDesk = !charge.squarePaymentId && Boolean(charge.idempotencyKey?.startsWith("gymdesk-pay:"));
  const [asCredit, setAsCredit] = React.useState(!charge.squarePaymentId && !fromGymDesk);
  const cents = Math.round(Number(amount || 0) * 100);
  const description = charge.squarePaymentId
    ? "Refunds go back to the original card unless issued as credit."
    : fromGymDesk
      ? "This payment was taken by GymDesk. It is looked up in Square and refunded to the card it was paid with, unless issued as credit."
      : "This was a manual payment — it can only be refunded as account credit.";
  return (
    <Modal open onClose={onClose} title="Refund" description={description} footer={<Footer onClose={onClose} busy={busy} label={asCredit ? "Issue credit" : "Refund to card"} disabled={cents <= 0 || cents > max} onSubmit={() => onSubmit({ amount, reason: reason || undefined, asCredit })} />}>
      <div className="space-y-3">
        <Input label={`Amount ($) — up to ${(max / 100).toFixed(2)}`} type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Checkbox label="Issue as account credit instead of refunding the card" checked={asCredit} onChange={setAsCredit} />
      </div>
    </Modal>
  );
}
