import { Card, CardHeader } from "@/components/ui";
import { AreaChart, BarChart, LineChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { BarList, FigureTable, HourHeatmap, Kpi, Note, Stat, change, num, pct } from "@/components/admin/overview/parts";
import { addMonths, monthLabel, ymOf, type MonthValue } from "@/lib/forecast";
import {
  buildMembershipHistory, getBayCounts, getBookingsByMonth, getMemberships, getTodayStats, getVisitPatterns, getVisitsByMonth, sumByMonth,
  type BookingMonthRow, type MembershipRow, type TodayStats, type VisitMonthRow, type VisitPatterns,
} from "@/services/org-analytics.service";
import { at, lastMonths, locationSeries, monthsBetween, safe, stackByLocation, yearOverYear, type ViewProps } from "./shared";

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourName = (h: number) => (h === 0 ? "midnight" : h < 12 ? `${h} am` : h === 12 ? "noon" : `${h - 12} pm`);
const YEAR_COLORS = [CHART_COLORS.gray, CHART_COLORS.teal, CHART_COLORS.orange, CHART_COLORS.blue];
const EMPTY_TODAY: TodayStats = { visitsToday: new Map(), leads30d: new Map(), unassignedLeads30d: 0, atRisk: new Map() };
const daysInMonth = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();

export async function UsageView({ locations, now }: ViewProps) {
  const ids = locations.map((l) => l.id);
  const [visits, patterns, bookings, bays, memberships, today] = await Promise.all([
    safe("visits by month", () => getVisitsByMonth(ids), { rows: [] as VisitMonthRow[], uniqueMembers: [] as MonthValue[] }),
    safe("visit patterns", () => getVisitPatterns(ids, 90, now), { byHour: [], byDay: [], days: 90 } as VisitPatterns),
    safe("bookings", () => getBookingsByMonth(ids), [] as BookingMonthRow[]),
    safe("bays", () => getBayCounts(ids), new Map<string, number>()),
    safe("memberships", () => getMemberships(ids), [] as MembershipRow[]),
    safe("today", () => getTodayStats(ids, now), EMPTY_TODAY),
  ]);

  const history = buildMembershipHistory(memberships, now);
  const currentYm = ymOf(now);
  const lastYm = addMonths(currentYm, -1);
  const series = locationSeries(locations);
  const slugById = new Map(locations.map((l) => [l.id, l.slug]));

  const total = sumByMonth(visits.rows, (r) => r.visits);
  const firstYm = total[0]?.ym ?? currentYm;
  const allMonths = monthsBetween(firstYm, currentYm);
  const byLocation = stackByLocation(visits.rows, locations, allMonths, (r) => r.visits);
  const yoy = yearOverYear(total, now);

  // Headline figures
  const visitsToday = [...today.visitsToday.values()].reduce((s, v) => s + v, 0);
  const dayTotals = new Map<string, number>();
  for (const d of patterns.byDay) dayTotals.set(d.day, (dayTotals.get(d.day) ?? 0) + d.visits);
  const dayKeys = [...dayTotals.keys()].sort();
  const cutoff = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const sumSince = (from: string, to?: string) => dayKeys.filter((d) => d >= from && (!to || d < to)).reduce((s, d) => s + (dayTotals.get(d) ?? 0), 0);
  const visits30 = sumSince(cutoff(30));
  const visitsPrior30 = sumSince(cutoff(60), cutoff(30));
  const visitsLastMonth = at(total, lastYm);
  const visitsYearAgo = at(total, addMonths(lastYm, -12));
  const uniqueLast = at(visits.uniqueMembers, lastYm);
  const membersLast = history.months.find((m) => m.ym === lastYm)?.active ?? 0;
  const busiestDay = dayKeys.reduce<{ day: string; visits: number } | null>((best, d) => ((dayTotals.get(d) ?? 0) > (best?.visits ?? 0) ? { day: d, visits: dayTotals.get(d) ?? 0 } : best), null);

  // Daily visits, 90 days
  const daily = dayKeys.map((day) => {
    const row: Record<string, string | number> = { label: new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) };
    for (const l of locations) row[l.slug] = 0;
    for (const d of patterns.byDay) if (d.day === day && slugById.has(d.locationId)) row[slugById.get(d.locationId)!] = d.visits;
    return row;
  });

  // Weekday and hour
  const byDow = DOW.map((label, dow) => ({ label, value: patterns.byHour.filter((c) => c.dow === dow).reduce((s, c) => s + c.visits, 0) }));
  const weeks = patterns.days / 7;
  const peak = patterns.byHour.reduce<{ dow: number; hour: number; visits: number } | null>((best, c) => (c.visits > (best?.visits ?? 0) ? c : best), null);
  const hourTotals = Array.from({ length: 24 }, (_, hour) => ({ hour, visits: patterns.byHour.filter((c) => c.hour === hour).reduce((s, c) => s + c.visits, 0) }));
  const allVisits = hourTotals.reduce((s, h) => s + h.visits, 0);
  const share = (from: number, to: number) => (allVisits ? (hourTotals.filter((h) => h.hour >= from && h.hour < to).reduce((s, h) => s + h.visits, 0) / allVisits) * 100 : 0);

  // Members coming in
  const months24 = lastMonths(24, now).filter((ym) => ym >= firstYm);
  const reach = months24.filter((ym) => ym < currentYm).map((ym) => {
    const members = history.months.find((m) => m.ym === ym)?.active ?? 0;
    const unique = at(visits.uniqueMembers, ym);
    return { label: monthLabel(ym), unique, perMember: members > 0 ? Math.round((at(total, ym) / members) * 10) / 10 : 0, share: members > 0 ? Math.min(100, Math.round((unique / members) * 100)) : 0 };
  });
  const kinds = months24.map((ym) => {
    const rows = visits.rows.filter((r) => r.ym === ym);
    const reservations = rows.reduce((s, r) => s + r.reservations, 0);
    return { label: monthLabel(ym), reservations, walkIns: rows.reduce((s, r) => s + r.visits, 0) - reservations };
  });

  // Bays
  const bookingMonths = [...new Set(bookings.map((b) => b.ym))].sort().filter((ym) => ym <= currentYm);
  const bookingChart = stackByLocation(bookings, locations, bookingMonths, (b) => b.bookings);
  const hoursChart = stackByLocation(bookings, locations, bookingMonths, (b) => b.hours);
  const totalBays = [...bays.values()].reduce((s, v) => s + v, 0);
  const bookedLast = bookings.filter((b) => b.ym === lastYm);
  const hoursLast = bookedLast.reduce((s, b) => s + b.hours, 0);
  const bookingsLast = bookedLast.reduce((s, b) => s + b.bookings, 0);
  const cancelledLast = bookedLast.reduce((s, b) => s + b.cancelled, 0);
  const availableLast = totalBays * 24 * daysInMonth(lastYm);
  const hasBookings = bookingMonths.length > 0;

  const locationRows = locations.map((l) => {
    const mine = (ym: string) => visits.rows.filter((r) => r.locationId === l.id && r.ym === ym).reduce((s, r) => s + r.visits, 0);
    const b = bookings.filter((x) => x.locationId === l.id && x.ym === lastYm);
    const hours = b.reduce((s, x) => s + x.hours, 0);
    const bayCount = bays.get(l.id) ?? 0;
    const members = history.byLocation.get(l.id)?.find((m) => m.ym === lastYm)?.active ?? 0;
    return { l, today: today.visitsToday.get(l.id) ?? 0, last: mine(lastYm), yearAgo: mine(addMonths(lastYm, -12)), perMember: members > 0 ? mine(lastYm) / members : 0, bays: bayCount, hours, used: bayCount > 0 ? (hours / (bayCount * 24 * daysInMonth(lastYm))) * 100 : 0 };
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi label="Visits today" value={num(visitsToday)} hint={busiestDay ? `Busiest day in 90: ${new Date(`${busiestDay.day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} with ${num(busiestDay.visits)}` : undefined} />
        <Kpi label="Visits, last 30 days" value={num(visits30)} delta={change(visits30, visitsPrior30)} deltaLabel="against the 30 days before" />
        <Kpi label={`Visits in ${monthLabel(lastYm)}`} value={num(visitsLastMonth)} delta={change(visitsLastMonth, visitsYearAgo)} deltaLabel={`against ${num(visitsYearAgo)} a year earlier`} />
        <Kpi label="Members who came in" value={membersLast > 0 ? pct(Math.min(100, (uniqueLast / membersLast) * 100)) : "—"} hint={`${num(uniqueLast)} different people in ${monthLabel(lastYm)} · ${membersLast > 0 ? (visitsLastMonth / membersLast).toFixed(1) : "—"} visits a member`} />
      </div>

      <Card>
        <CardHeader title="Visits by month" subtitle="Check-ins at the door, since the first one on record" />
        <div className="mt-4">
          <BarChart data={byLocation} xKey="label" series={series} stacked showLegend={locations.length > 1} height={280} />
        </div>
        <Note>The current month is to date.</Note>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Year against year" subtitle="The same months, one line per year" />
          <div className="mt-4">
            <LineChart data={yoy.rows} xKey="label" series={yoy.years.map((y, i) => ({ key: y, label: y, color: YEAR_COLORS[(YEAR_COLORS.length - yoy.years.length + i + YEAR_COLORS.length) % YEAR_COLORS.length] }))} showLegend height={260} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Each day" subtitle="Check-ins per day, last 90 days" />
          <div className="mt-4">
            <AreaChart data={daily} xKey="label" series={series} stacked showLegend={locations.length > 1} height={260} />
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2">
          <CardHeader title="When members come in" subtitle="Check-ins by weekday and hour, last 90 days, club time" />
          <div className="mt-4">
            <HourHeatmap cells={patterns.byHour} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Busiest hour" value={peak ? `${DOW[peak.dow].slice(0, 3)} ${hourName(peak.hour)}` : "—"} hint={peak ? `${(peak.visits / weeks).toFixed(1)} check-ins on average` : undefined} />
            <Stat label="Morning · 5 to noon" value={pct(share(5, 12))} />
            <Stat label="Afternoon · noon to 5" value={pct(share(12, 17))} />
            <Stat label="Evening · 5 to 10" value={pct(share(17, 22))} hint={`${pct(share(22, 24) + share(0, 5))} overnight`} />
          </dl>
        </Card>
        <Card>
          <CardHeader title="By weekday" subtitle="Average check-ins a day, last 90 days" />
          <div className="mt-4">
            <BarList rows={byDow.map((d) => ({ label: d.label, value: Math.round((d.value / weeks) * 10) / 10, color: CHART_COLORS.blue }))} format={(n) => n.toFixed(1)} />
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="Visits per member" subtitle="A month's check-ins over the members at the end of that month" />
          <div className="mt-4">
            <LineChart data={reach} xKey="label" series={[{ key: "perMember", label: "Visits per member", color: CHART_COLORS.indigo }]} height={220} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Members who came in" subtitle="Different people who checked in at least once in the month" />
          <div className="mt-4">
            <BarChart data={reach} xKey="label" series={[{ key: "unique", label: "People", color: CHART_COLORS.teal }]} height={220} />
          </div>
          <Note>Includes guests on a day pass, so this can run a little above the member count.</Note>
        </Card>
      </div>

      <Card>
        <CardHeader title="How they came in" subtitle="Check-ins tied to a bay reservation against walk-ins, last 24 months" />
        <div className="mt-4">
          <BarChart data={kinds} xKey="label" series={[{ key: "reservations", label: "With a reservation", color: CHART_COLORS.blue }, { key: "walkIns", label: "Walk-in", color: CHART_COLORS.gray }]} stacked showLegend height={220} />
        </div>
      </Card>

      {hasBookings ? (
        <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
          <Card>
            <CardHeader title="Bay reservations" subtitle={`Reservations by the month they are for, since ${monthLabel(bookingMonths[0])}`} />
            <div className="mt-4">
              <BarChart data={bookingChart} xKey="label" series={series} stacked showLegend={locations.length > 1} height={220} />
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-3">
              <Stat label={`Reservations, ${monthLabel(lastYm)}`} value={num(bookingsLast)} />
              <Stat label="Cancelled" value={bookingsLast + cancelledLast > 0 ? pct((cancelledLast / (bookingsLast + cancelledLast)) * 100) : "—"} hint={`${num(cancelledLast)} of ${num(bookingsLast + cancelledLast)}`} />
              <Stat label="Average length" value={bookingsLast > 0 ? `${(hoursLast / bookingsLast).toFixed(1)} h` : "—"} />
            </dl>
          </Card>
          <Card>
            <CardHeader title="Bay hours reserved" subtitle="Hours of bay time booked each month" />
            <div className="mt-4">
              <BarChart data={hoursChart} xKey="label" series={series} stacked showLegend={locations.length > 1} height={220} />
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-3">
              <Stat label={`Hours, ${monthLabel(lastYm)}`} value={num(hoursLast)} />
              <Stat label="Bays" value={num(totalBays)} />
              <Stat label="Share of all bay time" value={availableLast > 0 ? pct((hoursLast / availableLast) * 100, 1) : "—"} hint="every bay, 24 hours a day" />
            </dl>
            <Note>Reservations on record start in {monthLabel(bookingMonths[0])}. Share of bay time counts every bay for all 24 hours of every day.</Note>
          </Card>
        </div>
      ) : null}

      <Card>
        <CardHeader title="By location" />
        <div className="mt-3">
          <FigureTable
            head={["Location", "Today", `Visits, ${monthLabel(lastYm)}`, "A year earlier", "Visits a member", "Bays", "Bay hours reserved", "Share of bay time"]}
            rows={locationRows.map((r) => [r.l.name, num(r.today), num(r.last), r.yearAgo ? num(r.yearAgo) : "—", r.perMember ? r.perMember.toFixed(1) : "—", num(r.bays), num(r.hours), r.bays ? pct(r.used, 1) : "—"])}
            foot={locations.length > 1 ? ["All locations", num(visitsToday), num(visitsLastMonth), visitsYearAgo ? num(visitsYearAgo) : "—", membersLast ? (visitsLastMonth / membersLast).toFixed(1) : "—", num(totalBays), num(hoursLast), availableLast ? pct((hoursLast / availableLast) * 100, 1) : "—"] : undefined}
          />
        </div>
      </Card>
    </div>
  );
}
