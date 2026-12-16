"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Badge, Button, Card, Input, Modal, Select, formatMoney } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { SortTh, csvHref, fmtDay, post, type AdminPlayer, type Detail, type Run } from "./shared";

type SortKey = "rank" | "name" | "points" | "rounds" | "avg" | "best" | "hcp" | "won" | "joined";

export function PlayersPanel({ detail, busy, run }: { detail: Detail; busy: string | null; run: Run }) {
  const router = useRouter();
  const l = detail.league;
  const [q, setQ] = useState("");
  const [show, setShow] = useState("active");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "rank", dir: 1 });
  const [addOpen, setAddOpen] = useState(false);
  const [memberQ, setMemberQ] = useState("");
  const [results, setResults] = useState<{ id: string; firstName: string; lastName: string; phone: string | null }[]>([]);
  const [searched, setSearched] = useState(false);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const digits = needle.replace(/\D/g, "");
    const list = detail.players.filter((p) => {
      if (show === "active" && !p.active) return false;
      if (show === "inactive" && p.active) return false;
      if (show === "played" && p.stats.rounds === 0) return false;
      if (show === "notplayed" && p.stats.rounds > 0) return false;
      if (show === "u18" && !p.isMinor) return false;
      if (!needle) return true;
      return p.name.toLowerCase().includes(needle) || `${p.member.firstName} ${p.member.lastName}`.toLowerCase().includes(needle) || (p.member.email ?? "").toLowerCase().includes(needle) || (digits.length >= 3 && (p.member.phone ?? "").replace(/\D/g, "").includes(digits));
    });
    const big = 99999;
    const val = (p: AdminPlayer): number | string =>
      sort.key === "rank" ? p.stats.rank ?? big
      : sort.key === "name" ? p.name.toLowerCase()
      : sort.key === "points" ? -p.stats.points
      : sort.key === "rounds" ? -p.stats.rounds
      : sort.key === "avg" ? p.stats.avgGross ?? big
      : sort.key === "best" ? p.stats.bestGross ?? big
      : sort.key === "hcp" ? p.stats.handicap ?? big
      : sort.key === "won" ? -p.stats.wonCents
      : new Date(p.joinedAt).getTime();
    return list.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y;
      return c * sort.dir || a.name.localeCompare(b.name);
    });
  }, [detail.players, q, show, sort]);

  async function search() {
    try {
      const j = await post({ action: "search-members", leagueId: l.id, q: memberQ });
      setResults(Array.isArray(j.members) ? j.members : []);
    } catch {
      setResults([]);
    }
    setSearched(true);
  }

  const csv = csvHref([
    ["Rank", "Player", "Member", "Phone", "Email", "Points", "Straight pts", "Handicapped pts", "Team pts", "Rounds", "Avg gross", "Best gross", "Handicap", "Weeks for money", "Weeks for free", "Buy-ins paid", "Winnings", "Paid out", "Forfeited", "Under 18", "Active", "Joined"],
    ...rows.map((p) => [p.stats.rank ?? "", p.name, `${p.member.firstName} ${p.member.lastName}`, p.member.phone ?? "", p.member.email ?? "", p.stats.points, p.stats.grossPoints, p.stats.netPoints, p.stats.teamPoints, p.stats.rounds, p.stats.avgGross ?? "", p.stats.bestGross ?? "", p.stats.handicap ?? "", p.stats.buyIns, p.stats.freeRounds, (p.stats.buyInCents / 100).toFixed(2), (p.stats.wonCents / 100).toFixed(2), (p.stats.paidOutCents / 100).toFixed(2), (p.stats.forfeitedCents / 100).toFixed(2), p.isMinor ? "yes" : "no", p.active ? "yes" : "no", p.joinedAt.slice(0, 10)]),
  ]);
  const td = "px-3 py-2 text-right tabular-nums";
  const inLeague = new Set(detail.players.filter((p) => p.active).map((p) => p.memberId));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-64"><Input label="Search" placeholder="Name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="w-48">
          <Select label="Show" value={show} onChange={(e) => setShow(e.target.value)}>
            <option value="active">Active players</option>
            <option value="played">Have played a round</option>
            <option value="notplayed">Joined, no round yet</option>
            <option value="u18">Under 18</option>
            <option value="inactive">Deactivated</option>
            <option value="all">Everyone</option>
          </Select>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {rows.length ? <a className="text-apple-sm font-medium text-apple-blue" href={csv} download="league-players.csv">Export CSV</a> : null}
          <Button variant="secondary" onClick={() => setAddOpen(true)}>Add member</Button>
        </div>
      </div>
      <div className="text-apple-sm text-apple-text-secondary">{rows.length} player{rows.length === 1 ? "" : "s"} · click a player for every round and stat</div>

      <Card padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-apple-sm">
            <thead className="bg-apple-fill-secondary text-left text-apple-xs text-apple-text-tertiary">
              <tr>
                <SortTh k="rank" sort={sort} setSort={setSort}>#</SortTh>
                <SortTh k="name" sort={sort} setSort={setSort}>Player</SortTh>
                <SortTh k="points" sort={sort} setSort={setSort} right>Points</SortTh>
                <SortTh k="rounds" sort={sort} setSort={setSort} right>Rounds</SortTh>
                <SortTh k="avg" sort={sort} setSort={setSort} right>Avg</SortTh>
                <SortTh k="best" sort={sort} setSort={setSort} right>Best</SortTh>
                <SortTh k="hcp" sort={sort} setSort={setSort} right>Hcp</SortTh>
                <th className="px-3 py-2 text-right uppercase tracking-wide">Money / free</th>
                <SortTh k="won" sort={sort} setSort={setSort} right>Winnings</SortTh>
                <th className="px-3 py-2 uppercase tracking-wide">Flags</th>
                <SortTh k="joined" sort={sort} setSort={setSort}>Joined</SortTh>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-apple-divider">
              {rows.length === 0 ? <tr><td colSpan={12} className="px-4 py-6 text-center text-apple-text-secondary">{detail.players.length === 0 ? "Nobody has joined yet." : "No players match."}</td></tr> : null}
              {rows.map((p) => (
                <tr key={p.id} className={`cursor-pointer hover:bg-apple-fill-secondary ${p.active ? "" : "opacity-50"}`} onClick={() => router.push(adminRoutes.leaguePlayer(l.id, p.id))}>
                  <td className="px-3 py-2 tabular-nums text-apple-text-secondary">{p.stats.rank ?? "—"}</td>
                  <td className="px-3 py-2">
                    <Link href={adminRoutes.leaguePlayer(l.id, p.id)} className="font-medium text-apple-text hover:underline" onClick={(e) => e.stopPropagation()}>{p.name}</Link>
                    <div className="text-apple-xs text-apple-text-tertiary">
                      {p.displayName && p.displayName !== `${p.member.firstName} ${p.member.lastName}` ? `${p.member.firstName} ${p.member.lastName} · ` : ""}
                      {p.member.phone ?? p.member.email ?? ""}
                    </div>
                  </td>
                  <td className={`${td} font-semibold`}>{p.stats.points}</td>
                  <td className={td}>{p.stats.rounds}</td>
                  <td className={td}>{p.stats.avgGross ?? "—"}</td>
                  <td className={td}>{p.stats.bestGross ?? "—"}</td>
                  <td className={td}>{p.stats.handicap ?? "—"}</td>
                  <td className={td}>{p.stats.buyIns} / {p.stats.freeRounds}</td>
                  <td className={`${td} ${p.stats.wonCents > 0 ? "text-apple-green" : "text-apple-text-tertiary"}`}>
                    {formatMoney(p.stats.wonCents)}
                    {p.stats.wonCents - p.stats.paidOutCents > 0 ? <div className="text-[10px] text-apple-orange">{formatMoney(p.stats.wonCents - p.stats.paidOutCents)} to pay</div> : null}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {p.stats.championshipQualified ? p.championshipPotEligible ? <Badge size="sm" tone="success">Champ</Badge> : <Badge size="sm" tone="warn">Champ · no pot</Badge> : null}
                      {p.isMinor ? <Badge size="sm" tone="info">Under 18</Badge> : null}
                      {!p.winningsEligible && !p.isMinor ? <Badge size="sm" tone="warn">No $</Badge> : null}
                      {p.stats.forfeitedCents > 0 ? <Badge size="sm" tone="danger">Forfeited</Badge> : null}
                      {!p.active ? <Badge size="sm" tone="muted">Inactive</Badge> : null}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-apple-xs text-apple-text-secondary">{fmtDay(p.joinedAt, detail.league.location.timezone)}<div className="text-apple-text-tertiary">{p.joinedVia.toLowerCase()}</div></td>
                  <td className="px-3 py-2 text-right text-apple-text-tertiary">›</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-apple-xs text-apple-text-tertiary">Rounds, average and best include this week&apos;s scores that players can&apos;t see yet. Points and rank update when a week closes.</p>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add member to league" description="Members can also join themselves from the app or the bay kiosk.">
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input placeholder="Name, phone or email" value={memberQ} onChange={(e) => setMemberQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void search()} />
            <Button variant="secondary" onClick={search}>Search</Button>
          </div>
          <div className="divide-y divide-apple-divider">
            {results.map((m) => (
              <div key={m.id} className="flex items-center justify-between py-2 text-apple-sm">
                <span>{m.firstName} {m.lastName} <span className="text-apple-text-tertiary">{m.phone ?? ""}</span></span>
                {inLeague.has(m.id) ? <Badge size="sm" tone="muted">In the league</Badge> : <Button size="sm" loading={busy === `add-${m.id}`} onClick={async () => { const r = await run(`add-${m.id}`, { action: "add-player", leagueId: l.id, memberId: m.id }, "Added to the league"); if (r) setAddOpen(false); }}>Add</Button>}
              </div>
            ))}
            {results.length === 0 ? <div className="py-2 text-apple-xs text-apple-text-tertiary">{searched ? "No members found." : "Search for a member to add."}</div> : null}
          </div>
        </div>
      </Modal>
    </div>
  );
}
