/**
 * The body of the billing Today page, shared by a single location and the whole
 * organization. No hooks, so it renders on the server.
 */
import React from "react";
import Link from "next/link";
import { Badge, Card, CardHeader, formatMoney } from "@/components/ui";
import { Kpi, Stat } from "@/components/admin/overview/parts";
import { adminRoutes } from "@/lib/admin/routes";
import { GUEST_SOURCE_HINTS, calendarDayLabel, clockLabel, type DayCategoryLine, type DayTotals } from "@/lib/billing-day";
import type { BillingDay, DayLocation } from "@/services/billing-day.service";
import { ExpandableFigureTable, type FigureRow } from "@/components/admin/billing/ExpandableFigureTable";

/** Payments by what they were for, as table rows. "Additional guests" opens to show where each guest was added. */
export function categoryRows(categories: DayCategoryLine[], money: (cents: number) => string): FigureRow[] {
  return categories.map((c) => ({
    key: c.category,
    label: c.category,
    cells: [String(c.payments), money(c.cents)],
    children: c.guestSources?.map((g) => ({ key: g.source, label: g.source, hint: GUEST_SOURCE_HINTS[g.source], cells: [String(g.payments), money(g.cents)] })),
  }));
}

type Col = { label: string; align?: "right"; className?: string };

