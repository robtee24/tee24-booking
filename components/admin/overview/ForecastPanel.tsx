"use client";
/**
 * Forecast explorer for the overview. The server sends the monthly history; the forecast is worked out
 * here, so changing the growth assumption redraws straight away. Each location is forecast on its own
 * and "All locations" is those forecasts added up, so the locations always add up to it.
 */
import { useMemo, useState } from "react";
import { Card, CardHeader } from "@/components/ui";
import { ForecastChart, type ForecastChartRow } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { RAMP_UP_MONTHS, backtestParts, forecastParts, monthIndex, monthLabel, yearTotals, type ForecastPart, type MonthValue } from "@/lib/forecast";
import { FigureTable, Note, Stat } from "./parts";

export type ForecastScope = {
  key: string;
  label: string;
  /** Finished months, oldest first, no gaps. */
  history: MonthValue[];
  /** The current month so far (for a running total) or the figure as of now (for a head count). */
  toDate: number | null;
  /** The locations behind it, each forecast on its own: one for a single location, all of them for the total. */
  parts: ForecastPart[];
};

export type ForecastMetric = {
  key: string;
  label: string;
  /** What one month's figure is called in a sentence, e.g. "revenue", "members". */
  noun: string;
  unit: "currency" | "number";
  /** "sum": months add up to a year (revenue, visits). "last": the year is its final month (members). */
  mode: "sum" | "last";
  color?: string;
  note?: string;
  scopes: ForecastScope[];
  /** The time-of-year pattern of the whole business, which a location with a short record follows. */
  season: number[] | null;
  /** The same pattern as it stood before the months the forecast is checked against. */
  seasonHeldOut: number[] | null;
};

