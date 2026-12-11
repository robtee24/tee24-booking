/**
 * Small building blocks for the organization overview. No hooks, so they render
 * on the server and inside client components alike.
 */
import React from "react";
import Link from "next/link";
import { CHART_COLORS } from "@/components/ui/charts/theme";

/* ── Formatting (fixed locale, so server and browser print the same text) ── */

export const num = (n: number) => Math.round(n).toLocaleString("en-US");
/** Cents → "$12,345". */
export const usd = (cents: number) => `${cents < 0 ? "−" : ""}$${Math.abs(Math.round(cents / 100)).toLocaleString("en-US")}`;
/** Whole dollars → "$12,345". */
export const dollars = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-US")}`;
export const pct = (n: number, digits = 0) => `${n.toFixed(digits)}%`;
/** Percent change from `before` to `after`, or null when there is nothing to compare with. */
export const change = (after: number, before: number): number | null => (before > 0 ? ((after - before) / before) * 100 : null);
export const signedPct = (n: number | null, digits = 0) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(digits)}%`);

/** Colors for locations, in the order they are listed. */
export const LOCATION_COLORS = [CHART_COLORS.blue, CHART_COLORS.green, CHART_COLORS.orange, CHART_COLORS.purple, CHART_COLORS.teal, CHART_COLORS.pink];

/* ── Pieces ───────────────────────────────────────────────────────────────── */

export function Tile({ href, icon, label, value, hint, tone = "blue" }: { href?: string; icon?: React.ReactNode; label: string; value: string; hint?: string; tone?: "red" | "orange" | "blue" | "green" | "purple" }) {
  const color = { red: "text-apple-red bg-apple-red/10", orange: "text-apple-orange bg-apple-orange/10", blue: "text-apple-blue bg-apple-blue/10", green: "text-apple-green bg-apple-green/10", purple: "text-apple-purple bg-apple-purple/10" }[tone];
  const body = (
    <>
      <div className="flex items-center gap-2">
        {icon && <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${color}`}>{icon}</span>}
        <span className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">{label}</span>
      </div>
      <div className="mt-2 text-apple-2xl font-semibold tabular-nums text-apple-text">{value}</div>
      {hint && <div className="mt-0.5 text-apple-xs text-apple-text-secondary">{hint}</div>}
    </>
  );
  const cls = "block min-w-0 rounded-apple bg-white p-3 shadow-apple sm:p-4";
  return href ? (
    <Link href={href} className={`${cls} transition-shadow hover:shadow-apple-md focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30`}>{body}</Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** A headline number with an optional change against an earlier period. */
export function Kpi({ label, value, hint, delta, deltaLabel, goodWhen = "up", href }: { label: string; value: string; hint?: string; delta?: number | null; deltaLabel?: string; goodWhen?: "up" | "down"; href?: string }) {
  const good = delta != null && delta !== 0 && (goodWhen === "up" ? delta > 0 : delta < 0);
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">{label}</div>
        {delta != null && (
          <span className={`shrink-0 rounded-apple-pill px-2 py-0.5 text-[10px] font-semibold tabular-nums ${delta === 0 ? "bg-apple-fill-secondary text-apple-text-tertiary" : good ? "bg-apple-green/10 text-apple-green" : "bg-apple-red/10 text-apple-red"}`} title={deltaLabel}>
            {signedPct(delta, Math.abs(delta) < 10 ? 1 : 0)}
          </span>
        )}
      </div>
      <div className="mt-1 text-apple-2xl font-semibold tabular-nums text-apple-text">{value}</div>
      {(hint || (delta != null && deltaLabel)) && <div className="mt-0.5 text-apple-xs text-apple-text-secondary">{[hint, delta != null ? deltaLabel : null].filter(Boolean).join(" · ")}</div>}
    </>
  );
  const cls = "block min-w-0 rounded-apple bg-white p-4 shadow-apple";
  return href ? <Link href={href} className={`${cls} transition-shadow hover:shadow-apple-md`}>{body}</Link> : <div className={cls}>{body}</div>;
}

