"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card, Input, Modal, Select, formatMoney } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { ScoreModal, type ScoreModalState } from "./ScoreModal";
import { HoleGrid, SortTh, csvHref, entryLabel, entryShort, entryTone, fmt, inTheMoney, ordinal, playedFree, type AdminEntry, type AdminScore, type Detail, type Run } from "./shared";

type SortKey = "week" | "player" | "gross" | "net" | "submitted" | "points";

/** What changing an entry between money and free will do, in words, before staff confirm it. */
export function entryPlayConfirm(name: string, weekNumber: number, entry: Pick<AdminEntry, "status" | "feeCents">, to: "MONEY" | "FREE", feeCents: number, final: boolean): string {
  const lines =
    to === "FREE"
      ? [
          `Change ${name}'s week ${weekNumber} to PLAY FOR FREE?`,
          "",
          entry.status === "PAID" && entry.feeCents > 0 ? `• The ${formatMoney(entry.feeCents)} buy-in is refunded to their card now.` : "• Nothing was charged, so nothing is refunded.",
          "• They keep their score and points but can't win money for this week.",
        ]
      : [
          `Change ${name}'s week ${weekNumber} to PLAY FOR MONEY?`,
          "",
          `• ${formatMoney(feeCents)} is charged to their card on file now.`,
          "• If the card is declined, nothing changes.",
        ];
  if (final) lines.push("• This week is closed: its winnings are worked out again.");
  return lines.join("\n");
}

