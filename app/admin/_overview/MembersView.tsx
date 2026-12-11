import Link from "next/link";
import { AlertTriangle, CreditCard, DoorClosed, Trophy, UserMinus } from "lucide-react";
import { Card, CardHeader } from "@/components/ui";
import { AreaChart, BarChart, DonutChart, LineChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { BarList, FigureTable, Kpi, LOCATION_COLORS, Note, Stat, SubHead, Tile, change, num, pct, usd } from "@/components/admin/overview/parts";
import { adminRoutes } from "@/lib/admin/routes";
import { addMonths, monthLabel, ymOf } from "@/lib/forecast";
import { RISK_RANK } from "@/lib/member-alerts";
import { getMemberAlerts, type MemberAlerts, type TopRow } from "@/services/member-alerts.service";
import { USAGE_TIERS, countByTier, getMemberUsage, type MemberUsageRow } from "@/services/member-usage.service";
import {
  buildMembershipHistory, getDayPassStats, getMemberships, getStatusCounts,
  type DayPassStats, type MembershipRow, type StatusCounts,
} from "@/services/org-analytics.service";
import { lastMonths, locationSeries, monthsBetween, safe, stackByLocation, type ViewProps } from "./shared";

const GAP_COLORS = [CHART_COLORS.green, CHART_COLORS.green, CHART_COLORS.yellow, CHART_COLORS.orange, CHART_COLORS.red, CHART_COLORS.red, CHART_COLORS.gray];
const AGE_COLORS = [CHART_COLORS.yellow, CHART_COLORS.orange, CHART_COLORS.orange, CHART_COLORS.red, CHART_COLORS.red];
const CARD_COLORS: Record<string, string> = { OK: CHART_COLORS.green, COVERED: CHART_COLORS.teal, FAILING: CHART_COLORS.orange, NOT_LINKED: CHART_COLORS.purple, EXPIRED: CHART_COLORS.red, NONE: CHART_COLORS.gray };
const TIER_COLORS = { HEAVY: CHART_COLORS.green, REGULAR: CHART_COLORS.blue, LIGHT: CHART_COLORS.yellow, NONE: CHART_COLORS.red } as const;
const USAGE_DAYS = 30;

/** Add up rows that share a key, keeping the order they first appear in. */
function mergeBy<T>(lists: T[][], key: (r: T) => string, add: (into: T, r: T) => void): T[] {
  const out = new Map<string, T>();
  for (const list of lists) {
    for (const r of list) {
      const k = key(r);
      const existing = out.get(k);
      if (existing) add(existing, r);
      else out.set(k, { ...r });
    }
  }
  return [...out.values()];
}

const plural = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;

function Ranked({ rows, format, color, empty }: { rows: TopRow[]; format: (n: number) => string; color: string; empty: string }) {
  if (rows.length === 0) return <p className="text-apple-sm text-apple-text-secondary">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ol className="space-y-2.5">
      {rows.map((r, i) => (
        <li key={r.id} className="flex items-center gap-3">
          <span className="w-5 shrink-0 text-right text-apple-xs tabular-nums text-apple-text-tertiary">{i + 1}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-3">
              <Link href={adminRoutes.loc.members.detail(r.locationSlug, r.id)} className="truncate text-apple-sm font-medium text-apple-text hover:text-apple-blue">{r.name}</Link>
              <span className="shrink-0 text-apple-sm tabular-nums text-apple-text">{format(r.value)}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-apple-fill-secondary">
              <div className="h-full rounded-full" style={{ width: `${Math.max(2, (r.value / max) * 100)}%`, backgroundColor: color }} />
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export async function MembersView({ locations, now }: ViewProps) {
  const ids = locations.map((l) => l.id);
  const [memberships, status, dayPasses, usage, alertList] = await Promise.all([
    safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe("status", () => getStatusCounts(ids), new Map<string, StatusCounts>()),
    safe("day passes", () => getDayPassStats(ids), { months: [], guests: 0, converted: 0 } as DayPassStats),
    safe("usage", () => getMemberUsage({ locationIds: ids, windowDays: USAGE_DAYS, now }), [] as MemberUsageRow[]),
    Promise.all(locations.map((l) => safe<MemberAlerts | null>(`alerts ${l.slug}`, () => getMemberAlerts({ id: l.id, slug: l.slug, timezone: l.timezone }, now), null))),
  ]);
  const alerts = alertList.filter((a): a is MemberAlerts => a != null);
  const alertsMissing = alertList.length - alerts.length;

  const history = buildMembershipHistory(memberships, now);
  const currentYm = ymOf(now);
  const lastYm = addMonths(currentYm, -1);
  const series = locationSeries(locations);
  const alertByLocation = new Map(locations.map((l, i) => [l.id, alertList[i]]));

  /* ── Needs attention (the per-location Alerts pages, added together) ── */
  const pay = {
    owedCents: alerts.reduce((s, a) => s + a.failedPayments.owedCents, 0),
    members: alerts.reduce((s, a) => s + a.failedPayments.members, 0),
    invoices: alerts.reduce((s, a) => s + a.failedPayments.invoices, 0),
    byAge: mergeBy(alerts.map((a) => a.failedPayments.byAge), (r) => r.bucket, (into, r) => { into.dollars += r.dollars; into.invoices += r.invoices; }),
    rows: alerts.flatMap((a) => a.failedPayments.rows).sort((a, b) => b.owedCents - a.owedCents),
  };
  const cardBreakdown = mergeBy(alerts.map((a) => a.cards.breakdown), (r) => r.key, (into, r) => { into.count += r.count; });
  const noCard = alerts.reduce((s, a) => s + a.cards.rows.length, 0);
  const expiring = alerts.reduce((s, a) => s + a.cards.expiringSoon.length, 0);
  const currentMembers = alerts.reduce((s, a) => s + a.totals.currentMembers, 0);
  const activeMembers = alerts.reduce((s, a) => s + a.totals.activeMembers, 0);
  const visited30 = alerts.reduce((s, a) => s + a.totals.visited30, 0);
  const risk = {
    distribution: mergeBy(alerts.map((a) => a.atRisk.distribution), (r) => r.bucket, (into, r) => { into.members += r.members; }),
    high: alerts.reduce((s, a) => s + a.atRisk.counts.HIGH, 0),
    medium: alerts.reduce((s, a) => s + a.atRisk.counts.MEDIUM, 0),
    watch: alerts.reduce((s, a) => s + a.atRisk.counts.WATCH, 0),
    duesCents: alerts.reduce((s, a) => s + a.atRisk.monthlyDuesCents, 0),
    rows: alerts.flatMap((a) => a.atRisk.rows).sort((a, b) => RISK_RANK[a.level] - RISK_RANK[b.level] || (b.daysSinceVisit ?? 9999) - (a.daysSinceVisit ?? 9999)),
  };
  const opens = {
    days: alerts[0]?.failedOpens.days ?? 30,
    attempts: alerts.reduce((s, a) => s + a.failedOpens.attempts, 0),
    members: alerts.reduce((s, a) => s + a.failedOpens.members, 0),
    notLetIn: alerts.reduce((s, a) => s + a.failedOpens.notLetIn, 0),
    byReason: mergeBy(alerts.map((a) => a.failedOpens.byReason), (r) => r.label, (into, r) => { into.count += r.count; }).sort((a, b) => b.count - a.count),
    byDay: mergeBy(alerts.map((a) => a.failedOpens.byDay), (r) => r.day, (into, r) => { into.gotIn += r.gotIn; into.notLetIn += r.notLetIn; }).sort((a, b) => a.day.localeCompare(b.day)),
  };
  const topVisits = alerts.flatMap((a) => a.top.attendance.d90).sort((a, b) => b.value - a.value).slice(0, 10);
  const topSpend = alerts.flatMap((a) => a.top.spend.m12).sort((a, b) => b.value - a.value).slice(0, 10);
  const visitedPct = activeMembers > 0 ? Math.round((visited30 / activeMembers) * 100) : 0;

  /* ── Growth ── */
  const firstYm = history.months[0]?.ym ?? currentYm;
  const allMonths = monthsBetween(firstYm, currentYm);
  const membersByLocation = allMonths.map((ym) => {
    const row: Record<string, string | number> = { label: monthLabel(ym) };
    for (const l of locations) row[l.slug] = history.byLocation.get(l.id)?.find((m) => m.ym === ym)?.active ?? 0;
    return row;
  });
  const months24 = lastMonths(24, now);
  const flow = months24.map((ym) => {
    const m = history.months.find((x) => x.ym === ym);
    return { label: monthLabel(ym), gained: m?.gained ?? 0, lost: -(m?.lost ?? 0), net: (m?.gained ?? 0) - (m?.lost ?? 0) };
  });
  const churnChart = months24.filter((ym) => ym < currentYm).map((ym) => ({ label: monthLabel(ym), churn: Math.round((history.months.find((x) => x.ym === ym)?.churnPct ?? 0) * 10) / 10 }));
  const signups = months24.map((ym) => {
    const row: Record<string, string | number> = { label: monthLabel(ym) };
    for (const l of locations) row[l.slug] = history.byLocation.get(l.id)?.find((m) => m.ym === ym)?.firstTime ?? 0;
    return row;
  });

  const thisMonth = history.months.at(-1);
  const lastMonth = history.months.find((m) => m.ym === lastYm);
  const yearAgo = history.months.find((m) => m.ym === addMonths(currentYm, -12));
  const finished = history.months.filter((m) => m.ym < currentYm);
  const recent6 = finished.slice(-6);
  const churn6 = recent6.length ? recent6.reduce((s, m) => s + (m.churnPct ?? 0), 0) / recent6.length : 0;
  const recent12 = finished.slice(-12);
  const gained12 = recent12.reduce((s, m) => s + m.gained, 0);
  const lost12 = recent12.reduce((s, m) => s + m.lost, 0);
  const retentionAt = (k: number) => history.retention.find((r) => r.month === k);

  /* ── Who they are ── */
  const totals = locations.reduce((t, l) => {
    const s = status.get(l.id);
    return { active: t.active + (s?.active ?? 0), frozen: t.frozen + (s?.frozen ?? 0), cancelled: t.cancelled + (s?.cancelled ?? 0), guests: t.guests + (s?.guests ?? 0), comp: t.comp + (s?.comp ?? 0) };
  }, { active: 0, frozen: 0, cancelled: 0, guests: 0, comp: 0 });
  const statusSlices = [
    { name: "Active", value: totals.active, color: CHART_COLORS.green },
    { name: "Frozen", value: totals.frozen, color: CHART_COLORS.blue },
    { name: "Complimentary", value: totals.comp, color: CHART_COLORS.teal },
    { name: "Cancelled", value: totals.cancelled, color: CHART_COLORS.gray },
    { name: "Guests", value: totals.guests, color: CHART_COLORS.orange },
  ].filter((s) => s.value > 0);
  const tiers = countByTier(usage, USAGE_DAYS);
  const usageByLocation = locations.map((l) => ({ l, tiers: countByTier(usage.filter((u) => u.locationId === l.id), USAGE_DAYS) }));
  const visitsPerMember = usage.length ? usage.reduce((s, u) => s + u.visits, 0) / usage.length : 0;
  const passChart = stackByLocation(dayPasses.months, locations, months24, (r) => r.passes);
  const passes12 = dayPasses.months.filter((m) => m.ym >= addMonths(currentYm, -12) && m.ym < currentYm).reduce((s, m) => s + m.passes, 0);

  return (
    <div className="space-y-6">
      {/* ── Needs attention ── */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-5">
        <Tile href="#payments" tone="red" icon={<AlertTriangle className="h-4 w-4" />} label="Failed payments" value={usd(pay.owedCents)} hint={`${plural(pay.members, "member")} · ${plural(pay.invoices, "unpaid invoice")}`} />
        <Tile href="#cards" tone="orange" icon={<CreditCard className="h-4 w-4" />} label="No valid card" value={num(noCard)} hint={`of ${num(currentMembers)} current members${expiring ? ` · ${num(expiring)} expiring soon` : ""}`} />
        <Tile href="#risk" tone="orange" icon={<UserMinus className="h-4 w-4" />} label="At risk" value={num(risk.high + risk.medium)} hint={`no visit in over 30 days · ${num(risk.watch)} more to watch`} />
        <Tile href="#doors" tone="blue" icon={<DoorClosed className="h-4 w-4" />} label="Failed door opens" value={num(opens.attempts)} hint={`${plural(opens.members, "member")} in ${opens.days} days · ${num(opens.notLetIn)} didn't get in`} />
        <Tile href="#top" tone="green" icon={<Trophy className="h-4 w-4" />} label="Visited in 30 days" value={`${visitedPct}%`} hint={`${num(visited30)} of ${num(activeMembers)} active members`} />
      </div>
      {alertsMissing > 0 && <p className="text-apple-sm text-apple-orange">The alert figures for {alertsMissing} location{alertsMissing === 1 ? "" : "s"} could not be loaded, so the totals above and below are incomplete.</p>}
      <p className="-mt-2 text-apple-xs text-apple-text-secondary">
        The full lists, with every member by name, are on each location&apos;s Alerts page:{" "}
        {locations.map((l, i) => (
          <span key={l.id}>{i > 0 && " · "}<Link href={adminRoutes.loc.members.alerts(l.slug)} className="font-medium text-apple-blue hover:underline">{l.shortName}</Link></span>
        ))}
      </p>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card id="payments" className="scroll-mt-6">
          <CardHeader title="Failed payments" subtitle={`${usd(pay.owedCents)} owed on invoices that are past due`} />
          <div className="mt-4 grid gap-x-8 gap-y-6 sm:grid-cols-2">
            <div className="min-w-0">
              <SubHead>How long overdue</SubHead>
              <BarList rows={pay.byAge.map((b, i) => ({ label: b.bucket, value: b.dollars, color: AGE_COLORS[i] ?? CHART_COLORS.red, note: b.invoices ? plural(b.invoices, "invoice") : undefined }))} format={(n) => `$${num(n)}`} />
            </div>
            <div className="min-w-0">
              <SubHead>Owing the most</SubHead>
              {pay.rows.length === 0 ? <p className="text-apple-sm text-apple-text-secondary">Nobody owes anything.</p> : (
                <ul className="space-y-1.5 text-apple-sm">
                  {pay.rows.slice(0, 6).map((r) => (
                    <li key={r.id} className="flex items-baseline justify-between gap-3">
                      <Link href={adminRoutes.loc.members.detail(r.locationSlug, r.id)} className="truncate text-apple-text hover:text-apple-blue">{r.name}</Link>
                      <span className="shrink-0 tabular-nums text-apple-text-secondary">{usd(r.owedCents)} · {r.daysOverdue}d</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-3 gap-3">
            {locations.map((l) => {
              const a = alertByLocation.get(l.id);
              return <Stat key={l.id} label={l.shortName} value={a ? usd(a.failedPayments.owedCents) : "—"} hint={a ? plural(a.failedPayments.members, "member") : "could not be loaded"} tone={a && a.failedPayments.owedCents > 0 ? "red" : undefined} />;
            })}
          </dl>
        </Card>

        <Card id="cards" className="scroll-mt-6">
          <CardHeader title="Cards on file" subtitle="Current members, by the state of the card their renewal would charge" />
          <div className="mt-2">
            {cardBreakdown.length ? <DonutChart data={cardBreakdown.map((b) => ({ name: b.label, value: b.count, color: CARD_COLORS[b.key] }))} centerValue={num(currentMembers)} centerLabel="Members" height={250} /> : <p className="py-8 text-center text-apple-sm text-apple-text-tertiary">No card information.</p>}
          </div>
          <Note>{num(noCard)} current member{noCard === 1 ? " has" : "s have"} no card that can be charged{expiring ? `, and ${num(expiring)} valid card${expiring === 1 ? " expires" : "s expire"} this month or next` : ""}.</Note>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card id="risk" className="scroll-mt-6">
          <CardHeader title="At risk of leaving" subtitle="Paying members, by how long since their last visit" />
          <div className="mt-4">
            <BarList rows={risk.distribution.map((b, i) => ({ label: b.bucket, value: b.members, color: GAP_COLORS[i] ?? CHART_COLORS.gray }))} />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="High · over 60 days" value={num(risk.high)} tone="red" />
            <Stat label="Medium · 31–60 days" value={num(risk.medium)} tone="orange" />
            <Stat label="Watch · 15–30 days" value={num(risk.watch)} />
            <Stat label="Dues at risk" value={usd(risk.duesCents)} hint="a month, high and medium" />
          </dl>
        </Card>

        <Card id="doors" className="scroll-mt-6">
          <CardHeader title="Failed door opens" subtitle={`Unlock attempts that were refused, last ${opens.days} days`} />
          <div className="mt-4">
            <BarChart
              data={opens.byDay.map((d) => ({ day: new Date(`${d.day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }), notLetIn: d.notLetIn, gotIn: d.gotIn }))}
              xKey="day"
              series={[{ key: "notLetIn", label: "No entry afterwards", color: CHART_COLORS.red }, { key: "gotIn", label: "Got in within 30 minutes", color: CHART_COLORS.gray }]}
              stacked showLegend height={200}
            />
          </div>
          <div className="mt-4">
            <SubHead>Why</SubHead>
            <BarList rows={opens.byReason.slice(0, 5).map((r) => ({ label: r.label, value: r.count, color: CHART_COLORS.blue }))} empty="No refused attempts." />
          </div>
        </Card>
      </div>

      <Card id="top" className="scroll-mt-6">
        <CardHeader title="Best members" subtitle="Across all locations" />
        <div className="mt-4 grid gap-x-10 gap-y-6 lg:grid-cols-2">
          <div className="min-w-0">
            <SubHead>Most visits, last 90 days</SubHead>
            <Ranked rows={topVisits} color={CHART_COLORS.blue} format={(n) => plural(n, "visit")} empty="No visits in this period." />
          </div>
          <div className="min-w-0">
            <SubHead>Most paid, last 12 months</SubHead>
            <Ranked rows={topSpend} color={CHART_COLORS.green} format={(cents) => usd(cents)} empty="No payments in this period." />
          </div>
        </div>
      </Card>

      {/* ── Growth ── */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi label="Memberships running" value={num(thisMonth?.active ?? 0)} delta={change(thisMonth?.active ?? 0, yearAgo?.active ?? 0)} deltaLabel={`against ${num(yearAgo?.active ?? 0)} a year ago`} />
        <Kpi label="Joined this month" value={num(thisMonth?.gained ?? 0)} hint={`${num(lastMonth?.gained ?? 0)} in ${monthLabel(lastYm)} · ${num(gained12)} in 12 months`} />
        <Kpi label="Left this month" value={num(thisMonth?.lost ?? 0)} hint={`${num(lastMonth?.lost ?? 0)} in ${monthLabel(lastYm)} · ${num(lost12)} in 12 months`} />
        <Kpi label="Members leaving a month" value={pct(churn6, 1)} hint={churn6 > 0 ? `average of the last 6 months · about ${(100 / churn6).toFixed(1)} months a member` : "average of the last 6 months"} />
      </div>

      <Card>
        <CardHeader title="Members by month" subtitle="Memberships running at each month end, since the first one on record" />
        <div className="mt-4">
          <AreaChart data={membersByLocation} xKey="label" series={series} stacked showLegend={locations.length > 1} height={280} />
        </div>
        <Note>Frozen memberships are counted; complimentary ones are not. The current month is to date.</Note>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Joined and left" subtitle="Members gained above the line, lost below, last 24 months" />
          <div className="mt-4">
            <BarChart data={flow} xKey="label" series={[{ key: "gained", label: "Joined", color: CHART_COLORS.green }, { key: "lost", label: "Left", color: CHART_COLORS.red }]} stacked showLegend height={260} />
          </div>
          <Note>Over the last 12 full months {num(gained12)} joined and {num(lost12)} left: {gained12 - lost12 >= 0 ? "a gain" : "a loss"} of {num(Math.abs(gained12 - lost12))}.</Note>
        </Card>
        <Card>
          <CardHeader title="Members leaving" subtitle="Share of the month's starting members who were gone by its end" />
          <div className="mt-4">
            <LineChart data={churnChart} xKey="label" series={[{ key: "churn", label: "Left", color: CHART_COLORS.red }]} yFormat="percent" height={260} />
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="New members" subtitle="People starting their first membership, last 24 months" />
          <div className="mt-4">
            <BarChart data={signups} xKey="label" series={series} stacked showLegend={locations.length > 1} height={240} />
          </div>
        </Card>
        <Card>
          <CardHeader title="How long members stay" subtitle="Share still a member this many months after joining" />
          <div className="mt-4">
            <AreaChart data={history.retention.map((r) => ({ label: `${r.month}`, kept: r.pct }))} xKey="label" series={[{ key: "kept", label: "Still a member", color: CHART_COLORS.indigo }]} yFormat="percent" height={200} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="After 3 months" value={retentionAt(3) ? pct(retentionAt(3)!.pct) : "—"} />
            <Stat label="After 6 months" value={retentionAt(6) ? pct(retentionAt(6)!.pct) : "—"} />
            <Stat label="After 12 months" value={retentionAt(12) ? pct(retentionAt(12)!.pct) : "—"} />
            <Stat label="Typical stay" value={history.medianLifetimeMonths != null ? `${history.medianLifetimeMonths} mo` : "—"} hint="of members who have left" />
          </dl>
        </Card>
      </div>

      {/* ── Who they are ── */}
      <div className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Everyone on file" subtitle="By where they stand today" />
          <div className="mt-2">
            <DonutChart data={statusSlices} centerValue={num(statusSlices.reduce((s, x) => s + x.value, 0))} centerLabel="People" height={260} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Memberships" subtitle="Paying members by plan" />
          <div className="mt-4">
            <BarList rows={history.mrrByPlan.map((p) => ({ label: p.plan, value: p.members, note: `${usd(p.cents)} a month`, color: CHART_COLORS.blue }))} empty="No memberships running." />
          </div>
          <div className="mt-6">
            <SubHead>How long today&apos;s members have been members</SubHead>
            <BarList rows={history.tenure.map((t) => ({ label: t.bucket, value: t.members, color: CHART_COLORS.indigo }))} />
          </div>
        </Card>
        <Card>
          <CardHeader title="How often members come in" subtitle={`Active members by visits in the last ${USAGE_DAYS} days`} />
          <div className="mt-4">
            <BarList rows={USAGE_TIERS.map((t) => ({ label: t.label, value: tiers[t.key], note: t.hint, color: TIER_COLORS[t.key] }))} />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-3">
            <Stat label="Visits per member" value={visitsPerMember.toFixed(1)} hint={`in ${USAGE_DAYS} days`} />
            <Stat label="Not visiting" value={usage.length ? pct((tiers.NONE / usage.length) * 100) : "—"} tone={tiers.NONE > 0 ? "orange" : undefined} hint={`${num(tiers.NONE)} of ${num(usage.length)} members`} />
          </dl>
          <Note>
            <Link href={adminRoutes.messaging()} className="font-medium text-apple-blue hover:underline">Message any of these groups →</Link>
          </Note>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Day passes" subtitle="Passes sold, last 24 months" />
          <div className="mt-4">
            <BarChart data={passChart} xKey="label" series={series} stacked showLegend={locations.length > 1} height={220} />
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3">
            <Stat label="Sold, 12 months" value={num(passes12)} />
            <Stat label="Started as a guest" value={num(dayPasses.guests)} hint="first purchase was a day pass" />
            <Stat label="Became members" value={dayPasses.guests ? pct((dayPasses.converted / dayPasses.guests) * 100) : "—"} tone="green" hint={`${num(dayPasses.converted)} of ${num(dayPasses.guests)}`} />
          </dl>
        </Card>
        <Card>
          <CardHeader title="By location" />
          <div className="mt-3">
            <FigureTable
              head={["Location", "Active", "Frozen", "Cancelled", "Guests", "Heavy", "Regular", "Light", "Not visiting"]}
              rows={usageByLocation.map(({ l, tiers: t }, i) => {
                const s = status.get(l.id);
                return [
                  <span key="l" className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: LOCATION_COLORS[i % LOCATION_COLORS.length] }} />{l.shortName}</span>,
                  num(s?.active ?? 0), num(s?.frozen ?? 0), num(s?.cancelled ?? 0), num(s?.guests ?? 0), num(t.HEAVY), num(t.REGULAR), num(t.LIGHT), num(t.NONE),
                ];
              })}
              foot={locations.length > 1 ? ["All locations", num(totals.active), num(totals.frozen), num(totals.cancelled), num(totals.guests), num(tiers.HEAVY), num(tiers.REGULAR), num(tiers.LIGHT), num(tiers.NONE)] : undefined}
            />
          </div>
          <Note>Heavy is 9 or more visits a month, regular 4 to 8, light 1 to 3.</Note>
        </Card>
      </div>
    </div>
  );
}
