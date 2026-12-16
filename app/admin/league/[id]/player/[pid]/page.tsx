import { notFound } from "next/navigation";
import { getCurrentAdmin, isFullAccess } from "@/lib/access";
import { getPrisma } from "@/lib/db";
import { adminPlayerDetail, LeagueError, leagueScopeForLocations } from "@/services/league.service";
import { PlayerDetailClient } from "./PlayerDetailClient";

export const dynamic = "force-dynamic";

/** League tab → a player: every round, stat, entry and payout, with the edit controls. */
export default async function LeaguePlayerPage({ params }: { params: Promise<{ id: string; pid: string }> }) {
  const { id, pid } = await params;
  const admin = await getCurrentAdmin();
  if (!admin) return null;
  const scope = isFullAccess(admin.role) ? {} : await leagueScopeForLocations(admin.locations.map((l) => l.locationId));
  const league = await getPrisma().league.findFirst({ where: { id, ...scope }, select: { id: true } });
  if (!league) notFound();
  let detail: Awaited<ReturnType<typeof adminPlayerDetail>>;
  try {
    detail = await adminPlayerDetail(id, pid);
  } catch (e) {
    if (e instanceof LeagueError && e.status === 404) notFound();
    throw e;
  }
  return <PlayerDetailClient detail={JSON.parse(JSON.stringify(detail))} />;
}