export function ScoresPanel({ detail, busy, run }: { detail: Detail; busy: string | null; run: Run }) {
  const l = detail.league;
  const [weekFilter, setWeekFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [playFilter, setPlayFilter] = useState("all");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "week", dir: -1 });
  const [openId, setOpenId] = useState<string | null>(null);
  const [modal, setModal] = useState<ScoreModalState | null>(null);
  const [imageId, setImageId] = useState<string | null>(null);

  const weekById = useMemo(() => new Map(detail.weeks.map((w) => [w.id, w])), [detail.weeks]);
  const all = useMemo(() => detail.adminWeeks.flatMap((w) => w.scores), [detail.adminWeeks]);
  const entryOf = (s: AdminScore) => detail.adminWeeks.find((w) => w.id === s.weekId)?.entries.find((e) => e.playerId === s.playerId) ?? null;
  const taken = useMemo(() => new Set(all.map((s) => `${s.weekId}|${s.playerId}`)), [all]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = all.filter((s) => {
      if (weekFilter !== "all" && s.weekId !== weekFilter) return false;
      if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (playFilter === "money" && !inTheMoney(s.entryStatus, s.isMinor)) return false;
      if (playFilter === "free" && !playedFree(s.entryStatus, s.isMinor)) return false;
      if (playFilter === "problem" && !(s.entryStatus === "FAILED" || s.entryStatus === "PENDING" || s.entryStatus == null)) return false;
      if (needle && !s.name.toLowerCase().includes(needle)) return false;
      return true;
    });
    const big = 9999;
    const val = (s: AdminScore): number | string =>
      sort.key === "week" ? s.weekNumber : sort.key === "player" ? s.name.toLowerCase() : sort.key === "gross" ? s.gross : sort.key === "net" ? s.net ?? big : sort.key === "points" ? s.points : new Date(s.submittedAt).getTime();
    return list.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y;
      return c * sort.dir || a.weekNumber - b.weekNumber || a.gross - b.gross || a.name.localeCompare(b.name);
    });
  }, [all, weekFilter, statusFilter, playFilter, q, sort]);

  const counted = rows.filter((s) => s.status !== "REJECTED");
  const avg = counted.length ? Math.round((counted.reduce((a, s) => a + s.gross, 0) / counted.length) * 10) / 10 : null;
  const low = counted.length ? Math.min(...counted.map((s) => s.gross)) : null;
  const csv = csvHref([
    ["Week", "Course", "Player", "Out", "In", "Gross", "Handicap", "Net", "Straight rank", "Handicapped rank", "Points", "Playing", "Winnings", "Source", "Submitted", "Status", ...Array.from({ length: 18 }, (_, i) => `H${i + 1}`)],
    ...rows.map((s) => [s.weekNumber, weekById.get(s.weekId)?.courseName ?? "", s.name, s.front9, s.back9, s.gross, s.handicap ?? "", s.net ?? "", s.grossRank ?? "", s.netRank ?? "", s.points, entryShort(s.entryStatus, s.isMinor), (s.payoutCents / 100).toFixed(2), s.source, s.submittedAt, s.status, ...s.holes]),
  ]);

  async function changePlay(s: AdminScore, entry: AdminEntry, to: "MONEY" | "FREE") {
    const final = weekById.get(s.weekId)?.status === "FINAL";
    if (!confirm(entryPlayConfirm(s.name, s.weekNumber, entry, to, l.weeklyFeeCents, final))) return;
    await run(`play-${entry.id}`, { action: "entry-play", entryId: entry.id, play: to }, (j) => {
      const refunded = Number(j.refundedCents) || 0;
      const charged = Number(j.chargedCents) || 0;
      return to === "FREE" ? `${s.name} now plays week ${s.weekNumber} for free${refunded ? ` · ${formatMoney(refunded)} refunded` : ""}` : `${s.name} now plays week ${s.weekNumber} for money${charged ? ` · ${formatMoney(charged)} charged` : ""}`;
    });
  }

  return (
    <div className="space-y-4">
      {detail.pendingCards.length ? (
        <Card className="border border-apple-orange/40">
          <div className="text-apple-base font-semibold">
            {detail.pendingCards.length} scorecard{detail.pendingCards.length === 1 ? "" : "s"} waiting to be entered
          </div>
          <p className="mt-1 text-apple-sm text-apple-text-secondary">
            The bay could not read these scores, so it saved the screenshot instead of turning the card away. Enter each score from its screenshot. Nothing has been charged; the buy-in is charged when you save. A week with a scorecard waiting here does not close.
          </p>
          <div className="mt-3 divide-y divide-apple-divider">
            {detail.pendingCards.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5 text-apple-sm">
                <div className="min-w-[220px] flex-1">
                  <div className="font-medium">
                    {c.name}
                    {c.cardName && c.cardName.toLowerCase() !== c.name.toLowerCase() ? <span className="font-normal text-apple-text-secondary"> · on the card as “{c.cardName}”</span> : null}
                  </div>
                  <div className="text-apple-xs text-apple-text-tertiary">
                    Week {c.weekNumber}{c.courseName ? ` · ${c.courseName}` : ""} · submitted {fmt(c.submittedAt, detail.league.location.timezone)}
                    {c.reason ? ` · ${c.reason}` : ""}
                  </div>
                </div>
                <Badge size="sm" tone={c.isMinor || c.play === "FREE" ? "info" : "success"}>{c.isMinor ? "Under 18" : c.play === "FREE" ? "Chose free" : "Chose money"}</Badge>
                <div className="flex items-center gap-2">
                  {c.imageId ? <Button size="sm" variant="ghost" onClick={() => setImageId(c.imageId)}>Screenshot</Button> : null}
                  <Button size="sm" disabled={c.weekFinal} onClick={() => setModal({ mode: "enter", weekId: c.weekId, playerId: c.playerId, play: c.play, imageId: c.imageId })}>Enter score</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busy === `dismiss-${c.id}`}
                    onClick={() => {
                      if (confirm(`Dismiss ${c.name}'s week ${c.weekNumber} scorecard without a score?\n\nNothing was charged. They will have no score for the week unless they submit again or you enter one.`)) void run(`dismiss-${c.id}`, { action: "dismiss-pending", cardId: c.id }, "Scorecard dismissed");
                    }}
                  >
                    Dismiss
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-56">
          <Select label="Week" value={weekFilter} onChange={(e) => setWeekFilter(e.target.value)}>
            <option value="all">All weeks</option>
            {detail.weeks.map((w) => <option key={w.id} value={w.id}>Week {w.weekNumber}{w.courseName ? ` · ${w.courseName}` : ""}</option>)}
          </Select>
        </div>
        <div className="w-44">
          <Select label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All</option>
            <option value="SUBMITTED">Submitted (hidden until the deadline)</option>
            <option value="ACCEPTED">Accepted</option>
            <option value="REJECTED">Rejected</option>
          </Select>
        </div>
        <div className="w-44">
          <Select label="Playing" value={playFilter} onChange={(e) => setPlayFilter(e.target.value)}>
            <option value="all">Money and free</option>
            <option value="money">For money</option>
            <option value="free">For free</option>
            <option value="problem">Buy-in not settled</option>
          </Select>
        </div>
        <div className="w-52"><Input label="Player" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="ml-auto flex items-center gap-3">
          {rows.length ? <a className="text-apple-sm font-medium text-apple-blue" href={csv} download="league-scores.csv">Export CSV</a> : null}
          <Button variant="secondary" onClick={() => setModal({ mode: "enter", weekId: weekFilter === "all" ? null : weekFilter, playerId: null })}>Enter score</Button>
        </div>
      </div>

      <div className="text-apple-sm text-apple-text-secondary">
        {rows.length} score{rows.length === 1 ? "" : "s"}
        {avg != null ? <> · average <b className="text-apple-text">{avg}</b> · low <b className="text-apple-text">{low}</b></> : null}
        {all.length !== rows.length ? <> · {all.length} in the season</> : null}
      </div>

      <Card padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-apple-sm">
            <thead className="bg-apple-fill-secondary text-left text-apple-xs text-apple-text-tertiary">
              <tr>
                <SortTh k="week" sort={sort} setSort={setSort}>Week</SortTh>
                <SortTh k="player" sort={sort} setSort={setSort}>Player</SortTh>
                <th className="px-3 py-2 text-right uppercase tracking-wide">Out</th>
                <th className="px-3 py-2 text-right uppercase tracking-wide">In</th>
                <SortTh k="gross" sort={sort} setSort={setSort} right>Gross</SortTh>
                <th className="px-3 py-2 text-right uppercase tracking-wide">Hcp</th>
                <SortTh k="net" sort={sort} setSort={setSort} right>Net</SortTh>
                <th className="px-3 py-2 text-right uppercase tracking-wide">Straight</th>
                <th className="px-3 py-2 text-right uppercase tracking-wide">Hcp&apos;d</th>
                <SortTh k="points" sort={sort} setSort={setSort} right>Pts</SortTh>
                <th className="px-3 py-2 uppercase tracking-wide">Playing</th>
                <SortTh k="submitted" sort={sort} setSort={setSort}>Submitted</SortTh>
                <th className="px-3 py-2 uppercase tracking-wide">Status</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-apple-divider">
              {rows.length === 0 ? (
                <tr><td colSpan={14} className="px-4 py-6 text-center text-apple-text-secondary">{all.length === 0 ? "No scores have been submitted yet." : "No scores match these filters."}</td></tr>
              ) : null}
              {rows.map((s) => {
                const wk = weekById.get(s.weekId);
                const entry = entryOf(s);
                const open = openId === s.id;
                const chk = (s.ocrSettings as { check?: { soft?: string[] } } | null)?.check;
                const hidden = wk ? !wk.revealed : false;
                return (
                  <Fragment key={s.id}>
                    <tr className={`cursor-pointer hover:bg-apple-fill-secondary ${s.status === "REJECTED" ? "opacity-60" : ""}`} onClick={() => setOpenId(open ? null : s.id)}>
                      <td className="px-3 py-2">
                        <div className="font-medium">Wk {s.weekNumber}</div>
                        <div className="max-w-[150px] truncate text-apple-xs text-apple-text-tertiary">{wk?.courseName ?? ""}</div>
                      </td>
                      <td className="px-3 py-2">
                        <Link href={adminRoutes.leaguePlayer(l.id, s.playerId)} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{s.name}</Link>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-apple-text-secondary">{s.front9}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-apple-text-secondary">{s.back9}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{s.gross}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-apple-text-secondary">{s.handicap ?? "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.net ?? "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{ordinal(s.grossRank)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{ordinal(s.netRank)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{wk?.status === "FINAL" ? s.points : "—"}</td>
                      <td className="px-3 py-2">{s.entryStatus ? <Badge size="sm" tone={entryTone(s.entryStatus, s.isMinor)}>{entryShort(s.entryStatus, s.isMinor)}</Badge> : <span className="text-apple-text-tertiary">—</span>}</td>
                      <td className="px-3 py-2 text-apple-xs text-apple-text-secondary">{fmt(s.submittedAt, detail.league.location.timezone)}<div className="text-apple-text-tertiary">{s.source.toLowerCase()}</div></td>
                      <td className="px-3 py-2">
                        <Badge size="sm" tone={s.status === "ACCEPTED" ? "success" : s.status === "REJECTED" ? "danger" : "info"}>{s.status === "SUBMITTED" ? "HIDDEN" : s.status}</Badge>
                      </td>
                      <td className="px-3 py-2 text-right text-apple-text-tertiary">{open ? "▾" : "▸"}</td>
                    </tr>
                    {open ? (
                      <tr className="bg-apple-fill-secondary/60">
                        <td colSpan={14} className="px-4 py-3">
                          <div className="space-y-3">
                            <HoleGrid holes={s.holes} par={s.par} />
                            {hidden ? <div className="text-apple-xs text-apple-text-tertiary">Players can&apos;t see this score until the week closes ({wk?.deadlineLabel}).</div> : null}
                            {chk?.soft?.length ? <div className="text-apple-xs text-apple-orange">{chk.soft.join(" ")}</div> : null}
                            {s.rejectReason ? <div className="text-apple-xs text-apple-red">Rejected: {s.rejectReason}</div> : null}
                            {s.payoutCents > 0 ? <div className="text-apple-xs text-apple-green">Won {formatMoney(s.payoutCents)} this week.</div> : null}
                            <div className="flex flex-wrap items-center gap-2">
                              <Button size="sm" variant="secondary" onClick={() => setModal({ mode: "edit", scoreId: s.id, playerName: s.name, weekNumber: s.weekNumber, holes: s.holes, par: s.par, final: wk?.status === "FINAL" })}>Correct score</Button>
                              {s.imageId ? <Button size="sm" variant="ghost" onClick={() => setImageId(s.imageId)}>Scorecard picture</Button> : null}
                              {s.status !== "REJECTED" ? (
                                <Button size="sm" variant="danger" loading={busy === `rej-${s.id}`} onClick={() => { const r = prompt("Reason for rejecting this score? The player can then submit again."); if (r != null) void run(`rej-${s.id}`, { action: "review-score", scoreId: s.id, status: "REJECTED", rejectReason: r }, "Score rejected"); }}>Reject</Button>
                              ) : (
                                <Button size="sm" variant="secondary" loading={busy === `acc-${s.id}`} onClick={() => run(`acc-${s.id}`, { action: "review-score", scoreId: s.id, status: "ACCEPTED" }, "Score accepted")}>Accept again</Button>
                              )}
                              <span className="mx-1 h-4 w-px bg-apple-border" />
                              {entry ? (
                                <>
                                  <Badge size="sm" tone={entryTone(entry.status, s.isMinor)}>{entryLabel(entry.status, s.isMinor)}</Badge>
                                  {entry.failureReason ? <span className="text-apple-xs text-apple-red">{entry.failureReason}</span> : null}
                                  {entry.invoiceId ? <Link href={adminRoutes.loc.billing.invoiceDetail(l.location.slug, entry.invoiceId)} className="text-apple-xs text-apple-blue hover:underline">Invoice</Link> : null}
                                  {s.isMinor ? null : entry.status === "PAID" || entry.status === "WAIVED" ? (
                                    <Button size="sm" variant="ghost" loading={busy === `play-${entry.id}`} onClick={() => changePlay(s, entry, "FREE")}>{entry.status === "PAID" && entry.feeCents > 0 ? `Change to free · refund ${formatMoney(entry.feeCents)}` : "Change to free"}</Button>
                                  ) : entry.status === "FREE" || entry.status === "FAILED" ? (
                                    <>
                                      <Button size="sm" variant="ghost" loading={busy === `play-${entry.id}`} onClick={() => changePlay(s, entry, "MONEY")}>Change to money · charge {formatMoney(l.weeklyFeeCents)}</Button>
                                      {entry.status === "FAILED" ? <Button size="sm" variant="ghost" loading={busy === `play-${entry.id}`} onClick={() => changePlay(s, entry, "FREE")}>Change to free</Button> : null}
                                      {entry.status === "FAILED" ? <Button size="sm" variant="ghost" loading={busy === `waive-${entry.id}`} onClick={() => run(`waive-${entry.id}`, { action: "entry-waive", entryId: entry.id }, "Buy-in waived · in the money")}>Waive buy-in</Button> : null}
                                    </>
                                  ) : null}
                                </>
                              ) : (
                                <span className="text-apple-xs text-apple-text-tertiary">No entry on record for this score.</span>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-apple-xs text-apple-text-tertiary">
        Click a score for the hole-by-hole card and its actions. Straight and handicapped places and points appear once the week closes. Correcting a score in a closed week recomputes that week.
      </p>

      <ScoreModal
        state={modal}
        onClose={() => setModal(null)}
        league={{ id: l.id, weeklyFeeCents: l.weeklyFeeCents, minorAge: l.minorAge }}
        weeks={detail.weeks.map((w) => ({ id: w.id, weekNumber: w.weekNumber, courseName: w.courseName, status: w.status }))}
        players={detail.players.map((p) => ({ id: p.id, name: p.name, isMinor: p.isMinor, active: p.active }))}
        taken={taken}
        run={run}
        busy={busy}
      />
      <Modal open={!!imageId} onClose={() => setImageId(null)} title="Scorecard picture" wide>
        {/* eslint-disable-next-line @next/next/no-img-element -- served from the admin API, not a static asset */}
        {imageId ? <img src={`/api/admin/league/image?id=${imageId}`} alt="Scorecard" className="w-full rounded-apple-sm" /> : null}
      </Modal>
    </div>
  );
}
