"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Badge, Card, CardHeader, formatMoney } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { ordinal, type Detail } from "./shared";

const VIEWS = [
  { id: "overall", label: "Overall points", blurb: "One leaderboard: straight + handicapped + team points. The top of this table qualifies for the League Championship." },
  { id: "straight", label: "Straight", blurb: "Gross scores, no handicap. Top 5 / 10 / 15 each week earn points." },
  { id: "handicapped", label: "Handicapped", blurb: "Gross minus the handicap in force that week. Handicaps start once the opening weeks have closed." },
  { id: "team", label: "Team", blurb: "Two-player teams drawn every week, best-ball match play against another team." },
] as const;
type View = (typeof VIEWS)[number]["id"];

/** 1, 1, 3 … ranking on a points column. */
function ranked<T>(rows: T[], points: (r: T) => number): (T & { place: number })[] {
  let place = 0;
  let prev: number | null = null;
  return rows.map((r, i) => {
    const p = points(r);
    if (prev === null || p !== prev) place = i + 1;
    prev = p;
    return { ...r, place };
  });
}

const avg = (a: number[]) => (a.length ? Math.round((a.reduce((s, n) => s + n, 0) / a.length) * 10) / 10 : null);

export function LeaguesPanel({ detail }: { detail: Detail }) {
  const [view, setView] = useState<View>("overall");
  const l = detail.league;
  const weekView = useMemo(() => new Map(detail.weeks.map((w) => [w.id, w])), [detail.weeks]);

  // player → week → score (rejected ones don't count)
  const cell = useMemo(() => {
    const m = new Map<string, Map<string, Detail["adminWeeks"][number]["scores"][number]>>();
    for (const w of detail.adminWeeks) for (const s of w.scores) if (s.status !== "REJECTED") m.set(s.playerId, (m.get(s.playerId) ?? new Map()).set(w.id, s));
    return m;
  }, [detail.adminWeeks]);
  // player → week → team result
  const teamCell = useMemo(() => {
    const m = new Map<string, Map<string, { partner: string | null; outcome: string; won: boolean | null; holesFor: number; holesAgainst: number }>>();
    for (const w of detail.weeks)
      for (const t of w.teams)
        for (const p of t.players) {
          const partner = t.players.find((x) => x.playerId !== p.playerId)?.name ?? null;
          m.set(p.playerId, (m.get(p.playerId) ?? new Map()).set(w.id, { partner, outcome: t.outcome, won: t.won, holesFor: t.holesFor, holesAgainst: t.holesAgainst }));
        }
    return m;
  }, [detail.weeks]);

  const rows = useMemo(() => {
    const base = detail.standings.map((s) => {
      const mine = [...(cell.get(s.playerId)?.values() ?? [])];
      const closed = mine.filter((x) => weekView.get(x.weekId)?.status === "FINAL");
      const teams = [...(teamCell.get(s.playerId)?.values() ?? [])];
      const nets = mine.filter((x) => x.net != null).map((x) => x.net as number);
      return {
        ...s,
        avgGross: avg(mine.map((x) => x.gross)),
        bestGross: mine.length ? Math.min(...mine.map((x) => x.gross)) : null,
        grossWins: closed.filter((x) => x.grossRank === 1).length,
        grossTop5: closed.filter((x) => x.grossRank != null && x.grossRank <= 5).length,
        netRounds: nets.length,
        avgNet: avg(nets),
        bestNet: nets.length ? Math.min(...nets) : null,
        netWins: closed.filter((x) => x.netRank === 1).length,
        teamW: teams.filter((t) => t.won === true).length,
        teamL: teams.filter((t) => t.won === false).length,
        teamT: teams.filter((t) => t.outcome === "TIE").length,
      };
    });
    const by = <K extends "grossPoints" | "netPoints" | "teamPoints">(k: K, tie: (a: (typeof base)[number], b: (typeof base)[number]) => number) => ranked([...base].sort((a, b) => b[k] - a[k] || tie(a, b) || a.name.localeCompare(b.name)), (r) => r[k]);
    return {
      overall: base.map((r) => ({ ...r, place: r.rank })),
      straight: by("grossPoints", (a, b) => (a.avgGross ?? 999) - (b.avgGross ?? 999)),
      handicapped: by("netPoints", (a, b) => (a.avgNet ?? 999) - (b.avgNet ?? 999)),
      team: by("teamPoints", (a, b) => b.teamW - a.teamW),
    };
  }, [detail.standings, cell, teamCell, weekView]);

  const name = (r: { playerId: string; name: string; isMinor: boolean }) => (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Link href={adminRoutes.leaguePlayer(l.id, r.playerId)} className="font-medium hover:underline">{r.name}</Link>
      {r.isMinor ? <Badge size="sm" tone="info">U18</Badge> : null}
    </span>
  );
  const th = "px-3 py-2 uppercase tracking-wide";
  const thr = `${th} text-right`;
  const td = "px-3 py-2 text-right tabular-nums";
  const empty = detail.standings.length === 0;
  const blurb = VIEWS.find((v) => v.id === view)!.blurb;
  const playedWeeks = detail.weeks.filter((w) => w.status !== "UPCOMING" || detail.adminWeeks.find((a) => a.id === w.id)?.scores.length);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {VIEWS.map((v) => (
          <button key={v.id} onClick={() => setView(v.id)} className={`rounded-apple-pill border px-3 py-1.5 text-apple-sm ${view === v.id ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border bg-white text-apple-text-secondary"}`}>
            {v.label}
          </button>
        ))}
      </div>
      <p className="text-apple-sm text-apple-text-secondary">{blurb} Every round counts in all three leagues, whether it was played for money or for free.</p>

      <Card padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-apple-sm">
            <thead className="bg-apple-fill-secondary text-left text-apple-xs text-apple-text-tertiary">
              {view === "overall" ? (
                <tr><th className={th}>#</th><th className={th}>Player</th><th className={thr}>Points</th><th className={thr}>Straight</th><th className={thr}>Hcp&apos;d</th><th className={thr}>Team</th><th className={thr}>Rounds</th><th className={thr}>Hcp</th><th className={thr}>Money / free</th><th className={thr}>Winnings</th><th className={th}>Championship</th></tr>
              ) : view === "straight" ? (
                <tr><th className={th}>#</th><th className={th}>Player</th><th className={thr}>Straight pts</th><th className={thr}>Rounds</th><th className={thr}>Avg</th><th className={thr}>Best</th><th className={thr}>Weeks won</th><th className={thr}>Top 5</th></tr>
              ) : view === "handicapped" ? (
                <tr><th className={th}>#</th><th className={th}>Player</th><th className={thr}>Hcp&apos;d pts</th><th className={thr}>Handicap</th><th className={thr}>Net rounds</th><th className={thr}>Avg net</th><th className={thr}>Best net</th><th className={thr}>Weeks won</th></tr>
              ) : (
                <tr><th className={th}>#</th><th className={th}>Player</th><th className={thr}>Team pts</th><th className={thr}>Won</th><th className={thr}>Lost</th><th className={thr}>Tied</th></tr>
              )}
            </thead>
            <tbody className="divide-y divide-apple-divider">
              {empty ? <tr><td colSpan={11} className="px-4 py-6 text-center text-apple-text-secondary">No players yet.</td></tr> : null}
              {view === "overall"
                ? rows.overall.map((r) => (
                    <tr key={r.playerId} className={r.championshipQualified ? "bg-apple-green/5" : ""}>
                      <td className="px-3 py-2 tabular-nums">{r.place}</td>
                      <td className="px-3 py-2">{name(r)}</td>
                      <td className={`${td} font-semibold`}>{r.points}</td>
                      <td className={td}>{r.grossPoints}</td>
                      <td className={td}>{r.netPoints}</td>
                      <td className={td}>{r.teamPoints}</td>
                      <td className={td}>{r.rounds}</td>
                      <td className={td}>{r.handicap ?? "—"}</td>
                      <td className={td}>{r.buyIns} / {r.freeRounds}</td>
                      <td className={`${td} text-apple-green`}>{formatMoney(r.earningsCents)}</td>
                      <td className="px-3 py-2">
                        {r.championshipQualified ? (
                          r.championshipPotEligible ? <Badge size="sm" tone="success">Qualified · pot</Badge> : <Badge size="sm" tone="warn">{r.isMinor || !r.winningsEligible ? "Qualified · no money" : "Qualified · no pot (free only)"}</Badge>
                        ) : <span className="text-apple-text-tertiary">—</span>}
                      </td>
                    </tr>
                  ))
                : view === "straight"
                  ? rows.straight.map((r) => (
                      <tr key={r.playerId}>
                        <td className="px-3 py-2 tabular-nums">{r.place}</td><td className="px-3 py-2">{name(r)}</td>
                        <td className={`${td} font-semibold`}>{r.grossPoints}</td><td className={td}>{r.rounds}</td><td className={td}>{r.avgGross ?? "—"}</td><td className={td}>{r.bestGross ?? "—"}</td><td className={td}>{r.grossWins}</td><td className={td}>{r.grossTop5}</td>
                      </tr>
                    ))
                  : view === "handicapped"
                    ? rows.handicapped.map((r) => (
                        <tr key={r.playerId}>
                          <td className="px-3 py-2 tabular-nums">{r.place}</td><td className="px-3 py-2">{name(r)}</td>
                          <td className={`${td} font-semibold`}>{r.netPoints}</td><td className={td}>{r.handicap ?? "—"}</td><td className={td}>{r.netRounds}</td><td className={td}>{r.avgNet ?? "—"}</td><td className={td}>{r.bestNet ?? "—"}</td><td className={td}>{r.netWins}</td>
                        </tr>
                      ))
                    : rows.team.map((r) => (
                        <tr key={r.playerId}>
                          <td className="px-3 py-2 tabular-nums">{r.place}</td><td className="px-3 py-2">{name(r)}</td>
                          <td className={`${td} font-semibold`}>{r.teamPoints}</td><td className={td}>{r.teamW}</td><td className={td}>{r.teamL}</td><td className={td}>{r.teamT}</td>
                        </tr>
                      ))}
            </tbody>
          </table>
        </div>
      </Card>
      {view === "overall" ? (
        <p className="text-apple-xs text-apple-text-tertiary">
          Green rows are in the top {l.championshipTopPct}% and qualify for the League Championship. &quot;Money / free&quot; counts closed weeks. Free players can qualify, but only players who bought in at least once this season can be paid from the championship pot.
        </p>
      ) : null}

      {view !== "overall" && playedWeeks.length > 0 && !empty ? (
        <Card padded={false}>
          <div className="p-4 pb-2">
            <CardHeader
              title="Week by week"
              subtitle={view === "straight" ? "Gross score, with the place for the week underneath." : view === "handicapped" ? "Net score, with the handicap used and the place underneath." : "Result of the team match, with the partner underneath."}
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-apple-sm">
              <thead className="bg-apple-fill-secondary text-apple-xs text-apple-text-tertiary">
                <tr>
                  <th className="sticky left-0 z-10 bg-apple-fill-secondary px-3 py-2 text-left uppercase tracking-wide">Player</th>
                  {playedWeeks.map((w) => (
                    <th key={w.id} className="px-2 py-2 text-center font-medium" title={w.courseName ?? undefined}>
                      Wk {w.weekNumber}
                      <div className="text-[9px] font-normal normal-case">{w.status === "FINAL" ? "final" : w.status === "OPEN" ? "open" : w.status === "CLOSED" ? "closing" : "ahead"}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-apple-divider">
                {rows[view].map((r) => (
                  <tr key={r.playerId}>
                    <td className="sticky left-0 z-10 whitespace-nowrap bg-white px-3 py-2">{name(r)}</td>
                    {playedWeeks.map((w) => {
                      const s = cell.get(r.playerId)?.get(w.id);
                      const t = teamCell.get(r.playerId)?.get(w.id);
                      const provisional = w.status !== "FINAL";
                      if (view === "team") {
                        const letter = !t ? "" : t.outcome === "BYE" ? "Bye" : t.outcome === "TIE" ? "T" : t.won === true ? "W" : t.won === false ? "L" : "·";
                        return (
                          <td key={w.id} className="px-2 py-1.5 text-center tabular-nums">
                            {t ? (
                              <>
                                <div className={`font-semibold ${t.won === true ? "text-apple-green" : t.won === false ? "text-apple-red" : "text-apple-text-secondary"}`}>{letter}{t.won != null || t.outcome === "TIE" ? ` ${t.holesFor}–${t.holesAgainst}` : ""}</div>
                                <div className="max-w-[90px] truncate text-[10px] text-apple-text-tertiary">{t.partner ? `w/ ${t.partner}` : "solo"}</div>
                              </>
                            ) : <span className="text-apple-text-tertiary">·</span>}
                          </td>
                        );
                      }
                      const value = view === "straight" ? s?.gross ?? null : s?.net ?? null;
                      const place = view === "straight" ? s?.grossRank : s?.netRank;
                      return (
                        <td key={w.id} className="px-2 py-1.5 text-center tabular-nums">
                          {s && value != null ? (
                            <>
                              <div className={`font-semibold ${provisional ? "italic text-apple-text-secondary" : place === 1 ? "text-apple-green" : ""}`}>{value}</div>
                              <div className="text-[10px] text-apple-text-tertiary">{view === "handicapped" && s.handicap != null ? `hcp ${s.handicap} · ` : ""}{provisional ? "hidden" : ordinal(place)}</div>
                            </>
                          ) : s ? <span className="text-[10px] text-apple-text-tertiary" title="Played, but no handicap applied yet">no hcp</span> : <span className="text-apple-text-tertiary">·</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
