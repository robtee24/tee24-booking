"use client";
/**
 * History as a solid line, the forecast as a dashed one, and the likely range
 * as a shaded band behind it.
 */
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine } from "recharts";
import { CHART_AXIS_STYLE, CHART_COLORS, CHART_GRID_STYLE, CHART_TOOLTIP_STYLE, resolveYFormatter, type YFormat } from "./theme";

export type ForecastChartRow = {
  label: string;
  actual?: number | null;
  forecast?: number | null;
  /** [low, high] of the likely range. */
  range?: [number, number] | null;
};

export function ForecastChart({
  data,
  height = 300,
  yFormat = "number",
  color = CHART_COLORS.blue,
  /** Label of the first forecast month: a vertical marker is drawn there. */
  forecastFrom,
}: {
  data: ForecastChartRow[];
  height?: number;
  yFormat?: YFormat;
  color?: string;
  forecastFrom?: string;
}) {
  const fmt = resolveYFormatter(yFormat) ?? ((v: number) => String(v));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid {...CHART_GRID_STYLE} vertical={false} />
        <XAxis dataKey="label" tick={CHART_AXIS_STYLE} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
        <YAxis tick={CHART_AXIS_STYLE} tickLine={false} axisLine={false} tickFormatter={fmt} width={64} />
        <Tooltip
          {...CHART_TOOLTIP_STYLE}
          formatter={(value, name) => {
            if (Array.isArray(value)) return [`${fmt(Number(value[0]))} – ${fmt(Number(value[1]))}`, name];
            return [fmt(Number(value)), name];
          }}
        />
        {forecastFrom && <ReferenceLine x={forecastFrom} stroke="#C7C7CC" strokeDasharray="2 4" />}
        <Area type="monotone" dataKey="range" name="Likely range" stroke="none" fill={color} fillOpacity={0.14} connectNulls isAnimationActive={false} />
        <Line type="monotone" dataKey="actual" name="Actual" stroke={color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
        <Line type="monotone" dataKey="forecast" name="Forecast" stroke={color} strokeWidth={2} strokeDasharray="6 5" dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
