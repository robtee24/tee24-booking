"use client";

import Link from "next/link";
import { CreditCard } from "lucide-react";
import { Badge, Card, DataTable, EmptyState, StatusBadge, type Column } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import type { AccountBreakdownRow, CardAccountKind } from "@/lib/card-account";
import type { MisplacedCard } from "@/services/card-accounts.service";

const KIND_BADGE: Record<CardAccountKind, { tone: "success" | "warn" | "danger" | "muted"; text: string }> = {
  HOME: { tone: "success", text: "This location" },
  OTHER: { tone: "warn", text: "Another location" },
  DISCONNECTED: { tone: "danger", text: "Not connected" },
  UNKNOWN: { tone: "muted", text: "Not recorded yet" },
  NOT_LINKED: { tone: "muted", text: "Record only" },
};

const KIND_HELP: Record<CardAccountKind, string> = {
  HOME: "Charged through this location's own Square account.",
  OTHER: "Still chargeable, but the money lands in the other location's Square account.",
  DISCONNECTED: "The Square account that holds these cards is not connected to any location, so they cannot be charged.",
  UNKNOWN: "These cards have a Square token, but which account holds it has not been recorded. It is looked up the first time each card is charged.",
  NOT_LINKED: "Records only (brand and last 4) with no Square token — brought over from GymDesk and not linked yet, or not found in Square.",
};

/** Cards on file grouped by the Square account that holds them. */
export function AccountBreakdownTable({ rows }: { rows: AccountBreakdownRow[] }) {
  const totalCards = rows.reduce((s, r) => s + r.cards, 0);
  const cols: Column<AccountBreakdownRow>[] = [
    {
      key: "account",
      header: "Square account",
      cell: (r) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-apple-text">{r.label}</span>
            <Badge tone={KIND_BADGE[r.kind].tone} size="sm">{KIND_BADGE[r.kind].text}</Badge>
          </div>
          <p className="mt-0.5 text-apple-xs text-apple-text-tertiary">
            {r.squareName ? `Named "${r.squareName}" in Square · ` : ""}
            {r.merchantId ? `account ${r.merchantId} · ` : ""}
            {KIND_HELP[r.kind]}
          </p>
        </div>
      ),
    },
    { key: "cards", header: "Cards", align: "right", cell: (r) => <span className="tabular-nums">{r.cards}</span> },
    { key: "share", header: "Share", align: "right", cell: (r) => <span className="tabular-nums text-apple-text-secondary">{totalCards > 0 ? `${((r.cards / totalCards) * 100).toFixed(1)}%` : "—"}</span> },
    { key: "members", header: "Members", align: "right", cell: (r) => <span className="tabular-nums">{r.members}</span> },
    { key: "billed", header: "Active members billed here", align: "right", cell: (r) => <span className="tabular-nums">{r.activeDefaultCards}</span> },
  ];
  return (
    <Card padded={false}>
      <DataTable columns={cols} rows={rows} rowKey={(r) => r.key} empty={<EmptyState icon={<CreditCard className="h-6 w-6" />} title="No cards on file" description="Cards appear here once members have one on file." />} />
    </Card>
  );
}

/** Cards that are not in their member's own location's Square account. */
export function MisplacedCardsTable({ rows, showMemberLocation, emptyTitle }: { rows: MisplacedCard[]; showMemberLocation?: boolean; emptyTitle: string }) {
  const cols: Column<MisplacedCard>[] = [
    {
      key: "member",
      header: "Member",
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          <Link href={adminRoutes.loc.members.detailTab(r.memberLocationSlug, r.memberId, "payments")} className="font-medium text-apple-text hover:underline">{r.memberName}</Link>
          <StatusBadge status={r.memberStatus} size="sm" />
        </div>
      ),
    },
    ...(showMemberLocation ? [{ key: "home", header: "Member of", cell: (r: MisplacedCard) => <span className="text-apple-text-secondary">{r.memberLocationName}</span> }] : []),
    {
      key: "card",
      header: "Card",
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-apple-text">{r.brand ?? "Card"} •••• {r.last4 ?? "—"}</span>
          {r.isDefault && <Badge tone="info" size="sm">Default</Badge>}
        </div>
      ),
    },
    {
      key: "account",
      header: "Stored in",
      cell: (r) =>
        r.account.kind === "DISCONNECTED" ? (
          <Badge tone="danger" size="sm">A Square account that is no longer connected</Badge>
        ) : (
          <span className="text-apple-text-secondary">{r.account.locationName} Square account{r.account.squareName ? ` ("${r.account.squareName}")` : ""}</span>
        ),
    },
  ];
  return (
    <Card padded={false}>
      <DataTable columns={cols} rows={rows} rowKey={(r) => r.id} empty={<EmptyState icon={<CreditCard className="h-6 w-6" />} title={emptyTitle} />} />
    </Card>
  );
}
