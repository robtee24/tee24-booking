import { describe, expect, it } from "vitest";
import { leagueScopeWhere, leagueVisibleAt } from "./scope";

/** Does a league row match the `where` the way Prisma would apply it? */
function matches(where: ReturnType<typeof leagueScopeWhere>, league: { id: string; locationId: string; organizationId: string | null }): boolean {
  if ("id" in where) return league.id === where.id;
  const clauses = where.OR as { locationId?: { in: string[] }; organizationId?: { in: string[] } | null }[];
  return clauses.some((c) => {
    if (c.locationId) return c.locationId.in.includes(league.locationId);
    if (c.organizationId === null) return league.organizationId === null;
    return league.organizationId !== null && !!c.organizationId?.in.includes(league.organizationId);
  });
}

const winter = { id: "league_season_2026", locationId: "clarksville", organizationId: null };

describe("leagueScopeWhere", () => {
  it("shows a league without an organization at every location without one", () => {
    expect(matches(leagueScopeWhere(["clarksville"], [null]), winter)).toBe(true);
    expect(matches(leagueScopeWhere(["louisville"], [null]), winter)).toBe(true);
  });

  it("shows an organization's league at all of its locations", () => {
    const league = { id: "l1", locationId: "a", organizationId: "org1" };
    expect(matches(leagueScopeWhere(["b"], ["org1"]), league)).toBe(true);
    expect(matches(leagueScopeWhere(["a"], ["org1"]), league)).toBe(true);
  });

  it("keeps another organization's league out", () => {
    const league = { id: "l1", locationId: "a", organizationId: "org1" };
    expect(matches(leagueScopeWhere(["c"], ["org2"]), league)).toBe(false);
    expect(matches(leagueScopeWhere(["c"], [null]), league)).toBe(false);
    expect(matches(leagueScopeWhere(["c"], ["org2"]), winter)).toBe(false);
  });

  it("always shows a league at its home location", () => {
    expect(matches(leagueScopeWhere(["clarksville"], ["org2"]), winter)).toBe(true);
  });

  it("matches nothing for no locations", () => {
    expect(matches(leagueScopeWhere([], []), winter)).toBe(false);
  });
});

describe("leagueVisibleAt", () => {
  it("lets both Tee24 locations use the one league", () => {
    expect(leagueVisibleAt(winter, { id: "clarksville", organizationId: null })).toBe(true);
    expect(leagueVisibleAt(winter, { id: "louisville", organizationId: null })).toBe(true);
  });

  it("follows the organization when there is one", () => {
    const league = { locationId: "a", organizationId: "org1" };
    expect(leagueVisibleAt(league, { id: "b", organizationId: "org1" })).toBe(true);
    expect(leagueVisibleAt(league, { id: "c", organizationId: "org2" })).toBe(false);
    expect(leagueVisibleAt(league, { id: "c", organizationId: null })).toBe(false);
    expect(leagueVisibleAt(winter, { id: "c", organizationId: "org2" })).toBe(false);
  });

  it("refuses a location that doesn't exist", () => {
    expect(leagueVisibleAt(winter, null)).toBe(false);
  });
});
