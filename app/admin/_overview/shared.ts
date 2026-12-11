// Helpers shared by the organization overview views (server only).
import { LOCATION_COLORS } from "@/components/admin/overview/parts";
import { monthIndex, monthLabel, ymFromIndex, ymOf, type MonthValue } from "@/lib/forecast";
import type { OrgLocation } from "@/services/org-analytics.service";

export type ViewProps = { locations: OrgLocation[]; now: Date };

/** One failing query must not take the whole page down: log it and show the fallback. */
export async function safe<T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    console.error(`[admin overview] ${label} failed:`, err instanceof Error ? err.message : err);
    return fallback;
  }
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let i = monthIndex(from); i <= monthIndex(to); i++) out.push(ymFromIndex(i));
  return out;
}

/** The last `n` months ending with the current one. */
export function lastMonths(n: number, now: Date): string[] {
  const end = monthIndex(ymOf(now));
  return Array.from({ length: n }, (_, i) => ymFromIndex(end - n + 1 + i));
}

export const locationSeries = (locations: OrgLocation[]) => locations.map((l, i) => ({ key: l.slug, label: l.shortName, color: LOCATION_COLORS[i % LOCATION_COLORS.length] }));

export type ChartRow = Record<string, string | number | null>;

/** Chart rows, one per month, with one column per location (keyed by slug) and a `total`. */
export function stackByLocation<T extends { ym: string; locationId: string }>(rows: T[], locations: OrgLocation[], months: string[], value: (r: T) => number, round = true): ChartRow[] {
  const slugById = new Map(locations.map((l) => [l.id, l.slug]));
  const index = new Map(months.map((m, i) => [m, i]));
  const out = months.map((ym) => {
    const row: Record<string, string | number> = { ym, label: monthLabel(ym), total: 0 };
    for (const l of locations) row[l.slug] = 0;
    return row;
  });
  for (const r of rows) {
    const i = index.get(r.ym);
    const slug = slugById.get(r.locationId);
    if (i == null || !slug) continue;
    const v = value(r);
    out[i][slug] = (out[i][slug] as number) + v;
    out[i].total = (out[i].total as number) + v;
  }
  if (round) for (const row of out) for (const k of Object.keys(row)) if (typeof row[k] === "number") row[k] = Math.round(row[k] as number);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The same series laid out January to December, one line per year, to compare seasons.
 * The current, unfinished month is left off its line.
 */
export function yearOverYear(months: MonthValue[], now: Date, maxYears = 4): { rows: ChartRow[]; years: string[] } {
  const current = ymOf(now);
  const years = [...new Set(months.map((m) => m.ym.slice(0, 4)))].sort().slice(-maxYears);
  const rows: ChartRow[] = MONTHS.map((label) => ({ label }));
  for (const m of months) {
    const year = m.ym.slice(0, 4);
    if (!years.includes(year) || m.ym === current) continue;
    rows[Number(m.ym.slice(5, 7)) - 1][year] = Math.round(m.value);
  }
  return { rows, years };
}

/** Value for a month, or 0. */
export const at = (months: MonthValue[], ym: string) => months.find((m) => m.ym === ym)?.value ?? 0;

/** Sum of the values in the given months. */
export const sumOver = (months: MonthValue[], yms: string[]) => {
  const want = new Set(yms);
  return months.reduce((s, m) => (want.has(m.ym) ? s + m.value : s), 0);
};
