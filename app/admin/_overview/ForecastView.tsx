import { ForecastPanel, type ForecastMetric, type ForecastScope } from "@/components/admin/overview/ForecastPanel";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { addMonths, fillMonths, trimLeadingZeros, ymOf, type MonthValue } from "@/lib/forecast";
import {
  buildMembershipHistory, getMemberships, getRevenueByMonth, getVisitsByMonth, monthProgress,
  type MembershipMonth, type MembershipRow, type OrgLocation, type RevenueMonthRow, type VisitMonthRow,
} from "@/services/org-analytics.service";
import { safe, type ViewProps } from "./shared";

/** Finished months only, with no gaps, starting at the first month that has anything in it. */
function finished(rows: MonthValue[], currentYm: string): MonthValue[] {
  const done = rows.filter((r) => r.ym < currentYm);
  if (done.length === 0) return [];
  return trimLeadingZeros(fillMonths(done, done[0].ym, addMonths(currentYm, -1)));
}

function sumRows<T extends { ym: string; locationId: string }>(rows: T[], value: (r: T) => number, locationId?: string): MonthValue[] {
  const totals = new Map<string, number>();
  for (const r of rows) {
    if (locationId && r.locationId !== locationId) continue;
    totals.set(r.ym, (totals.get(r.ym) ?? 0) + value(r));
  }
  return [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([ym, v]) => ({ ym, value: Math.round(v) }));
}

function scopes(locations: OrgLocation[], series: (locationId?: string) => MonthValue[], currentYm: string): ForecastScope[] {
  const build = (key: string, label: string, locationId?: string): ForecastScope => {
    const rows = series(locationId);
    return { key, label, history: finished(rows, currentYm), toDate: rows.find((r) => r.ym === currentYm)?.value ?? 0 };
  };
  return [build("all", locations.length > 1 ? "All locations" : locations[0]?.shortName ?? "All", undefined), ...(locations.length > 1 ? locations.map((l) => build(l.slug, l.shortName, l.id)) : [])];
}

export async function ForecastView({ locations, now }: ViewProps) {
  const ids = locations.map((l) => l.id);
  const [revRows, memberships, visits] = await Promise.all([
    safe("revenue by month", () => getRevenueByMonth(ids), [] as RevenueMonthRow[]),
    safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe("visits by month", () => getVisitsByMonth(ids), { rows: [] as VisitMonthRow[], uniqueMembers: [] as MonthValue[] }),
  ]);

  const currentYm = ymOf(now);
  const endYm = `${now.getUTCFullYear() + 2}-12`;
  const history = buildMembershipHistory(memberships, now);
  const memberMonths = (pick: (m: MembershipMonth) => number) => (locationId?: string): MonthValue[] =>
    (locationId ? history.byLocation.get(locationId) ?? [] : history.months).map((m) => ({ ym: m.ym, value: pick(m) }));

  // What an average membership pays a month today, to turn a member forecast into recurring revenue.
  const paying = history.mrrByPlan.reduce((s, p) => s + p.members, 0);
  const averageDues = paying > 0 ? history.mrrCents / paying / 100 : 0;

  const metrics: ForecastMetric[] = [
    {
      key: "revenue", label: "Revenue", noun: "revenue", unit: "currency", mode: "sum", color: CHART_COLORS.blue,
      note: "Revenue is payments taken less refunds.",
      scopes: scopes(locations, (id) => sumRows(revRows, (r) => (r.grossCents - r.refundedCents) / 100, id), currentYm),
    },
    {
      key: "members", label: "Members", noun: "members", unit: "number", mode: "last", color: CHART_COLORS.green,
      note: averageDues > 0 ? `Each member is worth about $${Math.round(averageDues)} a month in dues at today's prices, so 10 more members is about $${Math.round(averageDues * 10).toLocaleString("en-US")} a month.` : undefined,
      scopes: scopes(locations, memberMonths((m) => m.active), currentYm),
    },
    {
      key: "joins", label: "New members", noun: "new members", unit: "number", mode: "sum", color: CHART_COLORS.teal,
      note: "People starting their first membership.",
      scopes: scopes(locations, memberMonths((m) => m.firstTime), currentYm),
    },
    {
      key: "visits", label: "Visits", noun: "visits", unit: "number", mode: "sum", color: CHART_COLORS.orange,
      note: "Check-ins at the door.",
      scopes: scopes(locations, (id) => sumRows(visits.rows, (r) => r.visits, id), currentYm),
    },
  ];

  return <ForecastPanel metrics={metrics} currentYm={currentYm} endYm={endYm} monthProgress={monthProgress(now)} />;
}
