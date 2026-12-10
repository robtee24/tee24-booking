/**
 * Rules behind Members → Alerts: how long since someone visited, who counts as
 * at risk, and how overdue money is grouped. Pure and client-safe.
 */
const DAY_MS = 86_400_000;

/** Whole days between `date` and now; null when there is no date. */
export function daysSince(date: Date | string | null | undefined, now = new Date()): number | null {
  if (!date) return null;
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

export const VISIT_GAP_BUCKETS = ["0–7 days", "8–14 days", "15–30 days", "31–60 days", "61–90 days", "Over 90 days", "Never visited"] as const;

/** Index into VISIT_GAP_BUCKETS for a member's days since their last visit (null = never). */
export function visitGapBucket(days: number | null): number {
  if (days == null) return 6;
  if (days <= 7) return 0;
  if (days <= 14) return 1;
  if (days <= 30) return 2;
  if (days <= 60) return 3;
  if (days <= 90) return 4;
  return 5;
}

export type RiskLevel = "HIGH" | "MEDIUM" | "WATCH";

/**
 * How worried to be about a paying member who is not coming in.
 *  - WATCH: 15–30 days since the last visit
 *  - MEDIUM: 31–60 days
 *  - HIGH: more than 60 days
 * Someone who has never visited is left alone for their first two weeks, is
 * WATCH until a month after joining, and HIGH after that.
 */
export function riskLevel(daysSinceVisit: number | null, daysSinceJoin: number | null): RiskLevel | null {
  if (daysSinceVisit == null) {
    if (daysSinceJoin == null) return "HIGH";
    if (daysSinceJoin < 14) return null;
    return daysSinceJoin <= 30 ? "WATCH" : "HIGH";
  }
  if (daysSinceVisit > 60) return "HIGH";
  if (daysSinceVisit > 30) return "MEDIUM";
  if (daysSinceVisit >= 15) return "WATCH";
  return null;
}

export const RISK_LABEL: Record<RiskLevel, string> = { HIGH: "High", MEDIUM: "Medium", WATCH: "Watch" };
export const RISK_RANK: Record<RiskLevel, number> = { HIGH: 0, MEDIUM: 1, WATCH: 2 };

export const OVERDUE_BUCKETS = ["Up to 7 days", "8–30 days", "31–60 days", "61–90 days", "Over 90 days"] as const;

/** Index into OVERDUE_BUCKETS for an invoice that is `days` past its due date. */
export function overdueBucket(days: number): number {
  if (days <= 7) return 0;
  if (days <= 30) return 1;
  if (days <= 60) return 2;
  if (days <= 90) return 3;
  return 4;
}

/** "2026-12-10" for an instant, in an IANA timezone. */
export function localDay(at: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/** The last `n` local days ending today, oldest first. */
export function lastLocalDays(n: number, timeZone: string, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(localDay(new Date(now.getTime() - i * DAY_MS), timeZone));
  return [...new Set(out)];
}

/** Top `n` by a number, largest first; ties keep their original order. Zeros are left out. */
export function topBy<T>(rows: T[], value: (row: T) => number, n: number): T[] {
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v || a.i - b.i)
    .slice(0, n)
    .map((x) => x.row);
}
