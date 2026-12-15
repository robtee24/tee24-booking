/**
 * The name a member sees for how often they come in.
 *
 * The nightly job (services/usage-tier.service) sorts members into five internal
 * tiers, two of which ("at risk", "inactive") are notes for staff about members
 * who may leave. Members are only ever shown one of three names, by how much
 * they play: low, middle or high. Pure and client-safe.
 */
export type UsageTierName = "Recreational" | "Amateur" | "Pro";

const NAME_BY_TIER: Record<string, UsageTierName> = {
  ABOVE_AVG: "Pro",
  AVERAGE: "Amateur",
  LIGHT: "Recreational",
  AT_RISK: "Recreational",
  INACTIVE: "Recreational",
};

/** "Pro", "Amateur" or "Recreational"; null when the member has no tier yet (or one this screen doesn't know). */
export function usageTierName(tier: string | null | undefined): UsageTierName | null {
  return tier ? NAME_BY_TIER[tier] ?? null : null;
}
