import { notFound } from "next/navigation";
import { getCurrentAdmin, isFullAccess } from "@/lib/access";
import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { adminLeagueDetail, LeagueError, listLeagues } from "@/services/league.service";
import { listLeagueSubscribers } from "@/services/league-notify.service";
import { LeagueDetailClient } from "../[id]/LeagueDetailClient";
import { LeagueListClient } from "../LeagueListClient";

/** Which league the League tab opens on: the one that is running, else the newest. */
function pickLeague<T extends { id: string; status: string; createdAt: Date }>(leagues: T[]): T | null {
  const newest = (a: T, b: T) => b.createdAt.getTime() - a.createdAt.getTime();
  return (
    leagues.filter((l) => l.status === "ACTIVE").sort(newest)[0] ??
    leagues.filter((l) => l.status === "OPEN").sort(newest)[0] ??
    leagues.filter((l) => l.status === "DRAFT").sort(newest)[0] ??
    [...leagues].sort(newest)[0] ??
    null
  );
}

/**
 * The whole League tab. `/admin/league` opens the running league directly;
 * `/admin/league/[id]` opens a specific one. Both render the same console.
 */
export async function LeagueConsole({ leagueId, week, tab }: { leagueId: string | null; week: string | null; tab: string | null }) {
  const admin = await getCurrentAdmin();
  if (!admin) return null;
  const locationIds = isFullAccess(admin.role) ? null : admin.locations.map((l) => l.locationId);
  const [leagues, subscribers, locations] = await Promise.all([
    listLeagues(locationIds),
    listLeagueSubscribers(locationIds),
    getPrisma().location.findMany({ where: locationIds ? { id: { in: locationIds } } : {}, select: { id: true, name: true, slug: true, timezone: true }, orderBy: { name: "asc" } }),
  ]);

  // A league id in the address must be one this admin may see.
  const chosen = leagueId ? leagues.find((l) => l.id === leagueId) ?? null : pickLeague(leagues);
  if (leagueId && !chosen) notFound();

  if (!chosen) {
    return (
      <div className="space-y-6">
        <PageHeader title="League" description="One league for all Tee24 locations: weekly scores, entries, handicaps, teams, points and payouts. Members join from the app or kiosk and submit scores at the bay kiosk." />
        <LeagueListClient leagues={[]} locations={locations} subscribers={subscribers} />
      </div>
    );
  }

  let detail: Awaited<ReturnType<typeof adminLeagueDetail>>;
  try {
    detail = await adminLeagueDetail(chosen.id);
  } catch (e) {
    if (e instanceof LeagueError && e.status === 404) notFound();
    throw e;
  }
  return (
    <LeagueDetailClient
      detail={JSON.parse(JSON.stringify(detail))}
      initialWeekId={week}
      initialTab={tab}
      leagues={leagues.map((l) => ({ id: l.id, name: l.name, status: l.status }))}
      subscribers={subscribers}
      locations={locations}
    />
  );
}