function Table({ cols, rows, foot }: { cols: Col[]; rows: React.ReactNode[][]; foot?: React.ReactNode[] }) {
  const cell = (c: Col, i: number) => `${i === 0 ? "pr-3" : "px-3"} ${c.align === "right" ? "text-right tabular-nums" : "text-left"} ${c.className ?? ""}`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-apple-sm">
        <thead>
          <tr className="border-b border-apple-divider text-apple-xs uppercase tracking-wide text-apple-text-tertiary">
            {cols.map((c, i) => <th key={c.label} className={`whitespace-nowrap py-2 font-medium ${cell(c, i)}`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-apple-divider">
          {rows.map((r, ri) => (
            <tr key={ri} className="align-top">
              {r.map((v, i) => <td key={i} className={`py-2.5 text-apple-text-secondary ${cell(cols[i], i)}`}>{v}</td>)}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot>
            <tr className="border-t border-apple-border">
              {foot.map((v, i) => <td key={i} className={`py-2.5 font-semibold text-apple-text ${cell(cols[i], i)}`}>{v}</td>)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="mt-3 text-apple-sm text-apple-text-tertiary">{children}</p>;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function BillingDayView({ data, isToday }: { data: BillingDay; isToday: boolean }) {
  const { summary, locations } = data;
  const t = summary.total;
  const multi = locations.length > 1;
  const byId = new Map(locations.map((l) => [l.id, l]));
  const currency = locations[0]?.currency ?? "USD";
  const money = (cents: number) => formatMoney(cents, currency);
  /** Money going out, shown with a minus sign (and plain $0.00 when there is none). */
  const out = (cents: number) => money(cents ? -cents : 0);
  const loc = (id: string): DayLocation | undefined => byId.get(id);
  const time = (at: Date | null, locationId: string) => (at ? clockLabel(at, loc(locationId)?.timezone ?? "") : "—");
  const where = (locationId: string) => (multi ? [loc(locationId)?.shortName ?? "—"] : []);
  const whereCol: Col[] = multi ? [{ label: "Location" }] : [];
  const member = (locationId: string, id: string | null, name: string) => {
    const slug = loc(locationId)?.slug;
    return id && slug ? <Link href={adminRoutes.loc.members.detail(slug, id)} className="font-medium text-apple-text hover:text-apple-blue">{name}</Link> : <span className="font-medium text-apple-text">{name}</span>;
  };
  const invoice = (locationId: string, id: string | null, number: number | null, text: string) => {
    const slug = loc(locationId)?.slug;
    return (
      <span>
        {text}
        {id && slug && number != null && <Link href={adminRoutes.loc.billing.invoiceDetail(slug, id)} className="ml-1.5 whitespace-nowrap text-apple-xs text-apple-blue hover:underline">#{number}</Link>}
      </span>
    );
  };
  const sub = (text: string) => <div className="text-apple-xs text-apple-text-tertiary">{text}</div>;
  const word = isToday ? "today" : "that day";

  // Payments and refunds in one list, newest first. A refund still on its way is shown but not counted.
  const moneyRows = [
    ...data.payments.map((p) => ({ key: p.id, at: p.at, locationId: p.locationId, memberId: p.memberId, memberName: p.memberName, text: p.description, invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, method: p.method, cents: p.amountCents, note: null as string | null })),
    ...data.refunds.map((r) => ({ key: r.id, at: r.at, locationId: r.locationId, memberId: r.memberId, memberName: r.memberName, text: `Refund · ${r.description}`, invoiceId: r.invoiceId, invoiceNumber: r.invoiceNumber, method: r.settled ? "Refund" : "Refund pending", cents: -r.amountCents, note: r.settled ? null : "not counted yet" })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const pendingRefunds = data.refunds.filter((r) => !r.settled);
  const splitPayments = data.payments.filter((p) => p.parts.length > 1).length;

  const cancelHint = [
    t.ended ? `−${money(t.endedMonthlyCents)} a month` : null,
    t.scheduled ? `${t.scheduled} set to end` : null,
    t.requested ? `${t.requested} asked to cancel` : null,
  ].filter(Boolean).join(" · ");

  const locationLine = (l: DayLocation, x: DayTotals | undefined) => [
    <Link key="l" href={adminRoutes.loc.billing.today(l.slug)} className="font-medium text-apple-text hover:text-apple-blue">{l.name}</Link>,
    plural(x?.payments ?? 0, "payment"),
    money(x?.grossCents ?? 0),
    out(x?.refundedCents ?? 0),
    <span key="n" className="font-medium text-apple-text">{money(x?.netCents ?? 0)}</span>,
    <span key="f" className={x?.failures ? "font-medium text-apple-red" : ""}>{x?.failures ?? 0}</span>,
    x?.newMemberships ?? 0,
    x?.ended ?? 0,
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi label="Collected" value={money(t.netCents)} hint={`${plural(t.payments, "payment")}${t.refundedCents ? ` · ${money(t.refundedCents)} refunded` : ""}`} />
        <Kpi label="Failed payments" value={String(t.failures)} hint={t.failures ? `${money(t.failedCents)}${t.failuresRecovered ? ` · ${t.failuresRecovered} paid since` : ""}` : "None"} />
        <Kpi label="New memberships" value={String(t.newMemberships)} hint={t.newMemberships ? `+${money(t.newMonthlyCents)} a month` : "None"} />
        <Kpi label="Cancellations" value={String(t.ended)} hint={cancelHint || "None"} />
      </div>

      <Card>
        <CardHeader title="Billing summary" subtitle={`Payments taken ${word}, less refunds sent back`} />
        <div className="mt-4 grid gap-6 lg:grid-cols-3 [&>*]:min-w-0">
          <div className="lg:col-span-2">
            {t.payments === 0 && t.refunds === 0 ? (
              <Empty>{isToday ? "No payments yet today." : "No payments were taken that day."}</Empty>
            ) : (
              <>
                <ExpandableFigureTable
                  head={["What it was for", "Payments", "Amount"]}
                  rows={[...categoryRows(summary.categories, money), ...(t.refunds ? [{ key: "refunds", label: "Refunds", cells: [String(t.refunds), out(t.refundedCents)] }] : [])]}
                  foot={["Collected", String(t.payments), money(t.netCents)]}
                />
                {splitPayments > 0 && (
                  <p className="mt-3 text-apple-xs text-apple-text-secondary">
                    A day pass bought with a guest is one payment. It is counted under Day passes and again under Additional guests, with the amount split between them.
                  </p>
                )}
              </>
            )}
          </div>
          <dl className="grid grid-cols-2 content-start gap-3">
            <Stat label="Sales tax in that total" value={money(t.taxCents)} />
            <Stat label="Card fees in that total" value={money(t.surchargeCents)} />
            {data.stillToBill && <Stat label="Renewals still to bill today" value={money(data.stillToBill.cents)} hint={data.stillToBill.count ? plural(data.stillToBill.count, "membership") : "All of today's renewals have been billed"} />}
            <Stat label="Written off" value={money(t.writtenOffCents)} tone={t.writeOffs ? "orange" : undefined} hint={t.writeOffs ? `${plural(t.writeOffs, "invoice")} given up on` : undefined} />
          </dl>
        </div>
        {pendingRefunds.length > 0 && (
          <p className="mt-3 text-apple-xs text-apple-text-secondary">
            {plural(pendingRefunds.length, "refund")} for {money(pendingRefunds.reduce((s, r) => s + r.amountCents, 0))} {pendingRefunds.length === 1 ? "is" : "are"} still on the way back and {pendingRefunds.length === 1 ? "is" : "are"} not taken off the total yet.
          </p>
        )}
      </Card>

      {multi && (
        <Card>
          <CardHeader title="By location" />
          <div className="mt-3">
            <Table
              cols={[{ label: "Location" }, { label: "Payments", align: "right" }, { label: "Taken", align: "right" }, { label: "Refunds", align: "right" }, { label: "Collected", align: "right" }, { label: "Failed", align: "right" }, { label: "New", align: "right" }, { label: "Cancelled", align: "right" }]}
              rows={locations.map((l) => locationLine(l, summary.byLocation.get(l.id)))}
              foot={["All locations", plural(t.payments, "payment"), money(t.grossCents), out(t.refundedCents), money(t.netCents), t.failures, t.newMemberships, t.ended]}
            />
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Failed payments" subtitle={data.failures.length ? `${plural(data.failures.length, "payment")} did not go through ${word}` : undefined} />
        {data.failures.length === 0 ? (
          <Empty>{isToday ? "No failed payments today." : "No payments failed that day."}</Empty>
        ) : (
          <div className="mt-3">
            <Table
              cols={[{ label: "Time", className: "whitespace-nowrap" }, ...whereCol, { label: "Member" }, { label: "For" }, { label: "Amount", align: "right" }, { label: "Why" }, { label: "Now" }]}
              rows={data.failures.map((f) => [
                time(f.at, f.locationId),
                ...where(f.locationId),
                member(f.locationId, f.memberId, f.memberName),
                invoice(f.locationId, f.invoiceId, f.invoiceNumber, f.description),
                money(f.amountCents),
                <div key="w" className="max-w-xs">
                  <span className="text-apple-red">{f.reason}</span>
                  {sub(f.attempt ? `${f.method} · try ${f.attempt}` : "No payment was tried")}
                </div>,
                f.outcome === "paid" ? <Badge key="n" tone="success" size="sm">Paid since</Badge>
                  : f.outcome === "written-off" ? <Badge key="n" tone="muted" size="sm">Written off</Badge>
                  : <div key="n"><Badge tone="danger" size="sm">Still unpaid</Badge>{f.nextRetryAt && sub(`Next try ${calendarDayLabel(f.nextRetryAt)}`)}</div>,
              ])}
            />
          </div>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="New memberships" subtitle={data.newMemberships.length ? `${plural(data.newMemberships.length, "membership")} started ${word}` : undefined} />
          {data.newMemberships.length === 0 ? (
            <Empty>{isToday ? "No new memberships yet today." : "No memberships started that day."}</Empty>
          ) : (
            <div className="mt-3">
              <Table
                cols={[...whereCol, { label: "Member" }, { label: "Membership" }, { label: "A month", align: "right" }, { label: `Paid ${word}`, align: "right" }]}
                rows={data.newMemberships.map((m) => [
                  ...where(m.locationId),
                  <div key="m">
                    {member(m.locationId, m.memberId, m.memberName)}
                    {sub(m.kind === "comp" ? "Complimentary" : m.kind === "family" ? "Added to a family account" : m.kind === "returning" ? "Returning member" : "First membership")}
                  </div>,
                  m.planName,
                  money(m.monthlyCents),
                  m.paidCents ? money(m.paidCents) : "—",
                ])}
              />
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title="Cancellations" subtitle={data.cancellations.length ? [t.ended ? `${t.ended} ended` : null, t.scheduled ? `${t.scheduled} set to end` : null, t.requested ? `${t.requested} asked to cancel` : null].filter(Boolean).join(" · ") : undefined} />
          {data.cancellations.length === 0 ? (
            <Empty>{isToday ? "No cancellations today." : "No cancellations that day."}</Empty>
          ) : (
            <div className="mt-3">
              <Table
                cols={[...whereCol, { label: "Member" }, { label: "Membership" }, { label: "A month", align: "right" }, { label: "What happened" }]}
                rows={data.cancellations.map((c) => [
                  ...where(c.locationId),
                  <div key="m">
                    {member(c.locationId, c.memberId, c.memberName)}
                    {c.reason && <div className="max-w-xs text-apple-xs text-apple-text-tertiary">{c.reason}</div>}
                  </div>,
                  c.planName,
                  money(c.monthlyCents),
                  <div key="k">
                    {c.kind === "ended" ? <Badge tone="danger" size="sm">Ended</Badge> : c.kind === "scheduled" ? <Badge tone="warn" size="sm">{c.endsAt ? `Ends ${calendarDayLabel(c.endsAt)}` : "Set to end"}</Badge> : <Badge tone="info" size="sm">Asked to cancel</Badge>}
                    {c.by && sub(`by ${c.by}`)}
                  </div>,
                ])}
              />
            </div>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader title="Payments and refunds" subtitle={moneyRows.length ? `${plural(data.payments.length, "payment")}${data.refunds.length ? ` and ${plural(data.refunds.length, "refund")}` : ""}, newest first` : undefined} />
        {moneyRows.length === 0 ? (
          <Empty>{isToday ? "Nothing yet today." : "Nothing that day."}</Empty>
        ) : (
          <div className="mt-3">
            <Table
              cols={[{ label: "Time", className: "whitespace-nowrap" }, ...whereCol, { label: "Member" }, { label: "For" }, { label: "Paid with" }, { label: "Amount", align: "right" }]}
              rows={moneyRows.map((r) => [
                time(r.at, r.locationId),
                ...where(r.locationId),
                member(r.locationId, r.memberId, r.memberName),
                invoice(r.locationId, r.invoiceId, r.invoiceNumber, r.text),
                <span key="p" className="whitespace-nowrap">{r.method}</span>,
                <div key="a">
                  <span className={r.cents < 0 ? "text-apple-red" : "text-apple-text"}>{money(r.cents)}</span>
                  {r.note && sub(r.note)}
                </div>,
              ])}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
