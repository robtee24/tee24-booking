import Link from "next/link";
import { Building2, MessageSquare, Settings, Users } from "lucide-react";
import { Badge, Card, CardHeader } from "@/components/ui";
import { AreaChart, BarChart, LineChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { Kpi, Note, change, num, usd } from "@/components/admin/overview/parts";
import { ExpandableFigureTable, type FigureRow } from "@/components/admin/billing/ExpandableFigureTable";
import { LocationRowActions } from "@/components/admin/staff/LocationRowActions";
import { rangeBounds, rangeDates, type RangeKey } from "@/components/admin/staff/DateRangeSelect";
import { adminRoutes } from "@/lib/admin/routes";
import { GUEST_SOURCE_HINTS, type DayCategory } from "@/lib/billing-day";
import { collectionRate } from "@/lib/billing-month";
import { addMonths, forecastParts, monthLabel, ymOf, type MonthValue } from "@/lib/forecast";
import { memberLifetimeValue, recurringThisMonth, visitsPerMember, yearOutlook } from "@/lib/overview-summary";
import type { TakingsByType, TypeFigures } from "@/lib/takings-by-type";
import { getTakingsByType } from "@/services/billing-day.service";
import { getBillingMonth, type BillingMonth } from "@/services/billing-month.service";
import { getScheduledThisMonth } from "@/services/dashboard.service";
import {
  buildMembershipHistory, firstTimeMembersBetween, getAllOrgLocations, getMemberships, getOutstanding, getRevenueByMonth, getStatusCounts, getTodayStats, getVisitPatterns, getVisitsByMonth, monthProgress, sumByMonth,
  type MembershipRow, type RevenueMonthRow, type StatusCounts, type TodayStats, type VisitMonthRow, type VisitPatterns,
} from "@/services/org-analytics.service";
import { getRevenue, NO_REVENUE, type RevenueTotals } from "@/services/revenue.service";
import { addUpParts, forecastPart, lastMonths, locationMonths, locationSeries, safe, seasonCalendars, stackByLocation, type ViewProps } from "./shared";

const EMPTY_TODAY: TodayStats = { visitsToday: new Map(), leads30d: new Map(), unassignedLeads30d: 0, atRisk: new Map() };
const EMPTY_PATTERNS: VisitPatterns = { byHour: [], byDay: [], days: 30 };

/** What the less obvious types of charge cover. */
const TYPE_HINTS: Partial<Record<DayCategory, string>> = {
  "New memberships": "The first payment on a membership, taken the day it started",
  Renewals: "Every membership payment after the first",
  "Additional guests": "Guest fees on reservations, day passes and at the kiosk",
  Shop: "Gift certificates and anything else sold in the shop",
};

/** A count of payments and their amount, as two cells; a dash where there were none. */
const figureCells = (f: TypeFigures): string[] => [
  f.monthPayments ? num(f.monthPayments) : "—", f.monthPayments ? usd(f.monthCents) : "—",
  f.yearPayments ? num(f.yearPayments) : "—", f.yearPayments ? usd(f.yearCents) : "—",
];

/** Payments by type of charge as table rows: this month so far beside the year so far. */
function typeRows(t: TakingsByType): FigureRow[] {
  const rows: FigureRow[] = t.lines.map((l) => ({
    key: l.category,
    label: l.category,
    hint: TYPE_HINTS[l.category],
    cells: figureCells(l),
    children: l.guestSources?.map((g) => ({ key: g.source, label: g.source, hint: GUEST_SOURCE_HINTS[g.source], cells: figureCells(g) })),
  }));
  if (t.year.refunds > 0) {
    rows.push({
      key: "refunds",
      label: "Refunds",
      hint: "Sent back to the customer, whatever the payment was for",
      cells: [t.month.refunds ? num(t.month.refunds) : "—", t.month.refunds ? `−${usd(t.month.refundedCents)}` : "—", num(t.year.refunds), `−${usd(t.year.refundedCents)}`],
    });
  }
  return rows;
}

/**
 * `scope` is "location" when the page is one location's own Analytics: the links for managing
 * locations and the organization are left off.
 */
export async function SummaryView({ locations, now, range, viewHref, scope = "organization" }: ViewProps & { range: RangeKey; viewHref: (view: string) => string; scope?: "organization" | "location" }) {
  const org = scope === "organization";
  const ids = locations.map((l) => l.id);
  const bounds = rangeBounds(range, now);
  const showPending = range === "ytd" || range === "mtd";

  const noRevenue = { total: { ...NO_REVENUE }, byLocation: new Map<string, RevenueTotals>() };

  const [revenue, pending, status, today, revRows, memberships, patterns, outstanding, billing, visitMonths, everyLocation, byType] = await Promise.all([
    safe("revenue", () => getRevenue({ locationIds: ids, start: bounds.start, end: bounds.end }), noRevenue),
    showPending ? safe("scheduled", () => getScheduledThisMonth(ids, now), { cents: 0, count: 0 }) : Promise.resolve({ cents: 0, count: 0 }),
    safe("status", () => getStatusCounts(ids), new Map<string, StatusCounts>()),
    safe("today", () => getTodayStats(ids, now), EMPTY_TODAY),
    safe("revenue by month", () => getRevenueByMonth(ids), [] as RevenueMonthRow[]),
    safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe("visits", () => getVisitPatterns(ids, 30, now), EMPTY_PATTERNS),
    safe("outstanding", () => getOutstanding(ids), new Map<string, { cents: number; invoices: number; members: number }>()),
    // This calendar month's renewals, one location at a time (each on its own clock): the figures on Billing → Month.
    Promise.all(locations.map((l) => safe(`month ${l.slug}`, () => getBillingMonth({ locationId: l.id, now }), null as BillingMonth | null))),
    safe("visits by month", () => getVisitsByMonth(ids), { rows: [] as VisitMonthRow[], uniqueMembers: [] as MonthValue[] }),
    safe("every location", () => getAllOrgLocations(), locations),
    // Every payment this year sorted by what it was for, as on Billing → Today and Month.
    safe("payments by type", () => getTakingsByType(locations, now), null as TakingsByType | null),
  ]);

  const history = buildMembershipHistory(memberships, now);
  const newByLoc = firstTimeMembersBetween(memberships, bounds.start, bounds.end);
  const totals = locations.reduce(
    (t, l) => {
      const s = status.get(l.id);
      return {
        active: t.active + (s?.active ?? 0),
        frozen: t.frozen + (s?.frozen ?? 0),
        guests: t.guests + (s?.guests ?? 0),
        visitsToday: t.visitsToday + (today.visitsToday.get(l.id) ?? 0),
        leads: t.leads + (today.leads30d.get(l.id) ?? 0),
        atRisk: t.atRisk + (today.atRisk.get(l.id) ?? 0),
        owed: t.owed + (outstanding.get(l.id)?.cents ?? 0),
        newMembers: t.newMembers + (newByLoc.get(l.id) ?? 0),
      };
    },
    { active: 0, frozen: 0, guests: 0, visitsToday: 0, leads: today.unassignedLeads30d, atRisk: 0, owed: 0, newMembers: 0 },
  );

  // Trends
  const currentYm = ymOf(now);
  const months24 = lastMonths(24, now);
  const series = locationSeries(locations);
  const revenueChart = stackByLocation(revRows, locations, months24, (r) => (r.grossCents - r.refundedCents) / 100);
  const memberChart = months24.map((ym) => {
    const row: Record<string, string | number> = { label: monthLabel(ym), total: history.months.find((m) => m.ym === ym)?.active ?? 0 };
    for (const l of locations) row[l.slug] = history.byLocation.get(l.id)?.find((m) => m.ym === ym)?.active ?? 0;
    return row;
  });
  const lastMonthEnd = history.months.find((m) => m.ym === addMonths(currentYm, -1))?.active ?? 0;
  const membersNow = history.months.at(-1)?.active ?? 0;

  // Visits by club day, last 30 days.
  const dayKeys = [...new Set(patterns.byDay.map((d) => d.day))].sort();
  const slugById = new Map(locations.map((l) => [l.id, l.slug]));
  const dailyVisits = dayKeys.map((day) => {
    const row: Record<string, string | number> = { label: new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) };
    for (const l of locations) row[l.slug] = 0;
    for (const d of patterns.byDay) if (d.day === day && slugById.has(d.locationId)) row[slugById.get(d.locationId)!] = d.visits;
    return row;
  });
  const visits30 = patterns.byDay.reduce((s, d) => s + d.visits, 0);
  const visits7 = patterns.byDay.filter((d) => d.day >= new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10)).reduce((s, d) => s + d.visits, 0);

  // A first look at what is coming: the next three months of revenue, worked out as on the Forecast tab.
  // Each location is forecast on its own (its opening months left out) and the forecasts are added up;
  // the month in progress leans on the pace so far.
  const net = (r: RevenueMonthRow) => (r.grossCents - r.refundedCents) / 100;
  const revenueParts = locations.map((l) => forecastPart(l, locationMonths(revRows, net, l.id), currentYm));
  // A location with a short record follows the time-of-year pattern of the whole business.
  const everyone = everyLocation.length ? everyLocation : locations;
  const revEveryone = everyone.every((l) => ids.includes(l.id)) ? revRows : await safe("revenue by month, every location", () => getRevenueByMonth(everyone.map((l) => l.id)), revRows);
  const { season } = seasonCalendars(everyone.map((l) => forecastPart(l, locationMonths(revEveryone, net, l.id), currentYm)));
  const netByMonth = addUpParts(revenueParts);
  const thisMonth = { ym: currentYm, progress: monthProgress(now), mode: "sum" as const };
  const outlook = forecastParts(revenueParts, addMonths(currentYm, 2), { integer: true, seasonal: season, current: thisMonth });

  // This calendar month's recurring payments: renewals due in the month and the first payment on new memberships, and what has become of them.
  // Expected is what is in hand plus what is still to be charged; a past due renewal is never counted on.
  const billingMonths = billing.filter((m): m is BillingMonth => m != null);
  const hasMonth = billingMonths.length > 0;
  const recurring = recurringThisMonth(billingMonths.map((m) => m.summary));
  const recurringByLoc = new Map(billingMonths.map((m) => [m.location.id, m.summary.month.expectedCents]));
  const monthName = new Date(`${billingMonths[0]?.when.month ?? currentYm}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  const collectedRate = collectionRate(recurring);
  const lostCents = recurring.writtenOffCents + recurring.refundedCents;

  // The year: what is in, and what the Forecast tab expects it to come to.
  const thisYear = Number(currentYm.slice(0, 4));
  // The year so far: the year's months added up, each on its club's calendar, as on the Financial tab.
  const ytdCents = revRows.reduce((s, r) => (r.ym.startsWith(`${thisYear}-`) ? s + r.grossCents - r.refundedCents : s), 0);
  const netToDate = revenueParts.reduce((s, p) => s + (p.toDate ?? 0), 0);
  const yearForecast = yearOutlook({ history: netByMonth, currentYm, toDate: netToDate, progress: monthProgress(now), parts: revenueParts, seasonal: season });
  // Never less than what has already been collected.
  const yearExpectedCents = yearForecast ? Math.max(yearForecast.expected * 100, ytdCents) : null;

  // Visits per member this month, and what a member is worth over their stay.
  const lastYm = addMonths(currentYm, -1);
  const visitsIn = (ym: string) => visitMonths.rows.filter((r) => r.ym === ym).reduce((s, r) => s + r.visits, 0);
  const visitsThisMonth = visitsIn(currentYm);
  const uses = visitsPerMember({ visits: visitsThisMonth, members: membersNow, progress: monthProgress(now) });
  const usesLastMonth = lastMonthEnd > 0 ? visitsIn(lastYm) / lastMonthEnd : null;
  const lifetime = memberLifetimeValue({ months: history.months, net: sumByMonth(revRows, (r) => r.grossCents - r.refundedCents), currentYm });

  // Revenue for the period. For this month it is each location's own calendar month (the "All payments"
  // total on its Billing → Month page), so the locations always add up to the figure shown here.
  const monthRevenue = range === "mtd" && billingMonths.length === locations.length;
  const revenueNet = monthRevenue ? billingMonths.reduce((s, m) => s + m.money.netCents, 0) : revenue.total.netCents;
  const revenueAt = (locationId: string) => (monthRevenue ? billingMonths.find((m) => m.location.id === locationId)?.money.netCents : revenue.byLocation.get(locationId)?.netCents) ?? 0;
  const hqId = locations[0]?.id ?? null;
  const rangeLabel = range === "mtd" ? "this month" : bounds.label.toLowerCase();

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi label="Active members" value={num(totals.active)} hint={`${num(totals.frozen)} frozen · ${num(totals.guests)} guests on file`} href={viewHref("members")} />
        <Kpi
          label={`Recurring revenue expected · ${monthName}`}
          value={hasMonth ? usd(recurring.expectedCents) : "—"}
          hint={hasMonth ? [`${usd(recurring.collectedCents)} collected${recurring.toComeCents > 0 ? ` + ${usd(recurring.toComeCents)} still to be charged` : ""}`, recurring.firstPayments > 0 ? `${usd(recurring.firstPaymentCents)} of it from ${num(recurring.firstPayments)} new membership${recurring.firstPayments === 1 ? "" : "s"}` : null, "past due not counted"].filter(Boolean).join(" · ") : "Could not be loaded"}
          href={viewHref("financial")}
        />
        <Kpi
          label={`Recurring collected · ${monthName}`}
          value={hasMonth ? usd(recurring.collectedCents) : "—"}
          hint={hasMonth ? [collectedRate != null ? `${collectedRate.toFixed(1)}% of the renewals charged so far` : "Nothing charged yet", lostCents > 0 ? `${usd(lostCents)} written off or refunded` : null].filter(Boolean).join(" · ") : undefined}
          href={viewHref("financial")}
        />
        <Kpi
          label={`Failed payments · ${monthName}`}
          value={hasMonth ? usd(recurring.failedCents) : "—"}
          hint={hasMonth ? `${num(recurring.failed)} renewal${recurring.failed === 1 ? "" : "s"} due this month, still unpaid · not in expected · older balances not counted` : undefined}
          href={viewHref("members")}
        />
        <Kpi
          label={`Revenue · ${range === "mtd" ? "this month" : bounds.label}`}
          value={usd(revenueNet)}
          hint={showPending && pending.cents > 0 ? `${usd(pending.cents)} more scheduled this month (${usd(revenueNet + pending.cents)} in all)` : rangeDates(bounds)}
          href={viewHref("financial")}
        />
        <Kpi label={`Collected · ${thisYear} to date`} value={usd(ytdCents)} hint="Every payment less refunds, since January 1" href={viewHref("financial")} />
        <Kpi
          label={`Expected for ${thisYear}`}
          value={yearExpectedCents != null ? usd(yearExpectedCents) : "—"}
          hint={
            yearForecast && yearExpectedCents != null
              ? `${usd(Math.max(0, yearExpectedCents - ytdCents))} more by December 31, from the forecast · likely ${usd(Math.max(yearForecast.low * 100, ytdCents))} – ${usd(Math.max(yearForecast.high * 100, ytdCents))}`
              : "Needs a finished month to forecast from"
          }
          href={viewHref("forecast")}
        />
        <Kpi
          label="Lifetime value of a member"
          value={lifetime.valueCents != null ? usd(lifetime.valueCents) : "—"}
          hint={lifetime.lifetimeMonths != null ? `${usd(lifetime.perMemberCents)} a month for about ${lifetime.lifetimeMonths.toFixed(1)} months` : "Not enough history yet"}
          href={viewHref("financial")}
        />
        <Kpi label={`New members · ${rangeLabel}`} value={num(totals.newMembers)} hint="First membership started in the period" href={viewHref("members")} />
        <Kpi label="Visits today" value={num(totals.visitsToday)} hint={`${num(visits7)} in 7 days · ${num(visits30)} in 30 days`} href={viewHref("usage")} />
        <Kpi label="Members, change this month" value={`${membersNow - lastMonthEnd >= 0 ? "+" : "−"}${num(Math.abs(membersNow - lastMonthEnd))}`} delta={change(membersNow, lastMonthEnd)} deltaLabel="against the end of last month" hint={`${num(membersNow)} memberships running`} href={viewHref("members")} />
        <Kpi
          label={`Visits per member · ${monthName}`}
          value={uses.soFar != null ? uses.soFar.toFixed(1) : "—"}
          hint={[`${num(visitsThisMonth)} visits over ${num(membersNow)} members so far`, uses.pace != null ? `on pace for ${uses.pace.toFixed(1)}` : null, usesLastMonth != null ? `${monthLabel(lastYm)} was ${usesLastMonth.toFixed(1)}` : null].filter(Boolean).join(" · ")}
          href={viewHref("usage")}
        />
      </div>

      <Card>
        <CardHeader
          title="What came in, by type of charge"
          subtitle={`Payments taken in ${monthName} so far and in ${thisYear} so far, by what they were for, less refunds sent back`}
          action={<Link href={viewHref("financial")} className="text-apple-sm font-medium text-apple-blue hover:underline">Financial →</Link>}
        />
        <div className="mt-3">
          {byType == null ? (
            <p className="text-apple-sm text-apple-text-tertiary">This breakdown could not be loaded just now. Reload the page to try again.</p>
          ) : (
            <>
              <ExpandableFigureTable
                head={["Type of charge", `Payments, ${monthName}`, `${monthName} to date`, `Payments, ${thisYear}`, `${thisYear} to date`]}
                rows={typeRows(byType)}
                foot={["Collected", num(byType.month.payments), usd(byType.month.netCents), num(byType.year.payments), usd(byType.year.netCents)]}
              />
              <p className="mt-3 text-apple-xs text-apple-text-secondary">
                Sorted the same way as each location&apos;s Billing → Today and Month pages. A membership payment is a new membership when it was taken the day the membership started, and a renewal otherwise.
                {byType.splitPayments > 0 && " A day pass bought with a guest is one payment, counted under Day passes and again under Additional guests with the amount split between them."}
              </p>
            </>
          )}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Revenue" subtitle="Payments less refunds, last 24 months" action={<Link href={viewHref("financial")} className="text-apple-sm font-medium text-apple-blue hover:underline">Financial →</Link>} />
          <div className="mt-4">
            <BarChart data={revenueChart} xKey="label" series={series} stacked showLegend={locations.length > 1} yFormat="currency" height={260} />
          </div>
          {outlook.points.length > 0 && (
            <Note>
              Expected next: {outlook.points.map((p) => `${monthLabel(p.ym)} ${usd(p.value * 100)}`).join(" · ")}.{" "}
              <Link href={viewHref("forecast")} className="font-medium text-apple-blue hover:underline">See the forecast →</Link>
            </Note>
          )}
        </Card>
        <Card>
          <CardHeader title="Members" subtitle="Memberships running at each month end, last 24 months" action={<Link href={viewHref("members")} className="text-apple-sm font-medium text-apple-blue hover:underline">Members →</Link>} />
          <div className="mt-4">
            <LineChart data={memberChart} xKey="label" series={[...(locations.length > 1 ? [{ key: "total", label: "All locations", color: CHART_COLORS.gray }] : []), ...series]} showLegend={locations.length > 1} height={260} />
          </div>
          <Note>Frozen memberships are not counted. The current month is to date.</Note>
        </Card>
      </div>

      <Card>
        <CardHeader title="Visits" subtitle="Check-ins per day, last 30 days" action={<Link href={viewHref("usage")} className="text-apple-sm font-medium text-apple-blue hover:underline">Visits and bays →</Link>} />
        <div className="mt-4">
          {dailyVisits.length ? <AreaChart data={dailyVisits} xKey="label" series={series} stacked showLegend={locations.length > 1} height={220} /> : <p className="py-8 text-center text-apple-sm text-apple-text-tertiary">No visits recorded in the last 30 days.</p>}
        </div>
      </Card>

      <Card padded={false}>
        <CardHeader title={org ? "By location" : "At a glance"} subtitle={`Revenue and new members for ${rangeLabel} · recurring expected is ${monthName}'s renewals and new memberships, past due left out · everything else as of now`} className="p-5 pb-3" />
        {locations.length === 0 ? (
          <p className="px-5 pb-5 text-apple-sm text-apple-text-tertiary">No locations accessible.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-apple-sm">
              <thead className="border-y border-apple-divider bg-apple-fill-secondary text-apple-xs uppercase text-apple-text-tertiary">
                <tr>
                  <th className="px-5 py-2 text-left">Location</th>
                  <th className="px-3 py-2 text-right">Active</th>
                  <th className="px-3 py-2 text-right">Frozen</th>
                  <th className="px-3 py-2 text-right">Guests</th>
                  <th className="px-3 py-2 text-right">Recurring expected</th>
                  <th className="px-3 py-2 text-right">Revenue</th>
                  <th className="px-3 py-2 text-right">New</th>
                  <th className="px-3 py-2 text-right">Leads 30d</th>
                  <th className="px-3 py-2 text-right">Visits today</th>
                  <th className="px-3 py-2 text-right">At risk</th>
                  <th className="px-3 py-2 text-right">Past due</th>
                  {org && <th className="px-3 py-2" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-apple-divider">
                {locations.map((l) => {
                  const s = status.get(l.id);
                  const risk = today.atRisk.get(l.id) ?? 0;
                  const owed = outstanding.get(l.id)?.cents ?? 0;
                  return (
                    <tr key={l.id} className="hover:bg-apple-fill-secondary/60">
                      <td className="px-5 py-2.5">
                        <div className="flex items-center gap-2">
                          <Link href={adminRoutes.loc.dashboard(l.slug)} className="font-medium text-apple-text hover:text-apple-blue">{l.name}</Link>
                          {l.id === hqId && locations.length > 1 && <Badge tone="info" size="sm">HQ</Badge>}
                          {l.disabled && <Badge tone="danger" size="sm">Disabled</Badge>}
                        </div>
                        <div className="text-apple-xs text-apple-text-tertiary">{[l.city, l.state].filter(Boolean).join(", ") || l.slug}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(s?.active ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(s?.frozen ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(s?.guests ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{recurringByLoc.has(l.id) ? usd(recurringByLoc.get(l.id) ?? 0) : "—"}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{usd(revenueAt(l.id))}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(newByLoc.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(today.leads30d.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(today.visitsToday.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums"><span className={risk > 0 ? "font-semibold text-apple-orange" : ""}>{num(risk)}</span></td>
                      <td className="px-3 py-2.5 text-right tabular-nums"><span className={owed > 0 ? "font-semibold text-apple-red" : ""}>{usd(owed)}</span></td>
                      {org && <td className="px-3 py-2.5 text-right"><LocationRowActions slug={l.slug} name={l.name} /></td>}
                    </tr>
                  );
                })}
              </tbody>
              {locations.length > 1 && (
                <tfoot className="border-t border-apple-border font-semibold">
                  <tr>
                    <td className="px-5 py-2.5">All locations</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.active)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.frozen)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.guests)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{hasMonth ? usd(recurring.expectedCents) : "—"}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{usd(revenueNet)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.newMembers)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.leads)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.visitsToday)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(totals.atRisk)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{usd(totals.owed)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        <p className="px-5 pb-4 pt-3 text-apple-xs text-apple-text-secondary">
          At risk is the admin&apos;s own estimate (churn score of 60 or more). {today.unassignedLeads30d > 0 ? `${num(today.unassignedLeads30d)} of the new leads are not yet assigned to a location.` : ""}
        </p>
      </Card>

      {org && <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <NavCard href={adminRoutes.messaging()} label="Messaging" description="Build a list and message members, past members and guests." icon={<MessageSquare className="h-5 w-5" />} accent="blue" />
        <NavCard href={adminRoutes.locations()} label="Locations" description="Manage hours, bays, Kisi, and Bay App." icon={<Building2 className="h-5 w-5" />} accent="green" />
        <NavCard href={adminRoutes.admins()} label="Admins" description="Roles, permissions, and 2FA." icon={<Users className="h-5 w-5" />} accent="orange" />
        <NavCard href={adminRoutes.settings()} label="Settings" description="Org defaults, integrations, audit log." icon={<Settings className="h-5 w-5" />} accent="purple" />
      </div>}
    </div>
  );
}

function NavCard({ href, label, description, icon, accent }: { href: string; label: string; description: string; icon: React.ReactNode; accent: "blue" | "green" | "orange" | "purple" }) {
  const accentClasses: Record<string, string> = {
    blue: "bg-apple-blue/10 text-apple-blue",
    green: "bg-apple-green/10 text-apple-green",
    orange: "bg-apple-orange/10 text-apple-orange",
    purple: "bg-apple-purple/10 text-apple-purple",
  };
  return (
    <Link href={href} className="group rounded-apple bg-white p-5 shadow-apple transition-all hover:-translate-y-0.5 hover:shadow-apple-md">
      <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-apple-sm ${accentClasses[accent]}`}>{icon}</div>
      <h2 className="text-apple-base font-semibold text-apple-text">{label}</h2>
      <p className="mt-1 text-apple-sm text-apple-text-secondary">{description}</p>
      <span className="mt-3 inline-block text-apple-sm font-medium text-apple-blue group-hover:underline">Open →</span>
    </Link>
  );
}
