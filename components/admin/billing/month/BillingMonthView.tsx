/**
 * The body of a location's billing Month page: expected against collected for the
 * month and day by day, then what the month's payments were for. No hooks, so it
 * renders on the server.
 */
import React from "react";
import Link from "next/link";
import { Badge, Card, CardHeader, formatMoney } from "@/components/ui";
import { Stat } from "@/components/admin/overview/parts";
import { adminRoutes } from "@/lib/admin/routes";
import { collectionRate, dayShortLabel, monthLongLabel, type MonthDayLine, type MonthFigures } from "@/lib/billing-month";
import type { BillingMonth } from "@/services/billing-month.service";
import { ExpandableFigureTable } from "@/components/admin/billing/ExpandableFigureTable";
import { categoryRows } from "@/components/admin/billing/today/BillingDayView";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const rate = (f: Pick<MonthFigures, "expectedCents" | "collectedCents">) => {
  const r = collectionRate(f);
  return r == null ? null : `${r >= 99.95 ? "100" : r.toFixed(1)}%`;
};

export function BillingMonthView({ data }: { data: BillingMonth }) {
  const { when, location, summary } = data;
  const money = (cents: number) => formatMoney(cents, location.currency);
  const out = (cents: number) => money(cents ? -cents : 0);
  const { toDate, month } = summary;
  const label = monthLongLabel(when.month);
  /** Expected, less what came in and less what has not been billed yet. */
  const missed = (f: MonthFigures) => f.owedCents + f.writtenOffCents + f.refundedCents;
  const why = (f: MonthFigures) =>
    [
      f.owedCents ? `${money(f.owedCents)} still owed (${plural(f.owed, "invoice")})` : null,
      f.writtenOffCents ? `${money(f.writtenOffCents)} written off` : null,
      f.refundedCents ? `${money(f.refundedCents)} refunded` : null,
    ].filter(Boolean).join(" · ");
  const through = when.isCurrent ? `through ${dayShortLabel(when.today)}` : null;

  const cell = "px-3 py-2.5 text-right tabular-nums";
  const dayLine = (d: MonthDayLine) => {
    const dim = d.future ? "text-apple-text-tertiary" : "text-apple-text-secondary";
    const notCollected = missed(d);
    const notes = [
      d.owed ? `${d.owed} owed` : null,
      d.writtenOff ? `${d.writtenOff} written off` : null,
      d.refundedCents ? "refunded" : null,
    ].filter(Boolean).join(" · ");
    return (
      <tr key={d.day} className={`align-top ${d.isToday ? "bg-apple-blue/5" : ""}`}>
        <td className="whitespace-nowrap py-2.5 pr-3 text-left">
          {d.future ? (
            <span className="text-apple-text-tertiary">{dayShortLabel(d.day)}</span>
          ) : (
            <Link href={`${adminRoutes.loc.billing.today(location.slug)}${d.isToday ? "" : `?date=${d.day}`}`} className="font-medium text-apple-text hover:text-apple-blue">{dayShortLabel(d.day)}</Link>
          )}
          {d.isToday && <Badge tone="info" size="sm" className="ml-2">Today</Badge>}
        </td>
        <td className={`${cell} ${dim}`}>{d.due || "—"}</td>
        <td className={`${cell} ${d.future ? "text-apple-text-tertiary" : "text-apple-text"}`}>{d.expectedCents ? money(d.expectedCents) : "—"}</td>
        <td className={`${cell} ${dim}`}>{d.future ? (d.collectedCents ? money(d.collectedCents) : "—") : d.expectedCents ? money(d.collectedCents) : "—"}</td>
        <td className={`${cell} ${dim}`}>
          {d.future ? "—" : notCollected ? <span className="font-medium text-apple-red">{money(notCollected)}</span> : d.expectedCents && !d.toBillCents ? money(0) : "—"}
          {notes && <div className="text-apple-xs font-normal text-apple-text-tertiary">{notes}</div>}
          {!d.future && d.toBill > 0 && <div className="text-apple-xs font-normal text-apple-text-tertiary">{money(d.toBillCents)} still to bill ({d.toBill})</div>}
        </td>
        <td className={`${cell} ${dim}`}>{d.future ? "—" : d.takenCents ? money(d.takenCents) : "—"}</td>
      </tr>
    );
  };
  const footLine = (title: string, f: MonthFigures, top: boolean) => (
    <tr className={top ? "border-t border-apple-border" : ""}>
      <td className="whitespace-nowrap py-2.5 pr-3 text-left font-semibold text-apple-text">{title}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{f.due}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{money(f.expectedCents)}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{money(f.collectedCents)}{rate(f) && <span className="ml-1.5 text-apple-xs font-normal text-apple-text-tertiary">{rate(f)}</span>}</td>
      <td className={`${cell} font-semibold ${missed(f) ? "text-apple-red" : "text-apple-text"}`}>{money(missed(f))}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{money(f.takenCents)}</td>
    </tr>
  );

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Expected and collected" subtitle="Membership renewals, counted on the day each one was due" />
        <div className={`mt-4 grid gap-6 ${when.isCurrent ? "lg:grid-cols-2" : ""} [&>*]:min-w-0`}>
          {when.isCurrent && (
            <div>
              <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Month to date · {through}</h3>
              <dl className="grid grid-cols-3 gap-3">
                <Stat label="Expected to date" value={money(toDate.expectedCents)} hint={plural(toDate.due, "renewal")} />
                <Stat label="Collected" value={money(toDate.collectedCents)} tone="green" hint={rate(toDate) ? `${rate(toDate)} of expected` : undefined} />
                <Stat label="Not collected" value={money(missed(toDate))} tone={missed(toDate) ? "red" : undefined} hint={why(toDate) || (toDate.toBillCents ? undefined : "Nothing outstanding")} />
              </dl>
              {toDate.toBillCents > 0 && <p className="mt-2 text-apple-xs text-apple-text-secondary">{money(toDate.toBillCents)} of today&apos;s renewals ({toDate.toBill}) have not been billed yet.</p>}
            </div>
          )}
          <div>
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">{when.isCurrent ? `All of ${label}` : label}</h3>
            <dl className="grid grid-cols-3 gap-3">
              <Stat label={when.isCurrent ? "Expected for the month" : "Expected"} value={money(month.expectedCents)} hint={plural(month.due, "renewal")} />
              <Stat label={when.isCurrent ? "Collected so far" : "Collected"} value={money(month.collectedCents)} tone="green" hint={rate(month) ? `${rate(month)} of ${when.isCurrent ? "the month" : "expected"}` : undefined} />
              {when.isCurrent ? (
                <Stat label="Still to come" value={money(month.toBillCents)} hint={month.toBill ? `${plural(month.toBill, "renewal")} not billed yet` : "Every renewal has been billed"} />
              ) : (
                <Stat label="Not collected" value={money(missed(month))} tone={missed(month) ? "red" : undefined} hint={why(month) || "Nothing outstanding"} />
              )}
            </dl>
          </div>
        </div>
        <p className="mt-4 text-apple-xs text-apple-text-secondary">
          Everything taken {when.isCurrent ? "this month so far" : `in ${label}`}: <span className="font-medium text-apple-text">{money(data.money.netCents)}</span> from {plural(data.money.payments, "payment")}
          {data.money.refundedCents ? `, after ${money(data.money.refundedCents)} in refunds` : ""}. That includes new memberships, day passes, guests and renewals from earlier months paid late, none of which are expected money.
        </p>
      </Card>

      <Card>
        <CardHeader title="Day by day" subtitle="What was due each day, how much of it has been collected, and everything that was paid that day" />
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-apple-sm">
            <thead>
              <tr className="border-b border-apple-divider text-apple-xs uppercase tracking-wide text-apple-text-tertiary">
                <th className="whitespace-nowrap py-2 pr-3 text-left font-medium">Day</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Renewals due</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Expected</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Collected</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Not collected</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">All payments that day</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-apple-divider">{summary.days.map(dayLine)}</tbody>
            <tfoot>
              {when.isCurrent && footLine("Month to date", toDate, true)}
              {footLine(when.isCurrent ? "Whole month" : label, month, !when.isCurrent)}
            </tfoot>
          </table>
        </div>
        <p className="mt-3 text-apple-xs text-apple-text-secondary">
          Collected is counted against the day the renewal was due, however late it was paid. A member&apos;s first payment is not a renewal, so it is not expected.
          All payments that day is every payment taken that day less refunds, the same figure as the Today page. Click a day to open it.
          {data.fromGymDesk > 0 && " Renewals billed in GymDesk are shown as GymDesk recorded them."}
        </p>
      </Card>

      <Card>
        <CardHeader title="What came in" subtitle={`Payments taken ${when.isCurrent ? "this month so far" : `in ${label}`}, by what they were for, less refunds sent back`} />
        <div className="mt-3">
          {data.money.payments === 0 && data.money.refunds === 0 ? (
            <p className="text-apple-sm text-apple-text-tertiary">No payments {when.isCurrent ? "yet this month" : "were taken that month"}.</p>
          ) : (
            <>
              <ExpandableFigureTable
                head={["What it was for", "Payments", "Amount"]}
                rows={[...categoryRows(data.categories, money), ...(data.money.refunds ? [{ key: "refunds", label: "Refunds", cells: [String(data.money.refunds), out(data.money.refundedCents)] }] : [])]}
                foot={["Collected", String(data.money.payments), money(data.money.netCents)]}
              />
              {data.splitPayments > 0 && (
                <p className="mt-3 text-apple-xs text-apple-text-secondary">
                  A day pass bought with a guest is one payment. It is counted under Day passes and again under Additional guests, with the amount split between them.
                </p>
              )}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
