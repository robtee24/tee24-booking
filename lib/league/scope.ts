/**
 * Which locations share a league.
 *
 * There is one league for the whole business: a kiosk or admin at any location
 * of the league's organization sees it. `League.locationId` is only the "home"
 * location (time zone, invoice bookkeeping).
 *
 * Tee24's locations are not linked to an Organization row, and neither is the
 * league. "No organization" therefore counts as one business: a league without
 * an organization is shared by every location without one. (Before 21 Dec 2026
 * such a league was only visible at its home location, so the Louisville bays
 * said "No league is running right now" for a league run from Clarksville.)
 */

/** Prisma `where` for the leagues visible from these locations. `locationOrgIds`: each location's organizationId. */
export function leagueScopeWhere(locationIds: string[], locationOrgIds: (string | null | undefined)[]) {
  if (locationIds.length === 0) return { id: "__none__" };
  const orgIds = Array.from(new Set(locationOrgIds.filter((x): x is string => !!x)));
  const anyWithoutOrg = locationOrgIds.some((x) => !x);
  return {
    OR: [
      { locationId: { in: locationIds } },
      ...(orgIds.length ? [{ organizationId: { in: orgIds } }] : []),
      ...(anyWithoutOrg ? [{ organizationId: null }] : []),
    ],
  };
}

/** Can a kiosk at this location use this league? `location` is null when the location doesn't exist. */
export function leagueVisibleAt(
  league: { locationId: string; organizationId: string | null },
  location: { id: string; organizationId: string | null } | null,
): boolean {
  if (!location) return false;
  if (league.locationId === location.id) return true;
  return (league.organizationId ?? null) === (location.organizationId ?? null);
}
