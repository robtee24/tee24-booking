import Link from "next/link";
import { Card, CardHeader } from "@/components/ui";
import { AreaChart, BarChart, LineChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { BarList, FigureTable, Kpi, LOCATION_COLORS, Note, Stat, change, num, pct, usd } from "@/components/admin/overview/parts";
import { adminRoutes } from "@/lib/admin/routes";
import { addMonths, monthLabel } from "@/lib/forecast";
import { COHORT_MARKS, RETURN_GAP_DAYS, buildMemberAnalytics, type MemberAnalytics, type MemberMonth } from "@/lib/member-analytics";
import { memberLifetimeValue, type LifetimeValue } from "@/lib/overview-summary";
import { getMemberPayments, getMemberships, getRevenueByMonth, sumByMonth, type MembershipRow, type OrgLocation, type RevenueMonthRow } from "@/services/org-analytics.service";
import { locationSeries, safe } from "./shared";

/** How many months the bar charts and the month-by-month table go back. The line and area charts show everything on record. */
const BAR_MONTHS = 36;
const TABLE_MONTHS = 24;

export type MemberAnalyticsData = {
  all: MemberAnalytics;
  byLocation: Map<string, MemberAnalytics>;
  /** What an average member is worth at the rate members have been leaving: the figure on the Summary and Financial tabs. */
  lifetime: LifetimeValue;
  lifetimeByLocation: Map<string, LifetimeValue>;
};

/**
 * Everything the panel shows, for these locations together and one at a time.
 * Pass `memberships` when the page has already loaded them.
 */
export async function loadMemberAnalytics(locations: OrgLocation[], now: Date, memberships?: MembershipRow[]): Promise<MemberAnalyticsData> {
  const ids = locations.map((l) => l.id);
  const [rows, paid, revRows] = await Promise.all([
    memberships ? Promise.resolve(memberships) : safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe<Map<string, number> | null>("member payments", () => getMemberPayments(ids), null),
    safe("revenue by month", () => getRevenueByMonth(ids), [] as RevenueMonthRow[]),
  ]);
  const all = buildMemberAnalytics(rows, now, paid);
  const net = (revenue: RevenueMonthRow[]) => sumByMonth(revenue, (r) => r.grossCents - r.refundedCents);
  const byLocation = new Map<string, MemberAnalytics>();
  const lifetimeByLocation = new Map<string, LifetimeValue>();
  for (const l of locations) {
    const mine = buildMemberAnalytics(rows.filter((r) => r.locationId === l.id), now, paid);
    byLocation.set(l.id, mine);
    lifetimeByLocation.set(l.id, memberLifetimeValue({ months: mine.months, net: net(revRows.filter((r) => r.locationId === l.id)), currentYm: all.currentYm }));
  }
  return { all, byLocation, lifetime: memberLifetimeValue({ months: all.months, net: net(revRows), currentYm: all.currentYm }), lifetimeByLocation };
}

const months1 = (n: number | null) => (n == null ? "—" : `${n.toFixed(1)} mo`);
const perMonth = (n: number) => (n >= 10 ? num(n) : n.toFixed(1));
const share = (n: number | null, digits = 1) => (n == null ? "—" : pct(n, digits));
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${num(Math.abs(n))}`;

/**
 * Growth, churn, length of stay, returning members and lifetime value, with the history behind
 * each figure. The same panel is the company Members tab (all locations, with a comparison) and a
 * location's Members → Analytics page (that location alone).
 */
export function MemberAnalyticsPanel({ locations, data }: { locations: OrgLocation[]; data: MemberAnalyticsData }) {
  const a = data.all;
  const { currentYm } = a;
  const lastYm = addMonths(currentYm, -1);
  const many = locations.length > 1;
  const series = locationSeries(locations);
  const at = (months: MemberMonth[], ym: string) => months.find((m) => m.ym === ym);

  if (a.months.length === 0) {
    return (
      <Card>
        <p className="text-apple-sm text-apple-text-secondary">No memberships on record yet, so there is no history to show.</p>
      </Card>
    );
  }

  const thisMonth = a.months[a.months.length - 1];
  const yearAgo = at(a.months, addMonths(currentYm, -12));
  const finished = a.months.filter((m) => m.ym < currentYm);
  const bars = a.months.slice(-BAR_MONTHS);
  const { m3, m6, m12, all: ever } = a.average;
  const len = a.length;
  const back = a.returning;
  const paid = a.paid;
  const life = data.lifetime;

  /* ── Charts ── */
  const membersChart = a.months.map((m) => {
    const row: Record<string, string | number> = { label: monthLabel(m.ym) };
    for (const l of locations) row[l.slug] = at(data.byLocation.get(l.id)?.months ?? [], m.ym)?.active ?? 0;
    return row;
  });
  const joinsChart = bars.map((m) => ({ label: monthLabel(m.ym), firstTime: m.firstTime, returning: m.returning }));
  const flowChart = bars.map((m) => ({ label: monthLabel(m.ym), gained: m.gained, lost: -m.lost }));
  // The share leaving, with a 12-month average alongside it to see past the seasons.
  const churnChart = finished.map((m, i) => {
    const window = finished.slice(Math.max(0, i - 11), i + 1).filter((x) => x.churnPct != null);
    return {
      label: monthLabel(m.ym),
      churn: m.churnPct == null ? null : Math.round(m.churnPct * 10) / 10,
      average: window.length >= 6 ? Math.round((window.reduce((s, x) => s + (x.churnPct ?? 0), 0) / window.length) * 10) / 10 : null,
    };
  });
  const newByLocation = bars.map((m) => {
    const row: Record<string, string | number> = { label: monthLabel(m.ym) };
    for (const l of locations) row[l.slug] = at(data.byLocation.get(l.id)?.months ?? [], m.ym)?.firstTime ?? 0;
    return row;
  });
  const netChart = bars.map((m) => ({ label: monthLabel(m.ym), net: m.gained - m.lost }));
  const retentionAt = (k: number) => a.retention.find((r) => r.month === k);

  /* ── Tables ── */
  const table = a.months.slice(-TABLE_MONTHS).reverse();
  const cohorts = [...a.cohorts].reverse();

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi
          label="Members"
          value={num(thisMonth.active)}
          delta={change(thisMonth.active, yearAgo?.active ?? 0)}
          deltaLabel={`against ${num(yearAgo?.active ?? 0)} a year ago`}
          hint={`${signed(thisMonth.gained - thisMonth.lost)} so far this month`}
        />
        <Kpi
          label="Average monthly churn"
          value={share(m12.churnPct)}
          goodWhen="down"
          hint={`of members leave in a month · last ${m12.months} months · 3 months ${share(m3.churnPct)} · 6 months ${share(m6.churnPct)} · since opening ${share(ever.churnPct)}`}
        />
        <Kpi
          label="New members a month"
          value={perMonth(m12.firstTime)}
          hint={`average of the last ${m12.months} months · plus ${perMonth(m12.returning)} returning · ${num(thisMonth.firstTime)} new so far this month`}
        />
        <Kpi
          label="Members leaving a month"
          value={perMonth(m12.lost)}
          hint={`average of the last ${m12.months} months · ${m12.net >= 0 ? "a net gain" : "a net loss"} of ${perMonth(Math.abs(m12.net))} a month once joins are counted · ${num(thisMonth.lost)} left so far this month`}
        />
        <Kpi
          label="Average membership length"
          value={months1(len.meanMonths)}
          hint={`${num(len.ended)} memberships that have ended · half lasted under ${months1(len.medianMonths)} · today's members are ${months1(len.runningMeanMonths)} in`}
        />
        <Kpi
          label="Lifetime value per member"
          value={life.valueCents != null ? usd(life.valueCents) : "—"}
          hint={
            life.lifetimeMonths != null
              ? `${usd(life.perMemberCents)} a month for about ${life.lifetimeMonths.toFixed(1)} months${paid?.left.averageCents != null ? ` · members who have left paid ${usd(paid.left.averageCents)} on average` : ""}`
              : "Not enough history yet"
          }
        />
        <Kpi
          label="Returning members"
          value={share(back.pct, 0)}
          hint={`${num(back.cameBack)} of the ${num(back.leftEver)} who have left came back${back.medianAwayMonths != null ? ` · typically after ${back.medianAwayMonths} months away` : ""}`}
        />
        <Kpi
          label="Members today who had left before"
          value={share(back.returnedNowPct, 0)}
          hint={`${num(back.returnedNow)} of ${num(back.membersNow)}${a.returningJoinsPct != null ? ` · ${pct(a.returningJoinsPct, 0)} of the last ${m12.months} months' joins were returns` : ""}`}
        />
      </div>

      <Card>
        <CardHeader title="Members by month" subtitle="Members at each month end, since the first membership on record" />
        <div className="mt-4">
          <AreaChart data={membersChart} xKey="label" series={series} stacked showLegend={many} height={280} />
        </div>
        <Note>Frozen and complimentary memberships are not counted: a membership stops counting on the day it is frozen and counts again once it resumes. The current month is to date.</Note>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Churn rate by month" subtitle="Share of the month's starting members who left during it" />
          <div className="mt-4">
            <LineChart
              data={churnChart}
              xKey="label"
              series={[{ key: "churn", label: "Left in the month", color: CHART_COLORS.red }, { key: "average", label: "12-month average", color: CHART_COLORS.gray }]}
              showLegend
              yFormat="percent"
              height={260}
            />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Last 3 months" value={share(m3.churnPct)} hint="average a month" />
            <Stat label="Last 6 months" value={share(m6.churnPct)} hint="average a month" />
            <Stat label="Last 12 months" value={share(m12.churnPct)} hint="average a month" />
            <Stat label="Since opening" value={share(ever.churnPct)} hint={`${num(ever.months)} months`} />
          </dl>
        </Card>
        <Card>
          <CardHeader title="New members by month" subtitle={`First-time members and people coming back, last ${bars.length} months`} />
          <div className="mt-4">
            <BarChart
              data={joinsChart}
              xKey="label"
              series={[{ key: "firstTime", label: "New", color: CHART_COLORS.green }, { key: "returning", label: "Returning", color: CHART_COLORS.teal }]}
              stacked
              showLegend
              height={260}
            />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="New, last 3 months" value={perMonth(m3.firstTime)} hint="average a month" />
            <Stat label="New, last 6 months" value={perMonth(m6.firstTime)} hint="average a month" />
            <Stat label="New, last 12 months" value={perMonth(m12.firstTime)} hint="average a month" />
            <Stat label="Returning, last 12 months" value={perMonth(m12.returning)} hint="average a month" />
          </dl>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Joined and left" subtitle={`Members gained above the line, lost below, last ${bars.length} months`} />
          <div className="mt-4">
            <BarChart data={flowChart} xKey="label" series={[{ key: "gained", label: "Joined", color: CHART_COLORS.green }, { key: "lost", label: "Left", color: CHART_COLORS.red }]} stacked showLegend height={240} />
          </div>
          <Note>
            Over the last {m12.months} full months {num(m12.joined * m12.months)} joined and {num(m12.lost * m12.months)} left: {m12.net >= 0 ? "a gain" : "a loss"} of {num(Math.abs(m12.net * m12.months))}.
          </Note>
        </Card>
        <Card>
          <CardHeader title="Net change by month" subtitle="Members joined less members left" />
          <div className="mt-4">
            <BarChart data={netChart} xKey="label" series={[{ key: "net", label: "Net change", color: CHART_COLORS.blue }]} height={240} />
          </div>
        </Card>
      </div>

      {many && (
        <Card>
          <CardHeader title="New members by location" subtitle={`People starting their first membership at each location, last ${bars.length} months`} />
          <div className="mt-4">
            <BarChart data={newByLocation} xKey="label" series={series} stacked showLegend height={240} />
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Month by month" subtitle={`The last ${table.length} months, newest first. Each row adds up: start + new + returning − left = end.`} />
        <div className="mt-3">
          <FigureTable
            head={["Month", "Start", "New", "Returning", "Left", "Net", "End", "Churn"]}
            rows={table.map((m) => [
              m.ym === currentYm ? `${monthLabel(m.ym)} to date` : monthLabel(m.ym),
              num(m.start),
              num(m.firstTime),
              num(m.returning),
              num(m.lost),
              <span key="n" className={m.gained - m.lost < 0 ? "text-apple-red" : m.gained - m.lost > 0 ? "text-apple-green" : ""}>{signed(m.gained - m.lost)}</span>,
              <span key="e" className="font-medium text-apple-text">{num(m.active)}</span>,
              share(m.churnPct),
            ])}
            foot={[`Average, last ${m12.months} full months`, "", perMonth(m12.firstTime), perMonth(m12.returning), perMonth(m12.lost), `${m12.net > 0 ? "+" : m12.net < 0 ? "−" : ""}${perMonth(Math.abs(m12.net))}`, "", share(m12.churnPct)]}
          />
        </div>
        <Note>
          New is a person&apos;s first membership{many ? " at a location" : " here"}; returning is someone starting again after more than {RETURN_GAP_DAYS} days away. A change of plan, or a lapse of {RETURN_GAP_DAYS} days or less, is the same
          membership carrying on. A membership that is frozen now is counted under Left in the month it was frozen. Churn is the members who left as a share of the members the month started with.{many ? " A member who moves from one location to another counts as leaving one and joining the other, so the locations add up to these figures." : ""}
        </Note>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Year by year" subtitle="Members gained and lost in each year" />
          <div className="mt-3">
            <FigureTable
              head={["Year", "New", "Returning", "Left", "End", "Churn"]}
              rows={a.years.map((y) => [
                <span key="y" className="whitespace-nowrap">{y.complete ? y.year : `${y.year} so far`}</span>,
                num(y.firstTime),
                num(y.returning),
                num(y.lost),
                <span key="e" className="font-medium text-apple-text">{num(y.endMembers)}</span>,
                share(y.churnPct),
              ])}
            />
          </div>
          <Note>End is the members at the year&apos;s end, which the next year starts with. Churn is the monthly average over the year&apos;s finished months.</Note>
        </Card>
        {a.seasons.length > 0 ? (
          <Card>
            <CardHeader title="A typical year" subtitle="Members joining and leaving in an average January, February and so on" />
            <div className="mt-4">
              <BarChart
                data={a.seasons.map((s) => ({ label: s.label, joined: Math.round(s.joined * 10) / 10, lost: Math.round(s.lost * 10) / 10 }))}
                xKey="label"
                series={[{ key: "joined", label: "Joined", color: CHART_COLORS.green }, { key: "lost", label: "Left", color: CHART_COLORS.red }]}
                showLegend
                height={220}
              />
            </div>
            <Note>Each calendar month averaged over the years on record ({Math.min(...a.seasons.map((s) => s.years))} to {Math.max(...a.seasons.map((s) => s.years))} of each).</Note>
          </Card>
        ) : (
          <Card>
            <CardHeader title="A typical year" subtitle="Members joining and leaving through the seasons" />
            <p className="mt-4 text-apple-sm text-apple-text-secondary">This needs a full year of history.</p>
          </Card>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="How long members stay" subtitle="Share of memberships still running this many months after they started" />
          <div className="mt-4">
            {a.retention.length ? (
              <AreaChart data={a.retention.map((r) => ({ label: `${r.month}`, kept: r.pct }))} xKey="label" series={[{ key: "kept", label: "Still a member", color: CHART_COLORS.indigo }]} yFormat="percent" height={200} />
            ) : (
              <p className="py-8 text-center text-apple-sm text-apple-text-tertiary">Not enough memberships yet to show this.</p>
            )}
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="After 1 month" value={retentionAt(1) ? pct(retentionAt(1)!.pct) : "—"} />
            <Stat label="After 3 months" value={retentionAt(3) ? pct(retentionAt(3)!.pct) : "—"} />
            <Stat label="After 6 months" value={retentionAt(6) ? pct(retentionAt(6)!.pct) : "—"} />
            <Stat label="After 12 months" value={retentionAt(12) ? pct(retentionAt(12)!.pct) : "—"} />
          </dl>
          <Note>A member who leaves and comes back is counted as two memberships, so the months away are not counted as staying.</Note>
        </Card>
        <Card>
          <CardHeader title="Membership length" subtitle={`${num(len.ended)} memberships that have ended, by how long they lasted`} />
          <div className="mt-4">
            <BarList rows={len.byStay.map((b) => ({ label: b.bucket, value: b.members, note: len.ended ? pct((b.members / len.ended) * 100) : undefined, color: CHART_COLORS.indigo }))} />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Average" value={months1(len.meanMonths)} hint="memberships that ended" />
            <Stat label="Typical" value={months1(len.medianMonths)} hint="half lasted less" />
            <Stat label="Per person" value={months1(len.perPersonMeanMonths)} hint="every stay added up" />
            <Stat label="At current churn" value={a.impliedStayMonths != null ? months1(a.impliedStayMonths) : "—"} hint="100 ÷ the 12-month rate" />
          </dl>
          <Note>
            Today&apos;s {num(len.running)} members have been members for {months1(len.runningMeanMonths)} on average and are not in the bars above.
          </Note>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Lifetime value per member" subtitle="What a member is worth over the whole time they stay" />
          <dl className="mt-4 grid grid-cols-2 gap-3">
            <Stat label="Expected, at today's rates" value={life.valueCents != null ? usd(life.valueCents) : "—"} tone="green" hint={life.lifetimeMonths != null ? `${usd(life.perMemberCents)} a month × ${life.lifetimeMonths.toFixed(1)} months` : "not enough history"} />
            <Stat label="Revenue per member a month" value={life.members > 0 ? usd(life.perMemberCents) : "—"} hint={`${monthLabel(lastYm)} revenue over ${num(life.members)} members`} />
            <Stat label="Paid by members who have left" value={paid?.left.averageCents != null ? usd(paid.left.averageCents) : "—"} hint={paid ? `average of ${num(paid.left.people)} past members` : "could not be loaded"} />
            <Stat label="Paid so far by today's members" value={paid?.current.averageCents != null ? usd(paid.current.averageCents) : "—"} hint={paid ? `average of ${num(paid.current.people)} members` : undefined} />
          </dl>
          <Note>
            Expected is last month&apos;s revenue per member, for as long as an average member stays at the share leaving over the last 6 months: the figure on the Summary and Financial tabs.
            The paid figures are every payment a person has made, dues, day passes and guest fees, less refunds.
          </Note>
        </Card>
        <Card>
          <CardHeader title="Members who come back" subtitle={`People who left for more than ${RETURN_GAP_DAYS} days and started again`} />
          <dl className="mt-4 grid grid-cols-2 gap-3">
            <Stat label="Came back after leaving" value={share(back.pct, 0)} tone="green" hint={`${num(back.cameBack)} of ${num(back.leftEver)} who have left`} />
            <Stat label="Time away" value={months1(back.medianAwayMonths)} hint="typical, before returning" />
            <Stat label="Of today's members" value={share(back.returnedNowPct, 0)} hint={`${num(back.returnedNow)} of ${num(back.membersNow)} had left before`} />
            <Stat label="Of joins, last 12 months" value={share(a.returningJoinsPct, 0)} hint={`${perMonth(m12.returning)} returning a month`} />
          </dl>
          <Note>Someone who left only recently has not had long to come back, so the first figure runs a little low.</Note>
        </Card>
      </div>

      <div className="space-y-4">
        <Card>
          <CardHeader title="Joining months, followed" subtitle="Of the members who started in a month, the share who stayed at least this long" />
          <div className="mt-3">
            <FigureTable
              head={["Month joined", "Joined", ...COHORT_MARKS.map((k) => `${k} month${k === 1 ? "" : "s"}`), "Here today"]}
              rows={cohorts.map((c) => [
                monthLabel(c.ym),
                num(c.joined),
                ...c.kept.map((k) => (k.pct == null ? "—" : pct(k.pct))),
                <span key="h" className="font-medium text-apple-text">{pct(c.herePct)}</span>,
              ])}
            />
          </div>
          <Note>A dash means the month&apos;s members have not all had that long yet. New and returning members are both counted.</Note>
        </Card>
        <Card>
          <CardHeader title="By plan" subtitle="Members now, and those who left" />
          <div className="mt-3">
            <FigureTable
              head={["Plan", "Members now", "Left, last 365 days", "Average stay"]}
              rows={a.plans.map((p) => [p.plan, num(p.membersNow), num(p.left12), months1(p.meanStayMonths)])}
            />
          </div>
          <Note>A membership is counted under the plan it ended on. Average stay is of the memberships that have ended.</Note>
        </Card>
      </div>

      {many && (
        <Card>
          <CardHeader title="By location" subtitle={`Churn, new, returning and left are monthly averages over the last ${m12.months} full months`} />
          <div className="mt-3">
            <FigureTable
              head={["Location", "Members", "Churn", "New", "Returning", "Left", "Avg. length", "Came back", "Lifetime value", "Paid, past members"]}
              rows={locations.map((l, i) => {
                const x = data.byLocation.get(l.id);
                const lv = data.lifetimeByLocation.get(l.id);
                if (!x || x.months.length === 0) return [l.shortName, "0", "—", "—", "—", "—", "—", "—", "—", "—"];
                return [
                  <Link key="l" href={adminRoutes.loc.members.analytics(l.slug)} className="inline-flex items-center gap-2 hover:text-apple-blue">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: LOCATION_COLORS[i % LOCATION_COLORS.length] }} />
                    {l.shortName}
                  </Link>,
                  num(x.months[x.months.length - 1].active),
                  share(x.average.m12.churnPct),
                  perMonth(x.average.m12.firstTime),
                  perMonth(x.average.m12.returning),
                  perMonth(x.average.m12.lost),
                  months1(x.length.meanMonths),
                  share(x.returning.pct, 0),
                  lv?.valueCents != null ? usd(lv.valueCents) : "—",
                  x.paid?.left.averageCents != null ? usd(x.paid.left.averageCents) : "—",
                ];
              })}
              foot={[
                "All locations",
                num(thisMonth.active),
                share(m12.churnPct),
                perMonth(m12.firstTime),
                perMonth(m12.returning),
                perMonth(m12.lost),
                months1(len.meanMonths),
                share(back.pct, 0),
                life.valueCents != null ? usd(life.valueCents) : "—",
                paid?.left.averageCents != null ? usd(paid.left.averageCents) : "—",
              ]}
            />
          </div>
          <Note>Open a location for its own history, month by month.</Note>
        </Card>
      )}

    </div>
  );
}
