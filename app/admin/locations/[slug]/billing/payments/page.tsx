import { Suspense } from "react";
import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { countInvoices, countInvoicesByTab, parseInvoiceSearch, queryInvoices, type InvoiceTab } from "@/services/billing.service";
import { InvoiceTable } from "@/components/admin/billing/InvoiceTable";
import { toInvoiceTableRow } from "@/components/admin/billing/invoice-row";
import { InvoiceFilters } from "@/components/admin/billing/InvoiceFilters";
import { QueryTabs } from "@/components/admin/billing/QueryTabs";
import { InvoicePager } from "@/components/admin/billing/InvoicePager";
import { SquareConnectCallout } from "@/components/admin/billing/SquareConnectCallout";
import { squareStatusPayload } from "@/app/api/admin/billing/_shared";
import { NewInvoiceButton } from "@/components/admin/billing/NewInvoiceButton";

export const dynamic = "force-dynamic";

const TABS: InvoiceTab[] = ["PAID", "SCHEDULED", "OVERDUE", "REFUNDED", "CANCELLED", "ALL"];
const TAB_LABEL: Record<InvoiceTab, string> = { PAID: "Paid", SCHEDULED: "Scheduled", OVERDUE: "Overdue", REFUNDED: "Refunded", CANCELLED: "Cancelled", ALL: "All" };
const PAGE_SIZE = 100;

function dateParam(v: string | undefined) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export default async function PaymentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const prisma = getPrisma();
  const location = await prisma.location.findUnique({ where: { slug } });
  if (!location) return null;

  const tabRaw = (sp.tab ?? "ALL").toUpperCase() as InvoiceTab;
  const tab = TABS.includes(tabRaw) ? tabRaw : "ALL";
  const base = {
    q: sp.q ?? null,
    number: sp.number ?? null,
    txn: sp.txn ?? null,
    last4: sp.last4 ?? null,
    memberId: sp.memberId ?? null,
    memberStatus: sp.memberStatus ?? null,
    scheduledFrom: dateParam(sp.scheduledFrom),
    scheduledTo: dateParam(sp.scheduledTo),
    paidFrom: dateParam(sp.paidFrom),
    paidTo: dateParam(sp.paidTo),
  };

  const filter = { locationId: location.id, tab, ...base };
  const matching = await countInvoices(filter);
  const pages = Math.max(1, Math.ceil(matching / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(sp.page)) || 1));

  const [rows, counts, member, members] = await Promise.all([
    queryInvoices({ ...filter, take: PAGE_SIZE, skip: (page - 1) * PAGE_SIZE }),
    countInvoicesByTab(location.id, base),
    sp.memberId ? prisma.member.findUnique({ where: { id: sp.memberId }, select: { firstName: true, lastName: true } }) : null,
    prisma.member.findMany({ where: { locationId: location.id, status: { in: ["ACTIVE", "PENDING", "FROZEN"] } }, select: { id: true, firstName: true, lastName: true, email: true }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], take: 2000 }),
  ]);

  const total = tab === "ALL" ? matching : Object.values(counts).reduce((s, n) => s + n, 0);
  const square = await squareStatusPayload(location.id);
  // Which card to show in the Card column when the list was searched by card.
  const searchedLast4 = base.last4?.trim() || parseInvoiceSearch(base.q).last4;
  const searching = Object.values(base).some(Boolean);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payments"
        description="Every transaction: paid, scheduled, overdue, refunded. Click a row to open it, refund it, or take payment."
        actions={<NewInvoiceButton slug={slug} members={members} taxRateBps={location.taxRateBps} currency={location.currency} />}
      />
      <SquareConnectCallout status={square} slug={slug} />

      <Suspense>
        <QueryTabs
          defaultValue="ALL"
          clearParams={["page"]}
          items={TABS.map((t) => ({ value: t, label: TAB_LABEL[t], badge: t === "ALL" ? total : counts[t] }))}
        />
        <InvoiceFilters slug={slug} memberName={member ? `${member.firstName} ${member.lastName}` : null} />
      </Suspense>

      <InvoiceTable
        slug={slug}
        rows={rows.map((r) => toInvoiceTableRow(r, { last4: searchedLast4 }))}
        currency={location.currency}
        squareConfigured={square.configured}
        showDeclineReason={tab === "OVERDUE" || tab === "ALL"}
        emptyTitle={searching ? "No transactions match" : tab === "ALL" ? "No invoices yet" : `No ${TAB_LABEL[tab].toLowerCase()} invoices`}
        emptyDescription={searching ? "Try a different name, phone number or card, or clear the filters." : tab === "ALL" ? "Invoices are generated automatically from recurring subscriptions, signups, and day passes." : undefined}
      />
      <Suspense>
        <InvoicePager page={page} pageSize={PAGE_SIZE} total={matching} />
      </Suspense>
    </div>
  );
}
