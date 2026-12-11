import Link from "next/link";
import { Building2, MessageSquare, Settings, Users } from "lucide-react";
import { Badge, Card, CardHeader } from "@/components/ui";
import { AreaChart, BarChart, LineChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { Kpi, Note, change, num, usd } from "@/components/admin/overview/parts";
import { LocationRowActions } from "@/components/admin/staff/LocationRowActions";
import { rangeBounds, rangeDates, type RangeKey } from "@/components/admin/staff/DateRangeSelect";
import { adminRoutes } from "@/lib/admin/routes";
import { addMonths, blendCurrentMonth, fillMonths, forecastMonthly, monthLabel, trimLeadingZeros, ymOf } from "@/lib/forecast";
import { getScheduledThisMonth } from "@/services/dashboard.service";
import {
  buildMembershipHistory, firstTimeMembersBetween, getMemberships, getOutstanding, getRevenueByMonth, getStatusCounts, getTodayStats, getVisitPatterns, monthProgress, sumByMonth,
  type MembershipRow, type RevenueMonthRow, type StatusCounts, type TodayStats, type VisitPatterns,
} from "@/services/org-analytics.service";
import { getRevenue, NO_REVENUE, type RevenueTotals } from "@/services/revenue.service";
import { lastMonths, locationSeries, safe, stackByLocation, type ViewProps } from "./shared";

const EMPTY_TODAY: TodayStats = { visitsToday: new Map(), leads30d: new Map(), unassignedLeads30d: 0, atRisk: new Map() };
const EMPTY_PATTERNS: VisitPatterns = { byHour: [], byDay: [], days: 30 };

export async function SummaryView({ locations, now, range, viewHref }: ViewProps & { range: RangeKey; viewHref: (view: string) => string }) {
  const ids = locations.map((l) => l.id);
  const bounds = rangeBounds(range, now);
  const showPending = range === "ytd" || range === "mtd";

  const [revenue, pending, status, today, revRows, memberships, patterns, outstanding] = await Promise.all([
    safe("revenue", () => getRevenue({ locationIds: ids, start: bounds.start, end: bounds.end }), { total: { ...NO_REVENUE }, byLocation: new Map<string, RevenueTotals>() }),
    showPending ? safe("scheduled", () => getScheduledThisMonth(ids, now), { cents: 0, count: 0 }) : Promise.resolve({ cents: 0, count: 0 }),
    safe("status", () => getStatusCounts(ids), new Map<string, StatusCounts>()),
    safe("today", () => getTodayStats(ids, now), EMPTY_TODAY),
    safe("revenue by month", () => getRevenueByMonth(ids), [] as RevenueMonthRow[]),
    safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe("visits", () => getVisitPatterns(ids, 30, now), EMPTY_PATTERNS),
    safe("outstanding", () => getOutstanding(ids), new Map<string, { cents: number; invoices: number; members: number }>()),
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
        owedMembers: t.owedMembers + (outstanding.get(l.id)?.members ?? 0),
        newMembers: t.newMembers + (newByLoc.get(l.id) ?? 0),
      };
    },
    { active: 0, frozen: 0, guests: 0, visitsToday: 0, leads: today.unassignedLeads30d, atRisk: 0, owed: 0, owedMembers: 0, newMembers: 0 },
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

  // A first look at what is coming: the next three months of revenue.
  const netDone = sumByMonth(revRows, (r) => (r.grossCents - r.refundedCents) / 100).filter((m) => m.ym < currentYm);
  // Every month from the first to last month, so a month with no payments counts as zero instead of being skipped.
  const netByMonth = netDone.length ? trimLeadingZeros(fillMonths(netDone, netDone[0].ym, addMonths(currentYm, -1))) : [];
  const outlook = forecastMonthly(netByMonth, 3, { integer: true });
  // The month in progress leans on the pace so far (the same figure the Forecast view shows).
  if (outlook.points[0]?.ym === currentYm && netByMonth.length) {
    const toDate = sumByMonth(revRows, (r) => (r.grossCents - r.refundedCents) / 100).find((m) => m.ym === currentYm)?.value ?? 0;
    outlook.points[0] = blendCurrentMonth(outlook.points[0], { toDate, progress: monthProgress(now), mode: "sum", previous: netByMonth[netByMonth.length - 1].value, integer: true });
  }

  const revMap = revenue.byLocation;
  const hqId = locations[0]?.id ?? null;
  const rangeLabel = range === "mtd" ? "this month" : bounds.label.toLowerCase();

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi label="Active members" value={num(totals.active)} hint={`${num(totals.frozen)} frozen · ${num(totals.guests)} guests on file`} href={viewHref("members")} />
        <Kpi label="Monthly recurring revenue" value={usd(history.mrrCents)} hint={`${usd(history.mrrCents * 12)} a year at today's memberships`} href={viewHref("financial")} />
        <Kpi
          label={`Revenue · ${range === "mtd" ? "this month" : bounds.label}`}
          value={usd(revenue.total.netCents)}
          hint={showPending && pending.cents > 0 ? `${usd(pending.cents)} more scheduled this month (${usd(revenue.total.netCents + pending.cents)} in all)` : rangeDates(bounds)}
          href={viewHref("financial")}
        />
        <Kpi label={`New members · ${rangeLabel}`} value={num(totals.newMembers)} hint="First membership started in the period" href={viewHref("members")} />
        <Kpi label="Visits today" value={num(totals.visitsToday)} hint={`${num(visits7)} in 7 days · ${num(visits30)} in 30 days`} href={viewHref("usage")} />
        <Kpi label="Members, change this month" value={`${membersNow - lastMonthEnd >= 0 ? "+" : "−"}${num(Math.abs(membersNow - lastMonthEnd))}`} delta={change(membersNow, lastMonthEnd)} deltaLabel="against the end of last month" hint={`${num(membersNow)} memberships running`} href={viewHref("members")} />
        <Kpi label="Past due" value={usd(totals.owed)} hint={`${num(totals.owedMembers)} member${totals.owedMembers === 1 ? "" : "s"} with an unpaid invoice`} href={viewHref("members")} />
        <Kpi label="New leads · 30 days" value={num(totals.leads)} hint={`${num(totals.atRisk)} members at risk of leaving`} />
      </div>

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
          <Note>Frozen memberships are counted. The current month is to date.</Note>
        </Card>
      </div>

      <Card>
        <CardHeader title="Visits" subtitle="Check-ins per day, last 30 days" action={<Link href={viewHref("usage")} className="text-apple-sm font-medium text-apple-blue hover:underline">Visits and bays →</Link>} />
        <div className="mt-4">
          {dailyVisits.length ? <AreaChart data={dailyVisits} xKey="label" series={series} stacked showLegend={locations.length > 1} height={220} /> : <p className="py-8 text-center text-apple-sm text-apple-text-tertiary">No visits recorded in the last 30 days.</p>}
        </div>
      </Card>

      <Card padded={false}>
        <CardHeader title="By location" subtitle={`Revenue and new members for ${rangeLabel} · everything else as of now`} className="p-5 pb-3" />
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
                  <th className="px-3 py-2 text-right">Monthly recurring</th>
                  <th className="px-3 py-2 text-right">Revenue</th>
                  <th className="px-3 py-2 text-right">New</th>
                  <th className="px-3 py-2 text-right">Leads 30d</th>
                  <th className="px-3 py-2 text-right">Visits today</th>
                  <th className="px-3 py-2 text-right">At risk</th>
                  <th className="px-3 py-2 text-right">Past due</th>
                  <th className="px-3 py-2" />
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
                      <td className="px-3 py-2.5 text-right tabular-nums">{usd(history.mrrByLocation.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{usd(revMap.get(l.id)?.netCents ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(newByLoc.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(today.leads30d.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(today.visitsToday.get(l.id) ?? 0)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums"><span className={risk > 0 ? "font-semibold text-apple-orange" : ""}>{num(risk)}</span></td>
                      <td className="px-3 py-2.5 text-right tabular-nums"><span className={owed > 0 ? "font-semibold text-apple-red" : ""}>{usd(owed)}</span></td>
                      <td className="px-3 py-2.5 text-right"><LocationRowActions slug={l.slug} name={l.name} /></td>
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
                    <td className="px-3 py-2.5 text-right tabular-nums">{usd(history.mrrCents)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{usd(revenue.total.netCents)}</td>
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

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <NavCard href={adminRoutes.messaging()} label="Messaging" description="Build a list and message members, past members and guests." icon={<MessageSquare className="h-5 w-5" />} accent="blue" />
        <NavCard href={adminRoutes.locations()} label="Locations" description="Manage hours, bays, Kisi, and Bay App." icon={<Building2 className="h-5 w-5" />} accent="green" />
        <NavCard href={adminRoutes.admins()} label="Admins" description="Roles, permissions, and 2FA." icon={<Users className="h-5 w-5" />} accent="orange" />
        <NavCard href={adminRoutes.settings()} label="Settings" description="Org defaults, integrations, audit log." icon={<Settings className="h-5 w-5" />} accent="purple" />
      </div>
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
