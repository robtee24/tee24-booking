import { ForecastPanel, type ForecastMetric, type ForecastScope } from "@/components/admin/overview/ForecastPanel";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { ymOf, type ForecastPart, type MonthValue } from "@/lib/forecast";
import {
  buildMembershipHistory, getAllOrgLocations, getMemberships, getRevenueByMonth, getVisitsByMonth, monthProgress,
  type MembershipMonth, type MembershipRow, type OrgLocation, type RevenueMonthRow, type VisitMonthRow,
} from "@/services/org-analytics.service";
import { addUpParts, forecastPart, locationMonths, safe, seasonCalendars, type ViewProps } from "./shared";

/**
 * What can be forecast: all the locations together (each forecast on its own and added up), then each one.
 * `everyone` is every location of the business, for the time-of-year pattern a new location follows.
 */
function scopes(locations: OrgLocation[], everyone: OrgLocation[], series: (locationId: string) => MonthValue[], seriesOfEveryone: (locationId: string) => MonthValue[], currentYm: string): Pick<ForecastMetric, "scopes" | "season" | "seasonHeldOut"> {
  const parts = locations.map((l) => ({ slug: l.slug, part: forecastPart(l, series(l.id), currentYm) }));
  const all = parts.map((p) => p.part);
  const total = (pick: (p: ForecastPart) => number) => all.reduce((s, p) => s + pick(p), 0);
  const list: ForecastScope[] = [{ key: "all", label: locations.length > 1 ? "All locations" : locations[0]?.shortName ?? "All", history: addUpParts(all), toDate: total((p) => p.toDate ?? 0), parts: all }];
  if (locations.length > 1) for (const p of parts) list.push({ key: p.slug, label: p.part.label, history: p.part.history, toDate: p.part.toDate ?? 0, parts: [p.part] });
  return { scopes: list, ...seasonCalendars(everyone.map((l) => forecastPart(l, seriesOfEveryone(l.id), currentYm))) };
}

export async function ForecastView({ locations, now }: ViewProps) {
  const ids = locations.map((l) => l.id);
  const noVisits = { rows: [] as VisitMonthRow[], uniqueMembers: [] as MonthValue[] };
  const load = (of: string[]) =>
    Promise.all([
      safe("revenue by month", () => getRevenueByMonth(of), [] as RevenueMonthRow[]),
      safe("memberships", () => getMemberships(of), [] as MembershipRow[]),
      safe("visits by month", () => getVisitsByMonth(of), noVisits),
    ]);
  const [[revRows, memberships, visits], everyLocation] = await Promise.all([load(ids), safe("every location", () => getAllOrgLocations(), locations)]);
  // A location with a short record follows the time-of-year pattern of the whole business, so on one location's
  // page the other locations' months are read too. Only that pattern is taken from them, never a figure.
  const everyone = everyLocation.length ? everyLocation : locations;
  const sameLocations = everyone.every((l) => ids.includes(l.id));
  const [revAll, membershipsAll, visitsAll] = sameLocations ? [revRows, memberships, visits] : await load(everyone.map((l) => l.id));

  const currentYm = ymOf(now);
  const endYm = `${now.getUTCFullYear() + 2}-12`;
  const history = buildMembershipHistory(memberships, now);
  const historyAll = sameLocations ? history : buildMembershipHistory(membershipsAll, now);
  const memberMonths = (from: typeof history, pick: (m: MembershipMonth) => number) => (locationId: string): MonthValue[] =>
    (from.byLocation.get(locationId) ?? []).map((m) => ({ ym: m.ym, value: pick(m) }));
  const net = (r: RevenueMonthRow) => (r.grossCents - r.refundedCents) / 100;

  // What an average membership pays a month today, to turn a member forecast into recurring revenue.
  const paying = history.mrrByPlan.reduce((s, p) => s + p.members, 0);
  const averageDues = paying > 0 ? history.mrrCents / paying / 100 : 0;

  const metrics: ForecastMetric[] = [
    {
      key: "revenue", label: "Revenue", noun: "revenue", unit: "currency", mode: "sum", color: CHART_COLORS.blue,
      note: "Revenue is payments taken less refunds.",
      ...scopes(locations, everyone, (id) => locationMonths(revRows, net, id), (id) => locationMonths(revAll, net, id), currentYm),
    },
    {
      key: "members", label: "Members", noun: "members", unit: "number", mode: "last", color: CHART_COLORS.green,
      note: averageDues > 0 ? `Each member is worth about $${Math.round(averageDues)} a month in dues at today's prices, so 10 more members is about $${Math.round(averageDues * 10).toLocaleString("en-US")} a month.` : undefined,
      ...scopes(locations, everyone, memberMonths(history, (m) => m.active), memberMonths(historyAll, (m) => m.active), currentYm),
    },
    {
      key: "joins", label: "New members", noun: "new members", unit: "number", mode: "sum", color: CHART_COLORS.teal,
      note: "People starting their first membership.",
      ...scopes(locations, everyone, memberMonths(history, (m) => m.firstTime), memberMonths(historyAll, (m) => m.firstTime), currentYm),
    },
    {
      key: "visits", label: "Visits", noun: "visits", unit: "number", mode: "sum", color: CHART_COLORS.orange,
      note: "Check-ins at the door.",
      ...scopes(locations, everyone, (id) => locationMonths(visits.rows, (r) => r.visits, id), (id) => locationMonths(visitsAll.rows, (r) => r.visits, id), currentYm),
    },
  ];

  return <ForecastPanel metrics={metrics} currentYm={currentYm} endYm={endYm} monthProgress={monthProgress(now)} />;
}
