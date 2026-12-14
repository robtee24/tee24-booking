"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, DataTable, EmptyState, Modal, Money, Select, StatusBadge, Textarea, formatMoney, useToast, type Column } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { Receipt, RefreshCw, Banknote, Ban } from "lucide-react";
import type { InvoiceTableRow } from "./invoice-row";

export type { InvoiceTableRow } from "./invoice-row";

const OVERDUE = ["PAST_DUE", "FAILED"];
const OPEN = ["SCHEDULED", "PAST_DUE", "FAILED"];

/**
 * Invoice list with multi-select and bulk actions. Row click → invoice detail.
 */
export function InvoiceTable({
  slug,
  rows,
  currency = "USD",
  squareConfigured,
  showDeclineReason = false,
  emptyTitle = "No invoices",
  emptyDescription,
}: {
  slug: string;
  rows: InvoiceTableRow[];
  currency?: string;
  squareConfigured: boolean;
  showDeclineReason?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<"mark-paid" | "write-off" | null>(null);
  const [method, setMethod] = React.useState("CASH");
  const [note, setNote] = React.useState("");
  /** The overdue invoice whose Retry button was pressed, while staff confirm the charge. */
  const [retrying, setRetrying] = React.useState<InvoiceTableRow | null>(null);

  const selectedRows = rows.filter((r) => selected.has(r.id));
  const openSelected = selectedRows.filter((r) => OPEN.includes(r.status));
  const overdueSelected = selectedRows.filter((r) => OVERDUE.includes(r.status));

  async function bulk(action: "retry" | "mark-paid" | "write-off", ids: string[], extra: Record<string, unknown> = {}) {
    if (ids.length === 0) return;
    setBusy(action);
    try {
      const res = await fetch("/api/admin/invoices/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationSlug: slug, action, ids, ...extra }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Request failed");
      const ok = typeof json.succeeded === "number" ? json.succeeded : ids.length;
      const failed = json.failed ?? 0;
      toast({ tone: failed ? "info" : "success", title: `${action === "retry" ? "Retried" : action === "mark-paid" ? "Marked paid" : "Written off"}: ${ok}`, description: failed ? `${failed} failed` : undefined });
      setSelected(new Set());
      setModal(null);
      setNote("");
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Bulk action failed", description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  }

  /** Retry one invoice on the member's card and say plainly whether the money came in. */
  async function retryOne(row: InvoiceTableRow) {
    const who = `${row.member.firstName} ${row.member.lastName}`;
    setBusy("retry-one");
    try {
      const res = await fetch("/api/admin/invoices/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationSlug: slug, action: "retry", ids: [row.id] }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Request failed");
      const result = Array.isArray(json.results) ? json.results[0] : undefined;
      if (!result) throw new Error("This invoice could not be found at this location");
      if (result.ok) toast({ tone: "success", title: `Payment received from ${who}`, description: `${formatMoney(row.totalCents - row.refundedCents, currency)} on ${row.retryCard ?? "the card on file"} · invoice #${row.number}` });
      else toast({ tone: "error", title: `Payment declined for ${who}`, description: result.error ?? "The card was not approved" });
      setRetrying(null);
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Retry failed", description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  }

  const cols: Column<InvoiceTableRow>[] = [
    { key: "n", header: "#", width: "72px", cell: (r) => <span className="font-mono text-apple-xs text-apple-text-secondary">{r.number}</span> },
    {
      key: "member",
      header: "Member",
      cell: (r) => (
        <div className="min-w-0">
          <Link href={adminRoutes.loc.members.detail(slug, r.member.id)} onClick={(e) => e.stopPropagation()} className="font-medium text-apple-text hover:underline">
            {r.member.firstName} {r.member.lastName}
          </Link>
          <div className="truncate text-apple-xs text-apple-text-tertiary">{r.planName ?? r.description ?? ""}</div>
          {r.member.phone && <div className="truncate text-apple-xs text-apple-text-tertiary">{r.member.phone}</div>}
        </div>
      ),
    },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} size="sm" /> },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      cell: (r) => (
        <div>
          <Money cents={r.totalCents} currency={currency} className="font-medium" />
          {r.refundedCents > 0 && <div className="text-apple-xs text-apple-text-tertiary">−<Money cents={r.refundedCents} currency={currency} /> refunded</div>}
        </div>
      ),
    },
    {
      key: "due",
      header: "Due / Paid",
      cell: (r) => (
        <span className="text-apple-sm text-apple-text-secondary">
          {r.paidAt ? `Paid ${new Date(r.paidAt).toLocaleDateString()}` : `Due ${new Date(r.dueDate).toLocaleDateString()}`}
        </span>
      ),
    },
    {
      key: "card",
      header: "Card",
      cell: (r) => (
        <span className="whitespace-nowrap text-apple-xs text-apple-text-secondary" title={r.cardOnFile ? "The member's card on file. No card was recorded on this payment." : undefined}>
          {r.card ?? "—"}
          {r.cardOnFile && <span className="text-apple-text-tertiary"> · on file</span>}
        </span>
      ),
    },
  ];
  if (showDeclineReason) {
    cols.push({
      key: "reason",
      header: "Decline reason",
      cell: (r) => (
        <div className="max-w-[260px]">
          <div className="truncate text-apple-xs text-apple-red" title={r.lastFailureReason ?? ""}>{r.lastFailureReason ?? "—"}</div>
          <div className="text-[10px] text-apple-text-tertiary">
            {r.attemptCount} attempt{r.attemptCount === 1 ? "" : "s"}
            {r.nextRetryAt ? ` · retry ${new Date(r.nextRetryAt).toLocaleDateString()}` : ""}
          </div>
        </div>
      ),
    });
  }

  // One more column, only when the list has a payment that can be retried.
  if (rows.some((r) => OVERDUE.includes(r.status))) {
    cols.push({
      key: "retry",
      header: "",
      align: "right",
      cell: (r) => {
        if (!OVERDUE.includes(r.status)) return null;
        const why = !squareConfigured ? "Connect Square to charge cards" : !r.retryCard ? "No card on file that can be charged. Open the invoice to take payment another way." : `Charge ${r.retryCard} now`;
        return (
          // The row itself opens the invoice, so the click stops here.
          <span onClick={(e) => e.stopPropagation()}>
            <Button size="sm" variant="secondary" iconLeft={<RefreshCw className="h-3.5 w-3.5" />} disabled={!squareConfigured || !r.retryCard} title={why} aria-label={`Retry payment for invoice ${r.number}`} onClick={() => setRetrying(r)}>
              Retry
            </Button>
          </span>
        );
      },
    });
  }

  return (
    <>
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-apple border border-apple-blue/30 bg-apple-blue/5 px-3 py-2 text-apple-sm">
          <span className="font-medium text-apple-text">{selected.size} selected</span>
          <span className="text-apple-text-tertiary">·</span>
          <Button size="sm" variant="secondary" iconLeft={<RefreshCw className="h-3.5 w-3.5" />} disabled={!squareConfigured || overdueSelected.length === 0} loading={busy === "retry"} onClick={() => bulk("retry", overdueSelected.map((r) => r.id))} title={squareConfigured ? undefined : "Connect Square to retry cards"}>
            Retry charge ({overdueSelected.length})
          </Button>
          <Button size="sm" variant="secondary" iconLeft={<Banknote className="h-3.5 w-3.5" />} disabled={openSelected.length === 0} onClick={() => setModal("mark-paid")}>
            Mark paid ({openSelected.length})
          </Button>
          <Button size="sm" variant="danger" iconLeft={<Ban className="h-3.5 w-3.5" />} disabled={openSelected.length === 0} onClick={() => setModal("write-off")}>
            Write off ({openSelected.length})
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}
      <Card padded={false}>
        <DataTable
          columns={cols}
          rows={rows}
          rowKey={(r) => r.id}
          selectable
          selectedKeys={selected}
          onSelectionChange={setSelected}
          onRowClick={(r) => router.push(adminRoutes.loc.billing.invoiceDetail(slug, r.id))}
          empty={<EmptyState icon={<Receipt className="h-6 w-6" />} title={emptyTitle} description={emptyDescription} />}
        />
      </Card>

      <Modal
        open={retrying !== null}
        onClose={() => (busy === "retry-one" ? undefined : setRetrying(null))}
        title={retrying ? `Retry ${formatMoney(retrying.totalCents - retrying.refundedCents, currency)} for ${retrying.member.firstName} ${retrying.member.lastName}` : "Retry payment"}
        description={retrying ? `Charges ${retrying.retryCard ?? "the card on file"} now for invoice #${retrying.number}${retrying.planName ? ` (${retrying.planName})` : ""}.` : undefined}
        footer={
          <>
            <Button variant="secondary" disabled={busy === "retry-one"} onClick={() => setRetrying(null)}>Cancel</Button>
            <Button loading={busy === "retry-one"} onClick={() => retrying && retryOne(retrying)}>Charge {retrying?.retryCard ?? "card"}</Button>
          </>
        }
      >
        {retrying && (
          <div className="space-y-2 text-apple-sm text-apple-text-secondary">
            {retrying.retryCardDeclined && (
              <p className="rounded-apple-sm bg-apple-red/5 px-3 py-2 text-apple-red">
                This is the card that was declined last time{retrying.lastFailureReason ? `: ${retrying.lastFailureReason}` : ""}.
              </p>
            )}
            <p>If it goes through, the invoice is marked paid and door access comes back on, as long as nothing else is owed.</p>
            <p>If it is declined, the member gets the failed-payment text and email again, and it counts as one of the automatic retries.</p>
            <p>
              To use a different card, <Link href={adminRoutes.loc.billing.invoiceDetail(slug, retrying.id)} className="text-apple-blue hover:underline">open the invoice</Link>.
            </p>
          </div>
        )}
      </Modal>

      <Modal
        open={modal === "mark-paid"}
        onClose={() => setModal(null)}
        title={`Mark ${openSelected.length} invoice${openSelected.length === 1 ? "" : "s"} as paid`}
        description="Records an offline payment for the full remaining balance of each invoice (card surcharge is removed)."
        footer={
          <>
            <Button variant="secondary" onClick={() => setModal(null)}>Cancel</Button>
            <Button loading={busy === "mark-paid"} onClick={() => bulk("mark-paid", openSelected.map((r) => r.id), { method, note })}>Mark paid</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select label="Payment method" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="CASH">Cash</option>
            <option value="CHECK">Check</option>
            <option value="OTHER">Other</option>
          </Select>
          <Textarea label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </div>
      </Modal>

      <Modal
        open={modal === "write-off"}
        onClose={() => setModal(null)}
        title={`Write off ${openSelected.length} invoice${openSelected.length === 1 ? "" : "s"}`}
        description="Cancels the invoices. Members will no longer be charged for them, and overdue access blocks are lifted."
        footer={
          <>
            <Button variant="secondary" onClick={() => setModal(null)}>Cancel</Button>
            <Button variant="danger" loading={busy === "write-off"} onClick={() => bulk("write-off", openSelected.map((r) => r.id), { reason: note })}>Write off</Button>
          </>
        }
      >
        <Textarea label="Reason (optional)" value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      </Modal>
    </>
  );
}
