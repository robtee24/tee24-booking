import { LeagueConsole } from "./_console/LeagueConsole";

export const dynamic = "force-dynamic";

/** The League tab: opens straight into the running league's console. */
export default async function LeagueAdminPage({ searchParams }: { searchParams: Promise<{ league?: string; week?: string; tab?: string }> }) {
  const sp = await searchParams;
  return <LeagueConsole leagueId={sp.league ?? null} week={sp.week ?? null} tab={sp.tab ?? null} />;
}
