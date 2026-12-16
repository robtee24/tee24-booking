"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Badge, Button, Card, CardHeader, Input, Modal, PageHeader, Textarea, formatMoney, useToast } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import type { adminPlayerDetail } from "@/services/league.service";
import { ScoreModal, type ScoreModalState } from "../../../_console/ScoreModal";
import { entryPlayConfirm } from "../../../_console/ScoresPanel";
import { HoleGrid, Kpi, entryLabel, entryShort, entryTone, fmt, fmtDay, forfeitWinnings, ordinal, payoutKindLabel, useLeagueActions } from "../../../_console/shared";

type Detail = Awaited<ReturnType<typeof adminPlayerDetail>>;
type WeekRow = Detail["weeks"][number];

const fmtPhone = (raw: string | null) => {
  const d = (raw ?? "").replace(/\D/g, "").slice(-10);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : raw ?? "";
};

export function PlayerDetailClient({ detail }: { detail: Detail }) {
  const router = useRouter();
  const { toast } = useToast();
  const { busy, run } = useLeagueActions();
  const { league: l, player: p, member: m, stats: st, money, standing } = detail;
  const [openWeek, setOpenWeek] = useState<string | null>(null);
  const [modal, setModal] = useState<ScoreModalState | null>(null);
  const [imageId, setImageId] = useState<string | null>(null);
  const [forfeiting, setForfeiting] = useState(false);
  const [form, setForm] = useState({ displayName: p.displayName ?? "", aliases: p.aliases.join(", "), isMinor: p.isMinor, winningsEligible: p.winningsEligible, active: p.active, notes: p.notes ?? "" });
  const dirty = form.displayName !== (p.displayName ?? "") || form.aliases !== p.aliases.join(", ") || form.isMinor !== p.isMinor || form.winningsEligible !== p.winningsEligible || form.active !== p.active || form.notes !== (p.notes ?? "");

  const liveWinnings = detail.payouts.filter((x) => x.kind !== "ADJUSTMENT" && !x.forfeitedAt);
  const liveCents = liveWinnings.reduce((a, x) => a + x.amountCents, 0);
  const paidCents = liveWinnings.filter((x) => x.paidAt).reduce((a, x) => a + x.amountCents, 0);
  const taken = new Set(detail.weeks.filter((w) => w.score).map((w) => `${w.weekId}|${p.id}`));

  function save() {
    void run(
      "player",
      {
        action: "update-player",
        playerId: p.id,
        displayName: form.displayName.trim() || null,
        aliases: form.aliases.split(",").map((s) => s.trim()).filter(Boolean),
        isMinor: form.isMinor,
        winningsEligible: form.isMinor ? false : form.winningsEligible,
        active: form.active,
        notes: form.notes.trim() || null,
      },
      "Player saved",
    );
  }

  async function changePlay(w: WeekRow, to: "MONEY" | "FREE") {
    if (!w.entry) return;
    if (!confirm(entryPlayConfirm(p.name, w.weekNumber, w.entry, to, l.weeklyFeeCents, w.status === "FINAL"))) return;
    await run(`play-${w.entry.id}`, { action: "entry-play", entryId: w.entry.id, play: to }, (j) => {
      const refunded = Number(j.refundedCents) || 0;
      const charged = Number(j.chargedCents) || 0;
      return to === "FREE" ? `Week ${w.weekNumber} is now played for free${refunded ? ` · ${formatMoney(refunded)} refunded` : ""}` : `Week ${w.weekNumber} is now played for money${charged ? ` · ${formatMoney(charged)} charged` : ""}`;
    });
  }

  async function forfeit() {
    setForfeiting(true);
    const r = await forfeitWinnings({ playerId: p.id, name: p.name, liveCents, paidCents });
    setForfeiting(false);
    if (!r) return;
    toast({ ...r, durationMs: r.tone === "error" ? 20000 : 6000 });
    router.refresh();
  }

  const td = "px-3 py-2 text-right tabular-nums";
  const th = "px-3 py-2 uppercase tracking-wide";
  const champ = standing?.championshipQualified
    ? money.championshipPotEligible ? { tone: "success" as const, text: "Championship qualified · eligible for the pot" } : { tone: "warn" as const, text: p.isMinor || !p.winningsEligible ? "Championship qualified · not eligible for money" : "Championship qualified · not eligible for the pot (free only)" }
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={p.name}
        description={`${l.name} · joined ${fmtDay(p.joinedAt, l.timezone, true)} from the ${p.joinedVia === "ADMIN" ? "admin" : p.joinedVia === "KIOSK" ? "bay kiosk" : "app"}`}
        meta={
          <>
            <Badge tone={p.active ? "success" : "muted"}>{p.active ? "Active" : "Deactivated"}</Badge>
            {p.isMinor ? <Badge tone="info">Under {l.minorAge}</Badge> : null}
            {!p.winningsEligible && !p.isMinor ? <Badge tone="warn">Not eligible for winnings</Badge> : null}
            {champ ? <Badge tone={champ.tone}>{champ.text}</Badge> : null}
            <Link href={`${adminRoutes.leagueDetail(l.id)}?tab=players`} className="text-apple-xs text-apple-text-secondary hover:underline">← All players</Link>
            <Link href={adminRoutes.loc.members.detail(m.locationSlug, m.id)} className="text-apple-xs text-apple-blue hover:underline">Member profile</Link>
            <Link href={`/league/${l.id}/player/${p.id}`} target="_blank" className="text-apple-xs text-apple-blue hover:underline">Public page ↗</Link>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Rank" value={standing ? `${ordinal(standing.rank)}` : "—"} sub={standing ? `of ${standing.of} players` : p.active ? undefined : "deactivated"} />
        <Kpi label="Points" value={standing?.points ?? 0} sub={`straight ${standing?.grossPoints ?? 0} · hcp'd ${standing?.netPoints ?? 0} · team ${standing?.teamPoints ?? 0}`} />
        <Kpi label="Rounds" value={st.rounds} sub={`${st.weeksClosed} of ${st.weeksInSeason} weeks closed`} />
        <Kpi label="Average" value={st.avgGross ?? "—"} sub={st.bestGross != null ? `best ${st.bestGross} · worst ${st.worstGross}` : "no rounds yet"} />
        <Kpi label="Handicap" value={standing?.handicap ?? "—"} sub={st.avgStrokesBack != null ? `avg ${st.avgStrokesBack} back of the low score` : "starts after the opening weeks"} />
        <Kpi label="Net average" value={st.avgNet ?? "—"} sub={st.bestNet != null ? `best net ${st.bestNet}` : undefined} />
        <Kpi label="Team record" value={`${st.teamWins}–${st.teamLosses}${st.teamTies ? `–${st.teamTies}` : ""}`} sub={st.teamTies ? "won–lost–tied" : "won–lost"} />
        <Kpi label="Front / back" value={st.avgFront9 != null ? `${st.avgFront9} / ${st.avgBack9}` : "—"} sub={st.avgPerHole != null ? `${st.avgPerHole} per hole` : undefined} />
        <Kpi label="Weeks for money" value={money.buyIns} sub={`${money.freeRounds} for free${money.failedEntries ? ` · ${money.failedEntries} buy-in failed` : ""}`} />
        <Kpi label="Buy-ins paid" value={formatMoney(money.buyInCents)} />
        <Kpi label="Winnings" value={formatMoney(money.wonCents)} tone={money.wonCents > 0 ? "green" : undefined} sub={money.owedCents > 0 ? `${formatMoney(money.owedCents)} still to pay out` : money.wonCents > 0 ? "all paid out" : money.forfeitedCents > 0 ? `${formatMoney(money.forfeitedCents)} forfeited` : undefined} />
        <Kpi label="Net" value={`${money.netCents < 0 ? "−" : ""}${formatMoney(Math.abs(money.netCents))}`} tone={money.netCents > 0 ? "green" : money.netCents < 0 ? "red" : undefined} sub="winnings less buy-ins" />
      </div>

          <Card padded={false}>
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 pb-2">
              <CardHeader title="Every week" subtitle="Click a week for the hole-by-hole card, the team match and the edit controls." />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-apple-sm">
                <thead className="bg-apple-fill-secondary text-left text-apple-xs text-apple-text-tertiary">
                  <tr>
                    <th className={th}>Week</th><th className={`${th} text-right`}>Out</th><th className={`${th} text-right`}>In</th><th className={`${th} text-right`}>Gross</th><th className={`${th} text-right`}>Hcp</th><th className={`${th} text-right`}>Net</th><th className={`${th} text-right`}>Straight</th><th className={`${th} text-right`}>Hcp&apos;d</th><th className={th}>Team</th><th className={`${th} text-right`}>Pts</th><th className={th}>Playing</th><th className={`${th} text-right`}>Won</th><th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-apple-divider">
                  {detail.weeks.map((w) => {
                    const s = w.score;
                    const open = openWeek === w.weekId;
                    const rejected = s?.status === "REJECTED";
                    const t = w.team;
                    const teamText = !t ? "—" : t.outcome === "BYE" ? "Bye" : t.outcome === "TIE" ? `T ${t.holesFor}–${t.holesAgainst}` : t.won === true ? `W ${t.holesFor}–${t.holesAgainst}` : t.won === false ? `L ${t.holesFor}–${t.holesAgainst}` : "drawn";
                    return (
                      <Fragment key={w.weekId}>
                        <tr className={`cursor-pointer hover:bg-apple-fill-secondary ${!s && w.status === "UPCOMING" ? "text-apple-text-tertiary" : ""}`} onClick={() => setOpenWeek(open ? null : w.weekId)}>
                          <td className="px-3 py-2">
                            <div className="font-medium">Wk {w.weekNumber} <span className="text-apple-xs font-normal text-apple-text-tertiary">{w.status === "FINAL" ? "" : w.status.toLowerCase()}</span></div>
                            <div className="max-w-[170px] truncate text-apple-xs text-apple-text-tertiary">{w.courseName ?? "Course to be announced"}</div>
                          </td>
                          {s ? (
                            <>
                              <td className={`${td} text-apple-text-secondary ${rejected ? "line-through" : ""}`}>{s.front9}</td>
                              <td className={`${td} text-apple-text-secondary ${rejected ? "line-through" : ""}`}>{s.back9}</td>
                              <td className={`${td} font-semibold ${rejected ? "line-through" : ""}`}>{s.gross}</td>
                              <td className={`${td} text-apple-text-secondary`}>{s.handicap ?? "—"}</td>
                              <td className={td}>{s.net ?? "—"}</td>
                              <td className={td}>{ordinal(w.result?.grossRank)}</td>
                              <td className={td}>{ordinal(w.result?.netRank)}</td>
                            </>
                          ) : (
                            <td colSpan={7} className="px-3 py-2 text-apple-xs text-apple-text-tertiary">{w.status === "FINAL" || w.status === "CLOSED" ? "Did not play" : "No score yet"}</td>
                          )}
                          <td className={`px-3 py-2 text-apple-xs ${t?.won === true ? "text-apple-green" : t?.won === false ? "text-apple-red" : "text-apple-text-secondary"}`}>{teamText}</td>
                          <td className={td}>{w.result ? w.result.points : "—"}</td>
                          <td className="px-3 py-2">{w.entry ? <Badge size="sm" tone={entryTone(w.entry.status, p.isMinor)}>{entryShort(w.entry.status, p.isMinor)}</Badge> : <span className="text-apple-text-tertiary">—</span>}</td>
                          <td className={`${td} ${w.result?.payoutCents ? "text-apple-green" : "text-apple-text-tertiary"}`}>{w.result?.payoutCents ? formatMoney(w.result.payoutCents) : "—"}</td>
                          <td className="px-3 py-2 text-right text-apple-text-tertiary">{open ? "▾" : "▸"}</td>
                        </tr>
                        {open ? (
                          <tr className="bg-apple-fill-secondary/60">
                            <td colSpan={13} className="px-4 py-3">
                              <div className="space-y-3">
                                <div className="text-apple-xs text-apple-text-secondary">
                                  {w.courseName ?? "Course to be announced"}{w.teeLabel ? ` · ${w.teeLabel}` : " · tees to be announced"} · closes {w.deadlineLabel}
                                </div>
                                {s ? (
                                  <>
                                    <HoleGrid holes={s.holes} par={s.par} />
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-apple-xs text-apple-text-secondary">
                                      <Badge size="sm" tone={s.status === "ACCEPTED" ? "success" : s.status === "REJECTED" ? "danger" : "info"}>{s.status === "SUBMITTED" ? "HIDDEN UNTIL THE WEEK CLOSES" : s.status}</Badge>
                                      <span>{s.source === "ADMIN" ? "Entered by staff" : s.source === "KIOSK" ? "Submitted at a bay kiosk" : "Submitted in the app"} · {fmt(s.submittedAt, l.timezone)}</span>
                                      {w.handicap?.strokesBack != null ? <span>{w.handicap.strokesBack} back of the week&apos;s low score</span> : null}
                                      {w.result ? <span>points: straight {w.result.grossPoints} · handicapped {w.result.netPoints} · team {w.result.teamPoints}</span> : null}
                                    </div>
                                    {s.warnings.length ? <div className="text-apple-xs text-apple-orange">{s.warnings.join(" ")}</div> : null}
                                    {s.rejectReason ? <div className="text-apple-xs text-apple-red">Rejected: {s.rejectReason}</div> : null}
                                  </>
                                ) : null}
                                {t ? (
                                  <div className="text-apple-xs text-apple-text-secondary">
                                    Team {t.teamNumber}: {t.partner ? <>with <Link className="text-apple-blue hover:underline" href={adminRoutes.leaguePlayer(l.id, t.partner.playerId)}>{t.partner.name}</Link></> : "playing alone"}
                                    {t.opponents.length ? <> against {t.opponents.map((o, i) => <Fragment key={o.playerId}>{i ? " & " : ""}<Link className="text-apple-blue hover:underline" href={adminRoutes.leaguePlayer(l.id, o.playerId)}>{o.name}</Link></Fragment>)}</> : t.outcome === "BYE" ? " · bye week" : ""}
                                    {t.won != null || t.outcome === "TIE" ? ` · holes ${t.holesFor}–${t.holesAgainst}` : ""}
                                  </div>
                                ) : null}
                                <div className="flex flex-wrap items-center gap-2">
                                  {s ? (
                                    <>
                                      <Button size="sm" variant="secondary" onClick={() => setModal({ mode: "edit", scoreId: s.id, playerName: p.name, weekNumber: w.weekNumber, holes: s.holes, par: s.par, final: w.status === "FINAL" })}>Correct score</Button>
                                      {s.imageId ? <Button size="sm" variant="ghost" onClick={() => setImageId(s.imageId)}>Scorecard picture</Button> : null}
                                      {s.status !== "REJECTED" ? (
                                        <Button size="sm" variant="danger" loading={busy === `rej-${s.id}`} onClick={() => { const r = prompt("Reason for rejecting this score? The player can then submit again."); if (r != null) void run(`rej-${s.id}`, { action: "review-score", scoreId: s.id, status: "REJECTED", rejectReason: r }, "Score rejected"); }}>Reject</Button>
                                      ) : (
                                        <Button size="sm" variant="secondary" loading={busy === `acc-${s.id}`} onClick={() => run(`acc-${s.id}`, { action: "review-score", scoreId: s.id, status: "ACCEPTED" }, "Score accepted")}>Accept again</Button>
                                      )}
                                    </>
                                  ) : w.status !== "FINAL" && p.active ? (
                                    <Button size="sm" variant="secondary" onClick={() => setModal({ mode: "enter", weekId: w.weekId, playerId: p.id })}>Enter a score for this week</Button>
                                  ) : (
                                    <span className="text-apple-xs text-apple-text-tertiary">{w.status === "FINAL" ? "This week is closed, so a new score can't be added." : "Reactivate the player to enter a score."}</span>
                                  )}
                                  {w.entry ? (
                                    <>
                                      <span className="mx-1 h-4 w-px bg-apple-border" />
                                      <Badge size="sm" tone={entryTone(w.entry.status, p.isMinor)}>{entryLabel(w.entry.status, p.isMinor)}</Badge>
                                      {w.entry.failureReason ? <span className="text-apple-xs text-apple-red">{w.entry.failureReason}</span> : null}
                                      {w.entry.invoiceId ? <Link href={adminRoutes.loc.billing.invoiceDetail(l.locationSlug, w.entry.invoiceId)} className="text-apple-xs text-apple-blue hover:underline">Invoice</Link> : null}
                                      {p.isMinor ? null : w.entry.status === "PAID" || w.entry.status === "WAIVED" ? (
                                        <Button size="sm" variant="ghost" loading={busy === `play-${w.entry.id}`} onClick={() => changePlay(w, "FREE")}>{w.entry.status === "PAID" && w.entry.feeCents > 0 ? `Change to free · refund ${formatMoney(w.entry.feeCents)}` : "Change to free"}</Button>
                                      ) : w.entry.status === "FREE" || w.entry.status === "FAILED" ? (
                                        <>
                                          <Button size="sm" variant="ghost" loading={busy === `play-${w.entry.id}`} onClick={() => changePlay(w, "MONEY")}>Change to money · charge {formatMoney(l.weeklyFeeCents)}</Button>
                                          {w.entry.status === "FAILED" ? <Button size="sm" variant="ghost" loading={busy === `play-${w.entry.id}`} onClick={() => changePlay(w, "FREE")}>Change to free</Button> : null}
                                          {w.entry.status === "FAILED" ? <Button size="sm" variant="ghost" loading={busy === `waive-${w.entry.id}`} onClick={() => run(`waive-${w.entry!.id}`, { action: "entry-waive", entryId: w.entry!.id }, "Buy-in waived · in the money")}>Waive buy-in</Button> : null}
                                        </>
                                      ) : null}
                                    </>
                                  ) : null}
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

      <div className="grid items-start gap-4 lg:grid-cols-3">
          <Card>
            <CardHeader
              title="Winnings"
              subtitle="Paid at the front desk: tick each one when you hand the money over."
              action={liveCents > 0 ? <Button size="sm" variant="danger" loading={forfeiting} onClick={forfeit}>Forfeit winnings</Button> : null}
            />
            <div className="mt-3 divide-y divide-apple-divider text-apple-sm">
              {detail.payouts.length === 0 ? <div className="py-2 text-apple-text-secondary">No winnings yet.</div> : null}
              {detail.payouts.map((x) => (
                <div key={x.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 truncate">{x.note ?? payoutKindLabel(x.kind)}</span>
                  <span className={`tabular-nums ${x.forfeitedAt ? "text-apple-text-tertiary line-through" : "font-semibold text-apple-green"}`}>{formatMoney(x.amountCents)}</span>
                  {x.forfeitedAt ? (
                    <Badge size="sm" tone="danger">Forfeited{x.clawbackInvoiceId ? " · charged back" : ""}</Badge>
                  ) : x.kind === "ADJUSTMENT" ? null : (
                    <label className="flex items-center gap-1 text-apple-xs text-apple-text-secondary">
                      <input type="checkbox" checked={!!x.paidAt} disabled={busy === `paid-${x.id}`} onChange={(e) => void run(`paid-${x.id}`, { action: "payout-paid", payoutId: x.id, paid: e.target.checked }, e.target.checked ? "Marked paid" : "Marked not paid")} />
                      Paid out{x.paidAt ? ` ${fmtDay(x.paidAt, l.timezone)}` : ""}
                    </label>
                  )}
                </div>
              ))}
            </div>
            <p className="mt-3 text-apple-xs text-apple-text-tertiary">Forfeit winnings is the league rule for a mulligan on a shot that was not a misread: unpaid winnings are cancelled, winnings already paid out are charged to the card on file, and all of it goes to the championship pot.</p>
          </Card>

          <Card>
            <CardHeader title="Player" subtitle="How this member appears in the league." />
            <div className="mt-3 space-y-3">
              <Input label="Name on the leaderboard and scorecard" value={form.displayName} placeholder={`${m.firstName} ${m.lastName}`} onChange={(e) => setForm({ ...form, displayName: e.target.value })} hint="Leave empty to use the member's name. Must match the name they use in GSPro." />
              <Input label="Other names they use in GSPro" value={form.aliases} placeholder="e.g. Robby, RG" onChange={(e) => setForm({ ...form, aliases: e.target.value })} hint="Separate with commas." />
              <label className="flex items-start gap-2 text-apple-sm">
                <input type="checkbox" className="mt-0.5" checked={form.isMinor} onChange={(e) => setForm({ ...form, isMinor: e.target.checked, winningsEligible: e.target.checked ? false : true })} />
                <span>Under {l.minorAge}<span className="block text-apple-xs text-apple-text-tertiary">Plays every week free and can&apos;t win money.</span></span>
              </label>
              <label className={`flex items-start gap-2 text-apple-sm ${form.isMinor ? "opacity-50" : ""}`}>
                <input type="checkbox" className="mt-0.5" checked={!form.isMinor && form.winningsEligible} disabled={form.isMinor} onChange={(e) => setForm({ ...form, winningsEligible: e.target.checked })} />
                <span>Eligible for winnings<span className="block text-apple-xs text-apple-text-tertiary">Untick to keep an adult out of the money entirely.</span></span>
              </label>
              <label className="flex items-start gap-2 text-apple-sm">
                <input type="checkbox" className="mt-0.5" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                <span>Active in the league<span className="block text-apple-xs text-apple-text-tertiary">Deactivated players leave the leaderboard and the team draw. Their rounds are kept.</span></span>
              </label>
              <Textarea label="Staff notes" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              <div className="flex justify-end"><Button loading={busy === "player"} disabled={!dirty} onClick={save}>Save player</Button></div>
            </div>
          </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Member" />
            <dl className="mt-3 space-y-2 text-apple-sm">
              <Row k="Name"><Link href={adminRoutes.loc.members.detail(m.locationSlug, m.id)} className="text-apple-blue hover:underline">{m.firstName} {m.lastName}</Link></Row>
              <Row k="Phone">{fmtPhone(m.phone) || "—"}</Row>
              <Row k="Email">{m.email ?? "—"}</Row>
              <Row k="Age">{m.age ?? "No date of birth on file"}</Row>
              <Row k="Membership">{m.status.toLowerCase().replace(/_/g, " ")}{m.locationName ? ` · ${m.locationName}` : ""}</Row>
              <Row k="Card on file">{m.card ? `${m.card.brand ?? "Card"} ···· ${m.card.last4 ?? ""}` : <span className="text-apple-orange">None: can only play for free</span>}</Row>
            </dl>
          </Card>

          <Card>
            <CardHeader title="Scoring" subtitle={st.holesWithPar ? `Against par, over ${st.holesWithPar / 18} round${st.holesWithPar === 18 ? "" : "s"} whose scorecard showed par.` : "Hole results against par appear when a scorecard shows the par row."} />
            {st.holesWithPar ? (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Kpi label="Birdies or better" value={st.birdiesOrBetter} tone="green" sub={`${Math.round((st.birdiesOrBetter / st.holesWithPar) * 100)}% of holes`} />
                <Kpi label="Pars" value={st.pars} sub={`${Math.round((st.pars / st.holesWithPar) * 100)}%`} />
                <Kpi label="Bogeys" value={st.bogeys} sub={`${Math.round((st.bogeys / st.holesWithPar) * 100)}%`} />
                <Kpi label="Double or worse" value={st.doublePlus} tone={st.doublePlus ? "red" : undefined} sub={`${Math.round((st.doublePlus / st.holesWithPar) * 100)}%`} />
              </div>
            ) : null}
          </Card>
        </div>
      </div>

      <ScoreModal
        state={modal}
        onClose={() => setModal(null)}
        league={{ id: l.id, weeklyFeeCents: l.weeklyFeeCents, minorAge: l.minorAge }}
        weeks={detail.weeks.map((w) => ({ id: w.weekId, weekNumber: w.weekNumber, courseName: w.courseName, status: w.status }))}
        players={[{ id: p.id, name: p.name, isMinor: p.isMinor, active: p.active }]}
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

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-apple-text-tertiary">{k}</dt>
      <dd className="min-w-0 truncate text-right text-apple-text">{children}</dd>
    </div>
  );
}