/** Horizontal bars with the number at the end: reads better than a chart for a handful of categories. */
export function BarList({ rows, format = num, empty = "Nothing to show." }: { rows: Array<{ label: string; value: number; color?: string; note?: string }>; format?: (n: number) => string; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="text-apple-sm text-apple-text-secondary">{empty}</p>;
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-apple-sm">
            <span className="min-w-0 truncate text-apple-text">
              {r.label}
              {r.note && <span className="ml-1.5 text-apple-xs text-apple-text-tertiary">{r.note}</span>}
            </span>
            <span className="shrink-0 font-medium tabular-nums text-apple-text">{format(r.value)}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-apple-fill-secondary">
            <div className="h-full rounded-full" style={{ width: `${r.value > 0 ? Math.max(2, (r.value / max) * 100) : 0}%`, backgroundColor: r.color ?? CHART_COLORS.blue }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: "red" | "orange" | "green"; hint?: string }) {
  const color = tone === "red" ? "text-apple-red" : tone === "orange" ? "text-apple-orange" : tone === "green" ? "text-apple-green" : "text-apple-text";
  return (
    <div className="rounded-apple-sm bg-apple-fill-secondary/60 px-3 py-2.5">
      <dd className={`text-apple-xl font-semibold tabular-nums ${color}`}>{value}</dd>
      <dt className="mt-0.5 text-apple-xs text-apple-text-secondary">{label}</dt>
      {hint && <div className="mt-0.5 text-[10px] text-apple-text-tertiary">{hint}</div>}
    </div>
  );
}

export function SubHead({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">{children}</h3>;
}

/** Explains what a chart counts, in one line under it. */
export function Note({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-apple-xs text-apple-text-secondary">{children}</p>;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hourLabel = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);

/** Weekday by hour grid: the darker the square, the busier that hour. */
export function HourHeatmap({ cells, color = CHART_COLORS.blue, unit = "visits" }: { cells: { dow: number; hour: number; visits: number }[]; color?: string; unit?: string }) {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const c of cells) if (c.dow >= 0 && c.dow < 7 && c.hour >= 0 && c.hour < 24) grid[c.dow][c.hour] += c.visits;
  const max = Math.max(1, ...grid.flat());
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[560px]">
        <div className="ml-10 grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[3px] text-center text-[10px] text-apple-text-tertiary">
          {Array.from({ length: 24 }, (_, h) => <div key={h}>{h % 3 === 0 ? hourLabel(h) : ""}</div>)}
        </div>
        {grid.map((row, d) => (
          <div key={d} className="mt-[3px] flex items-center">
            <div className="w-10 shrink-0 text-apple-xs text-apple-text-secondary">{DOW[d]}</div>
            <div className="grid flex-1 grid-cols-[repeat(24,minmax(0,1fr))] gap-[3px]">
              {row.map((v, h) => (
                <div
                  key={h}
                  title={`${DOW[d]} ${hourLabel(h)}: ${v.toLocaleString("en-US")} ${unit}`}
                  className="h-6 rounded-[4px]"
                  style={{ backgroundColor: v === 0 ? "#F2F2F7" : color, opacity: v === 0 ? 1 : 0.15 + 0.85 * (v / max) }}
                />
              ))}
            </div>
          </div>
        ))}
        <div className="ml-10 mt-2 flex items-center gap-2 text-[10px] text-apple-text-tertiary">
          <span>Quiet</span>
          {[0.15, 0.4, 0.65, 1].map((o) => <span key={o} className="h-3 w-5 rounded-[3px]" style={{ backgroundColor: color, opacity: o }} />)}
          <span>Busy</span>
        </div>
      </div>
    </div>
  );
}

/** Plain table for a few rows of figures. */
export function FigureTable({ head, rows, foot }: { head: string[]; rows: Array<Array<React.ReactNode>>; foot?: Array<React.ReactNode> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-apple-sm">
        <thead>
          <tr className="border-b border-apple-divider text-apple-xs uppercase tracking-wide text-apple-text-tertiary">
            {head.map((h, i) => <th key={h} className={`whitespace-nowrap py-2 font-medium ${i === 0 ? "pr-3 text-left" : "px-3 text-right"}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-apple-divider">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, i) => <td key={i} className={`py-2 tabular-nums ${i === 0 ? "pr-3 text-left font-medium text-apple-text" : "px-3 text-right text-apple-text-secondary"}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot>
            <tr className="border-t border-apple-border">
              {foot.map((c, i) => <td key={i} className={`py-2 font-semibold tabular-nums text-apple-text ${i === 0 ? "pr-3 text-left" : "px-3 text-right"}`}>{c}</td>)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
