/**
 * How often members come in. One definition, shared by the organization overview
 * and the organization messaging list builder.
 *
 * A usage rate is visits per 30 days, measured over a look-back window, so a
 * 90-day window and a 30-day window put the same kind of member in the same group.
 */
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { NOT_COMP_ONLY_SQL } from "@/lib/comp-members";

export type UsageTier = "NONE" | "LIGHT" | "REGULAR" | "HEAVY";

export const USAGE_TIERS: { key: UsageTier; label: string; hint: string }[] = [
  { key: "HEAVY", label: "Heavy", hint: "9 or more visits a month" },
  { key: "REGULAR", label: "Regular", hint: "4 to 8 visits a month" },
  { key: "LIGHT", label: "Light", hint: "1 to 3 visits a month" },
  { key: "NONE", label: "Not visiting", hint: "No visits in the period" },
];

export const USAGE_WINDOWS = [30, 60, 90] as const;
export type UsageWindow = (typeof USAGE_WINDOWS)[number];

/** Visits in the window, expressed per 30 days. */
export function visitsPerMonth(visits: number, windowDays: number): number {
  return windowDays > 0 ? (visits * 30) / windowDays : 0;
}

export function usageTier(visits: number, windowDays: number): UsageTier {
  if (visits <= 0) return "NONE";
  const rate = visitsPerMonth(visits, windowDays);
  if (rate >= 9) return "HEAVY";
  if (rate >= 4) return "REGULAR";
  return "LIGHT";
}

export type MemberUsageRow = { id: string; locationId: string; visits: number; lastVisitAt: Date | null };

/**
 * Visits in the last `windowDays` days for every current member (ACTIVE, plus FROZEN when asked) at the
 * given locations. Complimentary accounts are left out, the same as the Active member counts.
 */
export async function getMemberUsage(opts: { locationIds: string[]; windowDays: number; includeFrozen?: boolean; now?: Date }): Promise<MemberUsageRow[]> {
  if (opts.locationIds.length === 0) return [];
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.windowDays * 86_400_000);
  const statuses = opts.includeFrozen ? ["ACTIVE", "FROZEN"] : ["ACTIVE"];
  return getPrisma().$queryRaw<MemberUsageRow[]>`
    select m.id, m."locationId" as "locationId", coalesce(v.n, 0)::int as visits, v.last_visit as "lastVisitAt"
    from "Member" m
    left join lateral (
      select count(*) filter (where x."enteredAt" >= ${since}) as n, max(x."enteredAt") as last_visit
      from "Visit" x where x."memberId" = m.id
    ) v on true
    where m."locationId" in (${Prisma.join(opts.locationIds)})
      and m.status::text in (${Prisma.join(statuses)})
      and m."mergedIntoId" is null
      and ${NOT_COMP_ONLY_SQL}`;
}

/** Count of members in each usage group. */
export function countByTier(rows: { visits: number }[], windowDays: number): Record<UsageTier, number> {
  const out: Record<UsageTier, number> = { NONE: 0, LIGHT: 0, REGULAR: 0, HEAVY: 0 };
  for (const r of rows) out[usageTier(r.visits, windowDays)]++;
  return out;
}
