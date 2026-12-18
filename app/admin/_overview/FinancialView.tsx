import Link from "next/link";
import { Card, CardHeader } from "@/components/ui";
import { BarChart, DonutChart, LineChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { BarList, FigureTable, Kpi, LOCATION_COLORS, Note, Stat, SubHead, change, num, pct, signedPct, usd } from "@/components/admin/overview/parts";
import { adminRoutes } from "@/lib/admin/routes";
import { addMonths, monthLabel, seasonalFactors, ymOf, type MonthValue } from "@/lib/forecast";
import {
  REVENUE_CATEGORIES, buildMembershipHistory, duesByYear, getMemberships, getOutstanding, getRevenueByCategory, getRevenueByMonth, getScheduledRenewals, sumByMonth,
  type DuesYear, type MembershipRow, type RevenueCategory, type RevenueCategoryRow, type RevenueMonthRow, type ScheduledDay,
} from "@/services/org-analytics.service";
import { getRevenue, NO_REVENUE, type RevenueTotals } from "@/services/revenue.service";
import { getBillingMonth, type BillingMonth } from "@/services/billing-month.service";
import { GUEST_SOURCES, GUEST_SOURCE_HINTS } from "@/lib/billing-day";
import { collectionRate, dayShortLabel, monthLongLabel, notCollectedCents, toComeCents } from "@/lib/billing-month";
import { memberLifetimeValue } from "@/lib/overview-summary";
import { ExpandableFigureTable, type FigureRow } from "@/components/admin/billing/ExpandableFigureTable";
import { at, lastMonths, locationSeries, monthsBetween, safe, stackByLocation, sumOver, yearOverYear, type ViewProps } from "./shared";

const CATEGORY_COLORS: Record<RevenueCategory, string> = {
  "Membership dues": CHART_COLORS.blue,
  "Day passes": CHART_COLORS.green,
  "Additional guests": CHART_COLORS.orange,
  Lessons: CHART_COLORS.purple,
  League: CHART_COLORS.teal,
  Shop: CHART_COLORS.pink,
  Other: CHART_COLORS.gray,
};
const YEAR_COLORS = [CHART_COLORS.gray, CHART_COLORS.teal, CHART_COLORS.orange, CHART_COLORS.blue];

/** One location's dues for a year: the average month, with what it is an average of underneath. */
function DuesCell({ year }: { year: DuesYear | undefined }) {
  if (!year || (year.cents === 0 && year.months === 0)) return <>—</>;
  return (
    <div>
      <div className="font-medium text-apple-text">{year.averageCents != null ? `${usd(year.averageCents)} a month` : "—"}</div>
      <div className="text-apple-xs font-normal text-apple-text-tertiary">
        {year.months > 0 ? `${usd(year.finishedCents)} over ${year.months} full month${year.months === 1 ? "" : "s"}` : `${usd(year.cents)} so far`}
      </div>
    </div>
  );
}

export async function FinancialView({ locations, now }: ViewProps) {
  const ids = locations.map((l) => l.id);
  const lastYearStart = new Date(now.getFullYear() - 1, 0, 1);
  const sameDayLastYear = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
  const noRevenue = { total: { ...NO_REVENUE }, byLocation: new Map<string, RevenueTotals>() };

  const [revRows, categories, memberships, outstanding, scheduled, lastYtd, thisMonth] = await Promise.all([
    safe("revenue by month", () => getRevenueByMonth(ids), [] as RevenueMonthRow[]),
    safe("revenue by category", () => getRevenueByCategory(ids), [] as RevenueCategoryRow[]),
    safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe("outstanding", () => getOutstanding(ids), new Map<string, { cents: number; invoices: number; members: number }>()),
    safe("scheduled", () => getScheduledRenewals(ids, 30, now), [] as ScheduledDay[]),
    safe("last ytd", () => getRevenue({ locationIds: ids, start: lastYearStart, end: sameDayLastYear }), noRevenue),
    // Expected against collected, this month, one location at a time (each on its own clock).
    Promise.all(locations.map((l) => safe(`month ${l.slug}`, () => getBillingMonth({ locationId: l.id, now }), null as BillingMonth | null))),
  ]);

  const history = buildMembershipHistory(memberships, now);
  const currentYm = ymOf(now);
  const lastYm = addMonths(currentYm, -1);
  const net: MonthValue[] = sumByMonth(revRows, (r) => r.grossCents - r.refundedCents);
  const gross: MonthValue[] = sumByMonth(revRows, (r) => r.grossCents);
  const refunds: MonthValue[] = sumByMonth(revRows, (r) => r.refundedCents);
  const payments: MonthValue[] = sumByMonth(revRows, (r) => r.payments);
  const firstYm = net[0]?.ym ?? currentYm;
  const allMonths = monthsBetween(firstYm, currentYm);
  const series = locationSeries(locations);

  // Headline figures
  const mtd = at(net, currentYm);
  // The year so far is the year's months added up, so it is the "to date" row of By year below.
  const ytdCents = net.reduce((s, m) => (m.ym.startsWith(`${now.getFullYear()}-`) ? s + m.value : s), 0);
  const lastMonth = at(net, lastYm);
  const twoMonthsAgo = at(net, addMonths(currentYm, -2));
  const ttmMonths = lastMonths(13, now).slice(0, 12); // the 12 finished months before this one
  const priorTtmMonths = ttmMonths.map((ym) => addMonths(ym, -12));
  const ttm = sumOver(net, ttmMonths);
  const priorTtm = sumOver(net, priorTtmMonths);
  const ttmGross = sumOver(gross, ttmMonths);
  const ttmRefunds = sumOver(refunds, ttmMonths);
  const ttmPayments = sumOver(payments, ttmMonths);
  // Revenue per member and lifetime value: what an average member pays a month, for as long as an average member stays.
  const lifetime = memberLifetimeValue({ months: history.months, net, currentYm });
  const { members: membersLastMonth, perMemberCents: perMember, lifetimeMonths } = lifetime;
  const owed = [...outstanding.values()].reduce((s, o) => s + o.cents, 0);
  const owedMembers = [...outstanding.values()].reduce((s, o) => s + o.members, 0);
  const scheduledCents = scheduled.reduce((s, d) => s + d.cents, 0);
  const scheduledCount = scheduled.reduce((s, d) => s + d.count, 0);

  // Charts
  const byLocation = stackByLocation(revRows, locations, allMonths, (r) => (r.grossCents - r.refundedCents) / 100);
  const yoy = yearOverYear(net.map((m) => ({ ym: m.ym, value: m.value / 100 })), now);
  // Which months run above and below an average month, worked out from the history itself.
  const finished = net.filter((m) => m.ym < currentYm);
  const factors = finished.length ? seasonalFactors(finished.map((m) => m.value), Number(finished[0].ym.slice(5, 7)) - 1) : null;
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const ranked = factors ? factors.map((f, i) => ({ f, name: MONTH_NAMES[i] })).sort((a, b) => b.f - a.f) : [];
  const seasonNote = ranked.length
    ? `Busiest months: ${ranked.slice(0, 3).map((r, i) => `${r.name} (${Math.round(r.f * 100)}%${i === 0 ? " of an average month" : ""})`).join(", ")}. Quietest: ${ranked.slice(-3).reverse().map((r) => `${r.name} (${Math.round(r.f * 100)}%)`).join(", ")}.`
    : null;
  const months24 = lastMonths(24, now);
  /** Payments taken for one kind of thing in the given months, in cents. */
  const categoryCents = (yms: Set<string>, category: RevenueCategory, source?: string) =>
    categories.reduce((s, x) => (x.category === category && yms.has(x.ym) && (source == null || x.guestSource === source) ? s + x.cents : s), 0);
  const categoryChart = months24.map((ym) => {
    const row: Record<string, string | number> = { label: monthLabel(ym) };
    const only = new Set([ym]);
    for (const c of REVENUE_CATEGORIES) row[c] = Math.round(categoryCents(only, c) / 100);
    return row;
  });
  const ttmSet = new Set(ttmMonths);
  const categoryTotals = REVENUE_CATEGORIES.map((c) => ({ name: c, value: Math.round(categoryCents(ttmSet, c) / 100), color: CATEGORY_COLORS[c] })).filter((c) => c.value > 0);

  // The same payments as a table: this month, last month, the year so far and the last 12 full months.
  const year = String(now.getFullYear());
  const periods = [
    { label: "This month", yms: new Set([currentYm]) },
    { label: monthLabel(lastYm), yms: new Set([lastYm]) },
    { label: `${year} to date`, yms: new Set(allMonths.filter((ym) => ym.startsWith(year))) },
    { label: "Last 12 full months", yms: ttmSet },
  ];
  const categoryRows: FigureRow[] = REVENUE_CATEGORIES.map((c) => ({
    key: c,
    label: c,
    cells: periods.map((p) => usd(categoryCents(p.yms, c))),
    children:
      c === "Additional guests"
        ? GUEST_SOURCES.filter((g) => categories.some((x) => x.guestSource === g && x.cents > 0)).map((g) => ({ key: g, label: g, hint: GUEST_SOURCE_HINTS[g], cells: periods.map((p) => usd(categoryCents(p.yms, c, g))) }))
        : undefined,
  })).filter((r) => categories.some((x) => x.category === r.key && x.cents > 0));
  const categoryFoot = ["Payments taken", ...periods.map((p) => usd(REVENUE_CATEGORIES.reduce((s, c) => s + categoryCents(p.yms, c), 0)))];

  // Membership dues by year, with the average month, for each location.
  const duesAll = duesByYear(categories, null, now);
  const duesYears = duesAll.map((y) => y.year);
  const duesRows = locations.map((l) => ({ l, years: new Map(duesByYear(categories, l.id, now).map((y) => [y.year, y])) }));

  // Expected against collected, this month.
  const months = thisMonth.filter((m): m is BillingMonth => m != null);
  const usedCategories = REVENUE_CATEGORIES.filter((c) => categoryChart.some((r) => (r[c] as number) > 0));
  const refundChart = months24.map((ym) => ({ label: monthLabel(ym), refunds: Math.round(at(refunds, ym) / 100) }));
  const perMemberChart = months24
    .filter((ym) => ym < currentYm)
    .map((ym) => {
      const members = history.months.find((m) => m.ym === ym)?.active ?? 0;
      return { label: monthLabel(ym), perMember: members > 0 ? Math.round(at(net, ym) / members / 100) : 0 };
    });
  const scheduledChart = scheduled.map((d) => ({
    label: new Date(`${d.day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
    amount: Math.round(d.cents / 100),
  }));

  // Year by year
  const years = [...new Set(net.map((m) => m.ym.slice(0, 4)))].sort();
  const yearRows = years.map((y) => {
    const inYear = (m: MonthValue) => m.ym.startsWith(y);
    const g = gross.filter(inYear).reduce((s, m) => s + m.value, 0);
    const r = refunds.filter(inYear).reduce((s, m) => s + m.value, 0);
    const p = payments.filter(inYear).reduce((s, m) => s + m.value, 0);
    return { year: y, gross: g, refunds: r, net: g - r, payments: p };
  });

  const locationRows = locations.map((l, i) => {
    const mine = (rows: RevenueMonthRow[], yms: string[]) => {
      const want = new Set(yms);
      return rows.filter((r) => r.locationId === l.id && want.has(r.ym)).reduce((s, r) => s + r.grossCents - r.refundedCents, 0);
    };
    return { l, color: LOCATION_COLORS[i % LOCATION_COLORS.length], mtd: mine(revRows, [currentYm]), last: mine(revRows, [lastYm]), ttm: mine(revRows, ttmMonths), prior: mine(revRows, priorTtmMonths), mrr: history.mrrByLocation.get(l.id) ?? 0, owed: outstanding.get(l.id)?.cents ?? 0 };
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi label="Revenue this month" value={usd(mtd)} hint={`${monthLabel(lastYm)} finished at ${usd(lastMonth)}`} />
        <Kpi label={`Last month · ${monthLabel(lastYm)}`} value={usd(lastMonth)} delta={change(lastMonth, twoMonthsAgo)} deltaLabel="against the month before" />
        <Kpi label={`${now.getFullYear()} to date`} value={usd(ytdCents)} delta={change(ytdCents, lastYtd.total.netCents)} deltaLabel={`against ${usd(lastYtd.total.netCents)} by this date last year`} />
        <Kpi label="Last 12 full months" value={usd(ttm)} delta={change(ttm, priorTtm)} deltaLabel="against the 12 months before" />
        <Kpi label="Monthly recurring revenue" value={usd(history.mrrCents)} hint={`${usd(history.mrrCents * 12)} a year · ${num(history.mrrByPlan.reduce((s, p) => s + p.members, 0))} paying memberships`} />
        <Kpi label="Revenue per member" value={usd(perMember)} hint={`${monthLabel(lastYm)} revenue over ${num(membersLastMonth)} members`} />
        <Kpi label="Scheduled, next 30 days" value={usd(scheduledCents)} hint={`${num(scheduledCount)} renewals at list price`} />
        <Kpi label="Past due" value={usd(owed)} hint={`${num(owedMembers)} member${owedMembers === 1 ? "" : "s"} · unpaid invoices`} />
      </div>

      <Card>
        <CardHeader title="Revenue by month" subtitle="Payments taken less refunds sent back, since the first payment on record" />
        <div className="mt-4">
          <BarChart data={byLocation} xKey="label" series={series} stacked showLegend={locations.length > 1} yFormat="currency" height={300} />
        </div>
        <Note>The current month is to date. Revenue is counted the same way as on each location&apos;s Billing pages.</Note>
      </Card>

      {months.length > 0 && (
        <Card>
          <CardHeader
            title="Expected and collected this month"
            subtitle={`${monthLongLabel(months[0].when.month)} · membership dues (renewals and the first payment on new memberships): what has come in through ${dayShortLabel(months[0].when.today)} and what is still to be charged`}
          />
          <div className="mt-3">
            <FigureTable
              head={["Location", "Collected", "Not collected", "Rate", "Still to come", "Expected for the month", "All payments this month"]}
              rows={months.map((m) => {
                const f = m.summary.month;
                const missed = notCollectedCents(f);
                const r = collectionRate(f);
                return [
                  <Link key="l" href={adminRoutes.loc.billing.month(m.location.slug)} className="hover:text-apple-blue">{m.location.name}</Link>,
                  usd(f.collectedCents),
                  <span key="m" className={missed > 0 ? "font-medium text-apple-red" : ""}>{usd(missed)}</span>,
                  r == null ? "—" : pct(r, 1),
                  usd(toComeCents(f)),
                  <span key="e" className="font-semibold text-apple-text">{usd(f.expectedCents)}</span>,
                  usd(m.money.netCents),
                ];
              })}
              foot={
                months.length > 1
                  ? (() => {
                      const sum = (pick: (m: BillingMonth) => number) => months.reduce((s, m) => s + pick(m), 0);
                      const all = {
                        collectedCents: sum((m) => m.summary.month.collectedCents),
                        failedCents: sum((m) => m.summary.month.failedCents),
                        writtenOffCents: sum((m) => m.summary.month.writtenOffCents),
                        refundedCents: sum((m) => m.summary.month.refundedCents),
                        firstPaymentCents: sum((m) => m.summary.month.firstPaymentCents),
                      };
                      const r = collectionRate(all);
                      return [
                        "All locations",
                        usd(all.collectedCents),
                        usd(notCollectedCents(all)),
                        r == null ? "—" : pct(r, 1),
                        usd(sum((m) => toComeCents(m.summary.month))),
                        usd(sum((m) => m.summary.month.expectedCents)),
                        usd(sum((m) => m.money.netCents)),
                      ];
                    })()
                  : undefined
              }
            />
          </div>
          <Note>
            Expected is what has been collected on the month&apos;s membership dues plus the renewals still to be charged. Not collected is past due, written off or refunded: it is never counted as expected.
            The first payment on a new membership, whether the member is new or coming back, counts as dues collected on the day it started. Rate is collected as a share of the renewals charged so far. Day passes and guest fees are not dues.
            All payments this month is everything taken, less refunds. Open a location for the day by day breakdown.
          </Note>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Year against year" subtitle="The same months, one line per year" />
          <div className="mt-4">
            <LineChart data={yoy.rows} xKey="label" series={yoy.years.map((y, i) => ({ key: y, label: y, color: YEAR_COLORS[(YEAR_COLORS.length - yoy.years.length + i + YEAR_COLORS.length) % YEAR_COLORS.length] }))} showLegend yFormat="currency" height={280} />
          </div>
          {seasonNote && <Note>{seasonNote}</Note>}
        </Card>
        <Card>
          <CardHeader title="By year" subtitle="What came in, what went back, and what was kept" />
          <div className="mt-4">
            <FigureTable
              head={["Year", "Payments", "Refunds", "Revenue", "Growth", "Count", "Average"]}
              rows={yearRows.map((y, i) => [
                y.year === String(now.getFullYear()) ? `${y.year} to date` : y.year,
                usd(y.gross),
                usd(y.refunds),
                <span key="n" className="font-medium text-apple-text">{usd(y.net)}</span>,
                // Growth only against a full year: the opening months of the business would make it meaningless.
                i > 0 && y.year !== String(now.getFullYear()) && (allMonths[0] ?? "9999") <= `${yearRows[i - 1].year}-01` ? signedPct(change(y.net, yearRows[i - 1].net)) : "—",
                num(y.payments),
                y.payments > 0 ? usd(y.gross / y.payments) : "—",
              ])}
            />
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3">
            <Stat label="Refunded, last 12 months" value={ttmGross > 0 ? pct((ttmRefunds / ttmGross) * 100, 1) : "—"} hint={`${usd(ttmRefunds)} of ${usd(ttmGross)}`} />
            <Stat label="Average payment" value={ttmPayments > 0 ? usd(ttmGross / ttmPayments) : "—"} hint={`${num(ttmPayments)} payments in 12 months`} />
            <Stat label="Lifetime value of a member" value={lifetimeMonths ? usd(perMember * lifetimeMonths) : "—"} hint={lifetimeMonths ? `${usd(perMember)} a month for about ${lifetimeMonths.toFixed(1)} months` : undefined} />
          </dl>
        </Card>
      </div>

      {duesYears.length > 0 && (
        <Card>
          <CardHeader title="Membership dues by year" subtitle="The average month of dues collected at each location, less refunds" />
          <div className="mt-3">
            <FigureTable
              head={["Location", ...duesAll.map((y) => (y.toDate ? `${y.year} to date` : y.year))]}
              rows={duesRows.map((r) => [
                <Link key="l" href={adminRoutes.loc.billing.accounting(r.l.slug)} className="hover:text-apple-blue">{r.l.name}</Link>,
                ...duesYears.map((y) => <DuesCell key={y} year={r.years.get(y)} />),
              ])}
              foot={locations.length > 1 ? ["All locations", ...duesAll.map((y) => <DuesCell key={y.year} year={y} />)] : undefined}
            />
          </div>
          <Note>
            Dues are membership payments: first payments, renewals, upgrades and membership fees. Day passes, guest fees, lessons and shop sales are left out.
            The average is over full months only, so the current month does not pull this year down, and a location&apos;s first year starts with its first dues payment.
          </Note>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2">
          <CardHeader title="What the money was for" subtitle="Payments taken, last 24 months, before refunds" />
          <div className="mt-4">
            <BarChart data={categoryChart} xKey="label" series={usedCategories.map((c) => ({ key: c, label: c, color: CATEGORY_COLORS[c] }))} stacked showLegend yFormat="currency" height={280} />
          </div>
          <Note>Payments brought over from GymDesk are sorted by the name of what was sold; payments made in the admin by their plan.</Note>
        </Card>
        <Card>
          <CardHeader title="Mix" subtitle="Last 12 full months" />
          <div className="mt-2">
            {categoryTotals.length ? <DonutChart data={categoryTotals} centerValue={usd(categoryTotals.reduce((s, c) => s + c.value, 0) * 100)} centerLabel="Payments" height={280} /> : <p className="py-8 text-center text-apple-sm text-apple-text-tertiary">No payments yet.</p>}
          </div>
        </Card>
      </div>

      {categoryRows.length > 0 && (
        <Card>
          <CardHeader title="Payments by what they were for" subtitle="Payments taken, before refunds. Open Additional guests to see where the guests were added." />
          <div className="mt-3">
            <ExpandableFigureTable head={["What it was for", ...periods.map((p) => p.label)]} rows={categoryRows} foot={categoryFoot} />
          </div>
          <Note>
            Additional guests is money paid for guests on one visit: added to a member&apos;s reservation, bought with a day pass, or added at the bay kiosk.
            A guest who is part of a monthly membership (Tin Cup + Guest) is membership dues. A day pass bought with guests is split between Day passes and Additional guests.
          </Note>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Recurring revenue" subtitle={`${usd(history.mrrCents)} a month from memberships running today`} />
          <div className="mt-4 grid gap-x-8 gap-y-6 sm:grid-cols-2">
            <div className="min-w-0">
              <SubHead>By plan</SubHead>
              <BarList rows={history.mrrByPlan.map((p) => ({ label: p.plan, value: p.cents, note: `${num(p.members)} member${p.members === 1 ? "" : "s"}`, color: CHART_COLORS.blue }))} format={usd} empty="No memberships running." />
            </div>
            <div className="min-w-0">
              <SubHead>By location</SubHead>
              <BarList rows={locationRows.map((r) => ({ label: r.l.shortName, value: r.mrr, color: r.color }))} format={usd} />
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-3 gap-3">
            <Stat label="Average membership" value={history.mrrByPlan.length ? usd(history.mrrCents / Math.max(1, history.mrrByPlan.reduce((s, p) => s + p.members, 0))) : "—"} hint="a month" />
            <Stat label="On hold (frozen)" value={usd(history.frozenCents)} hint={`${num(history.frozenCount)} memberships, not counted above`} />
            <Stat label="Set to end" value={usd(history.endingSoon.cents)} tone={history.endingSoon.count ? "orange" : undefined} hint={`${num(history.endingSoon.count)} with a cancellation scheduled`} />
          </dl>
        </Card>
        <Card>
          <CardHeader title="Renewals due, next 30 days" subtitle={`${usd(scheduledCents)} from ${num(scheduledCount)} memberships`} />
          <div className="mt-4">
            <BarChart data={scheduledChart} xKey="label" series={[{ key: "amount", label: "Due", color: CHART_COLORS.green }]} yFormat="currency" height={240} />
          </div>
          <Note>Each membership at its own price, before tax, card fees and discounts. Memberships set to end are left out.</Note>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Revenue per member" subtitle="A month's revenue over the members at the end of that month" />
          <div className="mt-4">
            <LineChart data={perMemberChart} xKey="label" series={[{ key: "perMember", label: "Per member", color: CHART_COLORS.indigo }]} yFormat="currency" height={220} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Refunds" subtitle="Money sent back, last 24 months" />
          <div className="mt-4">
            <BarChart data={refundChart} xKey="label" series={[{ key: "refunds", label: "Refunds", color: CHART_COLORS.red }]} yFormat="currency" height={220} />
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="By location" />
        <div className="mt-3">
          <FigureTable
            head={["Location", "This month", monthLabel(lastYm), "Last 12 months", "Change", "Monthly recurring", "Past due"]}
            rows={locationRows.map((r) => [
              <Link key="l" href={adminRoutes.loc.billing.root(r.l.slug)} className="hover:text-apple-blue">{r.l.name}</Link>,
              usd(r.mtd),
              usd(r.last),
              usd(r.ttm),
              signedPct(change(r.ttm, r.prior)),
              usd(r.mrr),
              <span key="o" className={r.owed > 0 ? "font-medium text-apple-red" : ""}>{usd(r.owed)}</span>,
            ])}
            foot={locations.length > 1 ? ["All locations", usd(mtd), usd(lastMonth), usd(ttm), signedPct(change(ttm, priorTtm)), usd(history.mrrCents), usd(owed)] : undefined}
          />
        </div>
      </Card>
    </div>
  );
}
