/**
 * The body of a location's billing Month page: what the month's membership dues
 * (renewals, and the first payment on new memberships) have brought in and what is still
 * expected, for the month and day by day, then what the month's payments were for.
 * No hooks, so it renders on the server.
 *
 * Expected is collected plus still to come. A past due, written-off or refunded
 * renewal is shown as not collected and never counted as expected.
 */
import React from "react";
import Link from "next/link";
import { Badge, Card, CardHeader, formatMoney } from "@/components/ui";
import { Stat } from "@/components/admin/overview/parts";
import { adminRoutes } from "@/lib/admin/routes";
import { collectionRate, dayShortLabel, monthLongLabel, notCollectedCents, toComeCents, type MonthDayLine, type MonthFigures } from "@/lib/billing-month";
import type { BillingMonth } from "@/services/billing-month.service";
import { ExpandableFigureTable } from "@/components/admin/billing/ExpandableFigureTable";
import { categoryRows } from "@/components/admin/billing/today/BillingDayView";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const share = (r: number | null) => (r == null ? null : `${r >= 99.95 ? "100" : r.toFixed(1)}%`);
/** Collected, of the renewals charged or tried so far. */
const rate = (f: MonthFigures) => share(collectionRate(f));

export function BillingMonthView({ data }: { data: BillingMonth }) {
  const { when, location, summary } = data;
  const money = (cents: number) => formatMoney(cents, location.currency);
  const out = (cents: number) => money(cents ? -cents : 0);
  const { toDate, month } = summary;
  const label = monthLongLabel(when.month);
  /** Past due, written off or refunded: never part of expected. */
  const missed = notCollectedCents;
  const why = (f: MonthFigures) =>
    [
      f.failedCents ? `${money(f.failedCents)} past due (${plural(f.failed, "invoice")})` : null,
      f.writtenOffCents ? `${money(f.writtenOffCents)} written off` : null,
      f.refundedCents ? `${money(f.refundedCents)} refunded` : null,
    ].filter(Boolean).join(" · ");
  const through = when.isCurrent ? `through ${dayShortLabel(when.today)}` : null;
  /** "12 new memberships ($1,200.00)", or nothing when there were none. New or returning members alike. */
  const firsts = (f: MonthFigures) => (f.firstPayments ? `${plural(f.firstPayments, "new membership")} (${money(f.firstPaymentCents)})` : null);

  const cell = "px-3 py-2.5 text-right tabular-nums";
  const dayLine = (d: MonthDayLine) => {
    const dim = d.future ? "text-apple-text-tertiary" : "text-apple-text-secondary";
    const notCollected = missed(d);
    const toCome = toComeCents(d);
    /** Renewals that have been invoiced, so there is something to have collected. */
    const billed = d.dueCents - d.toBillCents > 0;
    const notes = [
      d.failed ? `${d.failed} past due` : null,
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
        <td className={`${cell} ${dim}`}>
          {d.due || "—"}
          {d.firstPayments > 0 && <div className="text-apple-xs font-normal text-apple-text-tertiary">{d.firstPayments} new</div>}
        </td>
        <td className={`${cell} ${d.future ? "text-apple-text-tertiary" : "text-apple-text"}`}>{d.collectedCents || (billed && !d.future) ? money(d.collectedCents) : "—"}</td>
        <td className={`${cell} ${dim}`}>
          {notCollected ? <span className="font-medium text-apple-red">{money(notCollected)}</span> : billed && !d.future ? money(0) : "—"}
          {notes && <div className="text-apple-xs font-normal text-apple-text-tertiary">{notes}</div>}
        </td>
        <td className={`${cell} ${dim}`}>
          {toCome ? money(toCome) : "—"}
          {!d.future && d.toBill > 0 && <div className="text-apple-xs font-normal text-apple-text-tertiary">{plural(d.toBill, "renewal")} not billed yet</div>}
        </td>
        <td className={`${cell} ${dim}`}>{d.future ? "—" : d.takenCents ? money(d.takenCents) : "—"}</td>
      </tr>
    );
  };
  const footLine = (title: string, f: MonthFigures, top: boolean) => (
    <tr className={top ? "border-t border-apple-border" : ""}>
      <td className="whitespace-nowrap py-2.5 pr-3 text-left font-semibold text-apple-text">{title}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{f.due}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{money(f.collectedCents)}{rate(f) && <span className="ml-1.5 text-apple-xs font-normal text-apple-text-tertiary">{rate(f)}</span>}</td>
      <td className={`${cell} font-semibold ${missed(f) ? "text-apple-red" : "text-apple-text"}`}>{money(missed(f))}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{money(toComeCents(f))}</td>
      <td className={`${cell} font-semibold text-apple-text`}>{money(f.takenCents)}</td>
    </tr>
  );

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Expected and collected" subtitle="Membership dues: renewals on the day each one was due, and the first payment on each new membership on the day it started. Past due renewals are never counted as expected." />
        <div className={`mt-4 grid gap-6 ${when.isCurrent ? "lg:grid-cols-2" : ""} [&>*]:min-w-0`}>
          {when.isCurrent && (
            <div>
              <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Month to date · {through}</h3>
              <dl className="grid grid-cols-3 gap-3">
                <Stat label="Payments due so far" value={toDate.due.toLocaleString("en-US")} hint={[firsts(toDate) ? `${toDate.firstPayments} from new memberships` : null, toDate.toBill ? `${plural(toDate.toBill, "renewal")} not billed yet today` : "All renewals billed"].filter(Boolean).join(" · ")} />
                <Stat label="Collected" value={money(toDate.collectedCents)} tone="green" hint={rate(toDate) ? `${rate(toDate)} of the renewals charged` : undefined} />
                <Stat label="Not collected" value={money(missed(toDate))} tone={missed(toDate) ? "red" : undefined} hint={why(toDate) || "Nothing past due"} />
              </dl>
              {toDate.toBillCents > 0 && <p className="mt-2 text-apple-xs text-apple-text-secondary">{money(toDate.toBillCents)} of today&apos;s renewals ({toDate.toBill}) have not been billed yet.</p>}
            </div>
          )}
          <div>
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">{when.isCurrent ? `All of ${label}` : label}</h3>
            <dl className="grid grid-cols-3 gap-3">
              {when.isCurrent ? (
                <>
                  <Stat label="Expected for the month" value={money(month.expectedCents)} hint={["Collected plus still to come", firsts(month) ? `${money(month.firstPaymentCents)} of it from ${plural(month.firstPayments, "new membership")}` : null, "past due not counted"].filter(Boolean).join(" · ")} />
                  <Stat label="Collected so far" value={money(month.collectedCents)} tone="green" hint={month.expectedCents > 0 ? `${share((month.collectedCents / month.expectedCents) * 100)} of expected` : undefined} />
                  <Stat label="Still to come" value={money(toComeCents(month))} hint={month.toBill ? `${plural(month.toBill, "renewal")} not billed yet` : "Every renewal has been billed"} />
                </>
              ) : (
                <>
                  <Stat label="Payments due" value={month.due.toLocaleString("en-US")} hint={firsts(month) ? `${month.firstPayments} from new memberships` : undefined} />
                  <Stat label="Collected" value={money(month.collectedCents)} tone="green" hint={rate(month) ? `${rate(month)} of the renewals charged` : undefined} />
                  <Stat label="Not collected" value={money(missed(month))} tone={missed(month) ? "red" : undefined} hint={why(month) || "Nothing past due"} />
                </>
              )}
            </dl>
          </div>
        </div>
        <p className="mt-4 text-apple-xs text-apple-text-secondary">
          Everything taken {when.isCurrent ? "this month so far" : `in ${label}`}: <span className="font-medium text-apple-text">{money(data.money.netCents)}</span> from {plural(data.money.payments, "payment")}
          {data.money.refundedCents ? `, after ${money(data.money.refundedCents)} in refunds` : ""}. That also includes day passes, guest fees and renewals from earlier months paid late, none of which are this month&apos;s membership dues.
        </p>
      </Card>

      <Card>
        <CardHeader title="Day by day" subtitle="The membership payments due each day: what has been collected, what was not, what is still to be charged, and everything that was paid that day" />
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-apple-sm">
            <thead>
              <tr className="border-b border-apple-divider text-apple-xs uppercase tracking-wide text-apple-text-tertiary">
                <th className="whitespace-nowrap py-2 pr-3 text-left font-medium">Day</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Payments due</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Collected</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Not collected</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Still to come</th>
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
          Collected is counted against the day the renewal was due, however late it was paid. Not collected is past due, written off or refunded, and is never counted as expected:
          expected is Collected plus Still to come. The first payment on a new membership (a new member, or one coming back) is counted on the day it started, once it has been paid; the rate beside Collected is of renewals only.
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
