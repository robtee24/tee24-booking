import { LeagueConsole } from "../_console/LeagueConsole";

export const dynamic = "force-dynamic";

export default async function LeagueDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ week?: string; tab?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  return <LeagueConsole leagueId={id} week={sp.week ?? null} tab={sp.tab ?? null} />;
}