const GROWTH_CHOICES: { key: string; label: string; value: number | null }[] = [
  { key: "model", label: "From history", value: null },
  { key: "-10", label: "−10%", value: -0.1 },
  { key: "0", label: "No growth", value: 0 },
  { key: "5", label: "+5%", value: 0.05 },
  { key: "10", label: "+10%", value: 0.1 },
  { key: "20", label: "+20%", value: 0.2 },
];

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function Pills<T extends string>({ options, value, onChange, label }: { options: { key: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="inline-flex flex-wrap rounded-apple-pill bg-apple-fill-secondary p-0.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={o.key === value} onClick={() => onChange(o.key)} className={`rounded-apple-pill px-3 py-1 text-apple-xs font-medium transition-colors ${o.key === value ? "bg-white text-apple-text shadow-sm" : "text-apple-text-secondary hover:text-apple-text"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ForecastPanel({ metrics, currentYm, endYm, monthProgress }: { metrics: ForecastMetric[]; currentYm: string; endYm: string; /** How much of the current month has gone, 0 to 1. */ monthProgress: number }) {
  const [metricKey, setMetricKey] = useState(metrics[0]?.key ?? "");
  const [scopeKey, setScopeKey] = useState("all");
  const [growthKey, setGrowthKey] = useState("model");
  const [custom, setCustom] = useState("");

  const metric = metrics.find((m) => m.key === metricKey) ?? metrics[0];
  const scope = metric?.scopes.find((s) => s.key === scopeKey) ?? metric?.scopes[0];
  const customValue = custom.trim() !== "" && Number.isFinite(Number(custom)) ? Math.max(-90, Math.min(300, Number(custom))) / 100 : null;
  const growth = growthKey === "custom" ? customValue : GROWTH_CHOICES.find((g) => g.key === growthKey)?.value ?? null;

  const result = useMemo(() => {
    if (!metric || !scope) return null;
    const history = scope.history;
    if (history.length === 0) return null;
    const integer = metric.unit === "number";
    const opts = { seasonal: metric.season, integer, current: { ym: currentYm, progress: monthProgress, mode: metric.mode } };
    const base = forecastParts(scope.parts, endYm, opts);
    // The month in progress leans on the pace so far, more so as the month goes on, and cannot finish below what is already in.
    const fc = growth == null ? base : forecastParts(scope.parts, endYm, { ...opts, annualGrowth: growth });
    const points = fc.points;
    return { history, fc, base, points, years: yearTotals(history, points, metric.mode), test: backtestParts(scope.parts, 6, { seasonal: metric.seasonHeldOut, integer }) };
  }, [metric, scope, growth, currentYm, endYm, monthProgress]);

  if (!metric || !scope) return null;
  const color = metric.color ?? CHART_COLORS.blue;
  const fmt = (v: number) => (metric.unit === "currency" ? `${v < 0 ? "−" : ""}$${Math.abs(Math.round(v)).toLocaleString("en-US")}` : Math.round(v).toLocaleString("en-US"));
  const range = (low: number, high: number) => `${fmt(low)} – ${fmt(high)}`;

  const controls = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Pills label="What to forecast" options={metrics.map((m) => ({ key: m.key, label: m.label }))} value={metric.key} onChange={setMetricKey} />
        {metric.scopes.length > 1 && <Pills label="Location" options={metric.scopes.map((s) => ({ key: s.key, label: s.label }))} value={scope.key} onChange={setScopeKey} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">Growth a year</span>
        <Pills label="Growth assumption" options={[...GROWTH_CHOICES.map((g) => ({ key: g.key, label: g.label })), { key: "custom", label: "Your own" }]} value={growthKey} onChange={setGrowthKey} />
        {growthKey === "custom" && (
          <label className="inline-flex items-center gap-1 text-apple-sm text-apple-text-secondary">
            <input type="number" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="8" aria-label="Growth a year, percent" className="w-20 rounded-apple-sm border border-apple-border bg-white px-2 py-1 text-apple-sm tabular-nums text-apple-text focus:border-apple-blue focus:outline-none" />
            % a year
          </label>
        )}
      </div>
    </div>
  );

  if (!result || result.points.length === 0) {
    return (
      <Card>
        {controls}
        <p className="py-10 text-center text-apple-sm text-apple-text-secondary">There is no finished month of {metric.noun} for {scope.label} yet, so there is nothing to forecast from.</p>
      </Card>
    );
  }

  const { history, fc, base, points, years, test } = result;
  const shown = history.slice(-24);
  const rows: ForecastChartRow[] = [
    ...shown.map((h, i) => ({ label: monthLabel(h.ym), actual: h.value, ...(i === shown.length - 1 ? { forecast: h.value, range: [h.value, h.value] as [number, number] } : {}) })),
    ...points.map((p) => ({ label: monthLabel(p.ym), forecast: p.value, range: [p.low, p.high] as [number, number] })),
  ];
  const next12 = points.slice(0, 12);
  const next12Total = metric.mode === "sum" ? next12.reduce((s, p) => s + p.value, 0) : next12.at(-1)?.value ?? 0;
  const last12 = history.slice(-12);
  const last12Total = metric.mode === "sum" ? last12.reduce((s, p) => s + p.value, 0) : last12.at(-1)?.value ?? 0;
  const thisYear = Number(currentYm.slice(0, 4));
  const yearRow = (y: number) => years.find((r) => r.year === y);
  const growthPct = (fc.annualGrowth * 100).toFixed(1);
  const modelPct = (base.annualGrowth * 100).toFixed(1);
  const ranked = fc.seasonal.map((f, i) => ({ f, name: MONTH_NAMES[i] })).sort((a, b) => b.f - a.f);
  const seasonal = fc.method === "seasonal";
  const current = points[0]?.ym === currentYm ? points[0] : null;
  const several = fc.parts.length > 1;
  // Opening months that fall inside the history shown, by location: "Louisville up to Oct '25".
  const openings = scope.parts
    .filter((p) => p.history.length > 0 && p.rampUp?.length)
    .map((p) => `${several && p.label ? `${p.label} ` : ""}up to ${monthLabel(p.rampUp![p.rampUp!.length - 1])}`);
  const settled = Math.min(...fc.parts.map((f) => f.settledMonths));
  const seasonNote =
    several ? " This is the locations together; each one follows its own pattern."
    : fc.seasonSource === "blended" ? ` This location has one settled year, not yet the two it takes to trust its own pattern, so this is half its own last 12 months and half the pattern of the business as a whole.`
    : fc.seasonSource === "borrowed" ? " This location has under a year of settled months, so the pattern of the business as a whole is used."
    : "";

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={`${metric.label} forecast`} subtitle={`${scope.label} · solid line is what happened, dashed is what to expect, shading is the likely range`} />
        <div className="mt-4">{controls}</div>
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {current && (
            <Stat
              label={`${monthLabel(current.ym)} · this month`}
              value={fmt(current.value)}
              hint={scope.toDate != null ? `${fmt(scope.toDate)} ${metric.mode === "sum" ? "so far" : "today"} · likely ${range(current.low, current.high)}` : `likely ${range(current.low, current.high)}`}
            />
          )}
          <Stat label={metric.mode === "sum" ? "Next 12 months" : "In 12 months"} value={fmt(next12Total)} hint={last12Total > 0 ? `${next12Total >= last12Total ? "+" : "−"}${Math.abs(((next12Total - last12Total) / last12Total) * 100).toFixed(0)}% on ${metric.mode === "sum" ? "the last 12" : `the end of ${monthLabel(history[history.length - 1].ym)}`} (${fmt(last12Total)})` : undefined} />
          {[thisYear, thisYear + 1].map((y) => {
            const r = yearRow(y);
            return r ? <Stat key={y} label={metric.mode === "sum" ? `${y} in all` : `End of ${y}`} value={fmt(r.total)} hint={r.forecastMonths ? `likely ${range(r.low, r.high)}` : "actual"} /> : null;
          })}
        </div>
        <div className="mt-5">
          <ForecastChart data={rows} yFormat={metric.unit === "currency" ? "currency" : "number"} color={color} forecastFrom={monthLabel(points[0].ym)} height={340} />
        </div>
        <Note>
          {growth == null
            ? `Growth is taken from the last ${several || settled >= 12 ? 12 : Math.max(settled, 0)} months: ${Number(growthPct) >= 0 ? "+" : "−"}${Math.abs(Number(growthPct))}% over the coming year, fading after that.`
            : `Using your assumption of ${growth >= 0 ? "+" : "−"}${Math.abs(growth * 100).toFixed(0)}% a year. History alone points to ${Number(modelPct) >= 0 ? "+" : "−"}${Math.abs(Number(modelPct))}%.`}{" "}
          {metric.note}
        </Note>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title="By year" subtitle={metric.mode === "sum" ? "Finished months plus the forecast for the rest" : "The figure at the end of each year"} />
          <div className="mt-3">
            <FigureTable
              head={metric.mode === "sum" ? ["Year", "So far", "Still to come", "Expected", "Likely range", "Change"] : ["Year", "Year end", "Likely range", "Change"]}
              rows={years.map((y, i) => {
                const prev = years[i - 1];
                const delta = prev && prev.total > 0 && (metric.mode === "last" || prev.actualMonths + prev.forecastMonths === 12) ? `${y.total >= prev.total ? "+" : "−"}${Math.abs(((y.total - prev.total) / prev.total) * 100).toFixed(0)}%` : "—";
                const label = <span key="y" className="font-medium text-apple-text">{y.year}{y.forecastMonths > 0 && <span className="ml-1.5 text-apple-xs font-normal text-apple-text-tertiary">{y.actualMonths > 0 ? "part forecast" : "forecast"}</span>}</span>;
                const likely = y.forecastMonths > 0 ? range(y.low, y.high) : "—";
                return metric.mode === "sum"
                  ? [label, y.actualMonths ? fmt(y.actual) : "—", y.forecastMonths ? fmt(y.forecast) : "—", <span key="t" className="font-semibold text-apple-text">{fmt(y.total)}</span>, likely, delta]
                  : [label, <span key="t" className="font-semibold text-apple-text">{fmt(y.total)}</span>, likely, delta];
              })}
            />
          </div>
          <Note>The likely range is where the figure should land about four times in five, if the business keeps behaving as it has.</Note>
        </Card>

        <Card>
          <CardHeader title="How this is worked out" subtitle={`From ${history.length} finished months of history`} />
          <ul className="mt-3 space-y-2.5 text-apple-sm text-apple-text-secondary">
            <li>
              <span className="font-medium text-apple-text">Where things stand: </span>
              {fmt(fc.level)} {metric.mode === "sum" ? "a month" : ""} once the time of year is taken out (the last three months).
            </li>
            <li>
              <span className="font-medium text-apple-text">Time of year: </span>
              {seasonal
                ? `${ranked.slice(0, 3).map((r) => `${r.name} ${Math.round(r.f * 100)}%`).join(", ")} of an average month at the top; ${ranked.slice(-3).reverse().map((r) => `${r.name} ${Math.round(r.f * 100)}%`).join(", ")} at the bottom.${seasonNote}`
                : "Not enough history to see a yearly pattern yet (two full years are needed), so every month is treated alike."}
            </li>
            {openings.length > 0 && (
              <li>
                <span className="font-medium text-apple-text">Opening months: </span>
                a new location takes about {RAMP_UP_MONTHS} months to reach normal trading, so {several ? `each location's first months (${openings.join(", ")})` : `the months ${openings[0]}`} are left out of the time of year, the direction and the range. They show how fast a location filled up, not what a normal month looks like.
              </li>
            )}
            {several && (
              <li>
                <span className="font-medium text-apple-text">Adding up: </span>
                each location is forecast on its own and the forecasts are added together, so the locations always add up to this figure.
              </li>
            )}
            <li>
              <span className="font-medium text-apple-text">Direction: </span>
              {growth == null ? `the slope of the last ${several || settled >= 12 ? "12" : Math.max(settled, 0)} ${several || settled >= 12 ? "" : "settled "}months once the time of year is taken out, which fades out so one good year is not carried on forever.` : `your own figure, applied every year.`}
            </li>
            {current && monthProgress >= 0.1 && (
              <li>
                <span className="font-medium text-apple-text">This month: </span>
                {Math.round(monthProgress * 100)}% of {monthLabel(current.ym)} has gone, so its figure is part forecast and part {metric.mode === "sum" ? "the pace so far" : "the change so far this month"}. The further into the month, the more the pace counts.
              </li>
            )}
            <li>
              <span className="font-medium text-apple-text">Checked against the past: </span>
              {test
                ? `hiding the last ${test.months} months and forecasting them from the months before, the months were off by ${test.averageMissPct.toFixed(0)}% on average and the total came out ${Math.abs(test.totalMissPct).toFixed(0)}% ${test.totalMissPct >= 0 ? "too high" : "too low"}. The likely range is set wide enough to cover a miss of that size.${test.tested != null && test.of != null && test.tested < test.of ? ` Only ${test.tested} of the ${test.of} locations could be checked this way; the other${test.of - test.tested === 1 ? " has" : "s have"} too few settled months.` : ""}`
                : fc.seasonSource === "blended" && !several
                  ? "not possible yet. This forecast leans on the location's one settled year, and hiding six months of it leaves too little to forecast the same way, so treat the range as a rough guide until there are 18 settled months."
                  : "there is not enough history yet to test the method against months that have already happened, so treat the range as a rough guide."}
            </li>
          </ul>
          <Note>A forecast assumes nothing big changes: no new location, price change or closure. Use the growth buttons to see what such a change would do.</Note>
        </Card>
      </div>

      <Card>
        <CardHeader title="Month by month" subtitle={`${monthLabel(points[0].ym)} to ${monthLabel(points[points.length - 1].ym)}`} />
        <div className="mt-3 max-h-[420px] overflow-y-auto">
          <FigureTable
            head={["Month", "Expected", "Low", "High", "Same month a year before"]}
            rows={points.map((p) => {
              const before = history.find((h) => monthIndex(h.ym) === monthIndex(p.ym) - 12) ?? points.find((q) => monthIndex(q.ym) === monthIndex(p.ym) - 12);
              return [
                <span key="m" className="font-medium text-apple-text">{monthLabel(p.ym)}{p.ym === currentYm && <span className="ml-1.5 text-apple-xs font-normal text-apple-text-tertiary">in progress</span>}</span>,
                <span key="v" className="font-semibold text-apple-text">{fmt(p.value)}</span>,
                fmt(p.low),
                fmt(p.high),
                before ? fmt(before.value) : "—",
              ];
            })}
          />
        </div>
      </Card>
    </div>
  );
}
