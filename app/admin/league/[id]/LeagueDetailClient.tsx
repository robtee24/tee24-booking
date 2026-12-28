"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Badge, Button, Card, CardHeader, Input, Modal, PageHeader, Select, Textarea, formatMoney, useToast } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { NewLeagueModal, SignupsCard, type SubscriberRow } from "../LeagueListClient";
import { LeaguesPanel } from "../_console/LeaguesPanel";
import { PlayersPanel } from "../_console/PlayersPanel";
import { ScoreModal, type ScoreModalState } from "../_console/ScoreModal";
import { ScoresPanel, entryPlayConfirm } from "../_console/ScoresPanel";
import { HoleGrid, Kpi, entryLabel, entryTone, fmt, fmtDay, forfeitWinnings, inTheMoney, playedFree, toLocalInput, useLeagueActions, type AdminEntry, type AdminWeek, type Detail, type Run, type WeekView } from "../_console/shared";

const TABS = [
  { id: "weeks", label: "Weeks" },
  { id: "scores", label: "Scores" },
  { id: "leagues", label: "Leagues" },
  { id: "players", label: "Players" },
  { id: "money", label: "Money" },
  { id: "settings", label: "Settings" },
  { id: "signups", label: "Sign-ups" },
] as const;
type Tab = (typeof TABS)[number]["id"];
/** Old links used ?tab=standings. */
const tabFrom = (v: string | null): Tab => (v === "standings" ? "leagues" : TABS.some((t) => t.id === v) ? (v as Tab) : "weeks");

export type ConsoleLeague = { id: string; name: string; status: string };
type Loc = { id: string; name: string; slug: string; timezone: string };

/**
 * The League tab: one console for the whole league. Weeks (course, tee,
 * deadline, that week's scores, entries, teams), every score of the season,
 * the three leagues, every player, the money, the settings and the sign-ups.
 */
export function LeagueDetailClient({ detail, initialWeekId, initialTab, leagues, subscribers, locations }: { detail: Detail; initialWeekId: string | null; initialTab: string | null; leagues: ConsoleLeague[]; subscribers: SubscriberRow[]; locations: Loc[] }) {
  const router = useRouter();
  const { busy, run } = useLeagueActions();
  const [tab, setTabState] = useState<Tab>(tabFrom(initialTab));
  const [newOpen, setNewOpen] = useState(false);
  const defaultWeek = detail.weeks.find((w) => w.id === initialWeekId) ?? detail.weeks.find((w) => w.id === detail.currentWeek) ?? detail.weeks.filter((w) => w.status !== "UPCOMING").at(-1) ?? detail.weeks[0] ?? null;
  const [weekId, setWeekId] = useState<string | null>(defaultWeek?.id ?? null);
  const week = detail.weeks.find((w) => w.id === weekId) ?? null;
  const adminWeek = detail.adminWeeks.find((w) => w.id === weekId) ?? null;

  /** Keep the tab in the address so a reload or a shared link lands in the same place. */
  function setTab(t: Tab) {
    setTabState(t);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", t);
    window.history.replaceState(null, "", url.toString());
  }
  function openWeek(id: string) {
    setWeekId(id);
    setTab("weeks");
  }

  const l = detail.league;
  const cur = detail.weeks.find((w) => w.id === detail.currentWeek) ?? null;
  const curAdmin = cur ? detail.adminWeeks.find((w) => w.id === cur.id) ?? null : null;
  const curMoney = curAdmin?.entries.filter((e) => inTheMoney(e.status, e.isMinor)).length ?? 0;
  const curFree = curAdmin?.entries.filter((e) => playedFree(e.status, e.isMinor)).length ?? 0;
  const activePlayers = detail.players.filter((p) => p.active).length;
  const owedCents = detail.payouts.filter((x) => !x.forfeitedAt && !x.paidAt && x.kind !== "ADJUSTMENT").reduce((a, x) => a + x.amountCents, 0);
  const allScores = detail.adminWeeks.reduce((a, w) => a + w.scores.filter((s) => s.status !== "REJECTED").length, 0);

  // Things that need a person: shown under the numbers, each one a link to where it is fixed.
  const noTee = detail.weeks.filter((w) => w.status !== "FINAL" && !w.isChampionship && !w.teeName?.trim());
  const failed = detail.adminWeeks.flatMap((w) => w.entries.filter((e) => e.status === "FAILED").map((e) => ({ ...e, weekId: w.id, weekNumber: w.weekNumber })));
  const overdue = detail.weeks.filter((w) => w.status === "CLOSED");
  const attention: { key: string; text: string; go: () => void }[] = [
    ...noTee.slice(0, 1).map((w) => ({ key: "tee", text: `${noTee.length === 1 ? `Week ${w.weekNumber} has` : `Weeks ${noTee.map((x) => x.weekNumber).join(", ")} have`} no tee yet, so ${noTee.length === 1 ? "it" : "they"} can't be played ahead`, go: () => openWeek(w.id) })),
    ...failed.slice(0, 1).map(() => ({ key: "failed", text: `${failed.length} buy-in${failed.length === 1 ? "" : "s"} could not be charged (${failed.slice(0, 3).map((x) => `${x.name}, week ${x.weekNumber}`).join("; ")}${failed.length > 3 ? "…" : ""})`, go: () => setTab("scores") })),
    ...overdue.slice(0, 1).map((w) => ({ key: "overdue", text: `Week ${w.weekNumber} is past its deadline and has not been finalized yet (it finalizes by itself within 15 minutes)`, go: () => openWeek(w.id) })),
    ...(owedCents > 0 ? [{ key: "owed", text: `${formatMoney(owedCents)} in winnings has not been paid out yet`, go: () => setTab("money") }] : []),
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={l.name}
        description="One league for all Tee24 locations. Members join from the app or a bay kiosk and submit scores at the bay."
        meta={
          <>
            <Badge tone={l.status === "COMPLETE" ? "muted" : l.status === "DRAFT" ? "warn" : "success"}>{l.status}</Badge>
            <Link href={`/league/${l.id}`} target="_blank" className="text-apple-xs text-apple-blue hover:underline">Public page ↗</Link>
            <a href="https://league.tee24.golf" target="_blank" rel="noreferrer" className="text-apple-xs text-apple-blue hover:underline">league.tee24.golf ↗</a>
          </>
        }
        actions={
          <>
            {leagues.length > 1 ? (
              <select aria-label="League" className="rounded-apple-sm border border-apple-border bg-white px-3 py-2 text-apple-sm" value={l.id} onChange={(e) => router.push(adminRoutes.leagueDetail(e.target.value))}>
                {leagues.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.status.toLowerCase()}</option>)}
              </select>
            ) : null}
            <Button variant="secondary" onClick={() => setNewOpen(true)} disabled={!locations.length}>New league</Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Players" value={activePlayers} sub={detail.players.length > activePlayers ? `${detail.players.length - activePlayers} deactivated` : `${detail.players.filter((p) => p.stats.rounds > 0).length} have played`} />
        <Kpi label="This week" value={cur ? `Week ${cur.weekNumber}` : "—"} sub={cur ? `${cur.courseName ?? "Course TBA"}${cur.teeLabel ? ` · ${cur.teeLabel}` : ""}` : "No week is open"} />
        <Kpi label="Scores this week" value={cur ? cur.submittedCount : "—"} sub={cur ? `${curMoney} for money · ${curFree} for free` : undefined} />
        <Kpi label="Week pot" value={cur ? formatMoney(cur.potCents) : "—"} sub={cur ? `closes ${cur.deadlineLabel}` : undefined} />
        <Kpi label="Championship pot" value={formatMoney(l.championshipPotCents)} tone="green" sub={l.championshipAt ? fmtDay(l.championshipAt, l.location.timezone, true) : "date not set"} />
        <Kpi label="Scores this season" value={allScores} sub={owedCents > 0 ? `${formatMoney(owedCents)} winnings to pay out` : `${detail.weeks.filter((w) => w.status === "FINAL").length} of ${detail.weeks.length} weeks closed`} />
      </div>
      {attention.length ? (
        <div className="rounded-apple-sm border border-apple-orange/30 bg-apple-orange/5 px-4 py-3 text-apple-sm">
          <div className="text-apple-xs font-semibold uppercase tracking-wide text-apple-orange">Needs attention</div>
          <ul className="mt-1 space-y-1">
            {attention.map((a) => (
              <li key={a.key}><button type="button" className="text-left text-apple-text hover:underline" onClick={a.go}>{a.text} →</button></li>
            ))}
          </ul>
        </div>
      ) : null}

      <nav className="flex flex-wrap gap-1 border-b border-apple-divider">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`px-3 py-2.5 text-apple-sm font-medium ${tab === t.id ? "border-b-2 border-apple-blue text-apple-text" : "text-apple-text-secondary hover:text-apple-text"}`}>
            {t.label}
            {t.id === "scores" ? <><span className="ml-1 text-apple-xs text-apple-text-tertiary">{allScores}</span>{detail.pendingCards.length ? <span className="ml-1.5 rounded-full bg-apple-orange px-1.5 py-0.5 text-[10px] font-semibold text-white" title="Scorecards waiting to be entered from their screenshot">{detail.pendingCards.length} to enter</span> : null}</> : t.id === "players" ? <span className="ml-1 text-apple-xs text-apple-text-tertiary">{activePlayers}</span> : t.id === "signups" ? <span className="ml-1 text-apple-xs text-apple-text-tertiary">{subscribers.length}</span> : null}
          </button>
        ))}
      </nav>

      {tab === "weeks" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {detail.weeks.map((w) => (
              <button key={w.id} onClick={() => setWeekId(w.id)} className={`rounded-apple-pill border px-3 py-1.5 text-apple-sm ${weekId === w.id ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border bg-white text-apple-text-secondary"}`}>
                {w.isChampionship ? "Champ" : `Wk ${w.weekNumber}`} <span className="opacity-70">· {w.status.toLowerCase()}</span>
              </button>
            ))}
          </div>
          {/* Keyed by week: the course / tee / deadline inputs must not carry over when another week is picked. */}
          {week && adminWeek ? <WeekPanel key={week.id} detail={detail} week={week} adminWeek={adminWeek} busy={busy} run={run} /> : null}
        </div>
      ) : null}

      {tab === "scores" ? <ScoresPanel detail={detail} busy={busy} run={run} /> : null}
      {tab === "leagues" ? <LeaguesPanel detail={detail} /> : null}
      {tab === "players" ? <PlayersPanel detail={detail} busy={busy} run={run} /> : null}
      {tab === "settings" ? <SettingsPanel detail={detail} busy={busy} run={run} /> : null}
      {tab === "money" ? <MoneyPanel detail={detail} busy={busy} run={run} /> : null}
      {tab === "signups" ? <SignupsCard subscribers={subscribers} /> : null}

      <NewLeagueModal open={newOpen} onClose={() => setNewOpen(false)} locations={locations} />
    </div>
  );
}

/* ───────────────────────── Weeks ───────────────────────── */

function WeekPanel({ detail, week, adminWeek, busy, run }: { detail: Detail; week: WeekView; adminWeek: AdminWeek; busy: string | null; run: Run }) {
  const [course, setCourse] = useState(week.courseName ?? "");
  const [designer, setDesigner] = useState(week.courseDesigner ?? "");
  const [tee, setTee] = useState(week.teeName ?? "");
  const [yards, setYards] = useState(week.teeYards ? String(week.teeYards) : "");
  const [seniorTee, setSeniorTee] = useState(week.seniorTeeName ?? "");
  const [seniorYards, setSeniorYards] = useState(week.seniorTeeYards ? String(week.seniorTeeYards) : "");
  const [womenTee, setWomenTee] = useState(week.womenTeeName ?? "");
  const [womenYards, setWomenYards] = useState(week.womenTeeYards ? String(week.womenTeeYards) : "");
  const onlyYards = (v: string) => v.replace(/\D/g, "").slice(0, 4);
  const [deadline, setDeadline] = useState(toLocalInput(week.deadlineAt));
  const [scoreModal, setScoreModal] = useState<ScoreModalState | null>(null);
  const [imageId, setImageId] = useState<string | null>(null);
  const scoredIds = new Set(adminWeek.scores.map((s) => s.playerId));
  const unscored = detail.players.filter((p) => p.active && !scoredIds.has(p.id));
  const taken = new Set(detail.adminWeeks.flatMap((w) => w.scores.map((s) => `${w.id}|${s.playerId}`)));
  const playerLink = (playerId: string, name: string) => <Link href={adminRoutes.leaguePlayer(detail.league.id, playerId)} className="hover:underline">{name}</Link>;

  async function changePlay(e: AdminEntry, to: "MONEY" | "FREE") {
    if (!confirm(entryPlayConfirm(e.name, week.weekNumber, e, to, detail.league.weeklyFeeCents, week.status === "FINAL"))) return;
    await run(`play-${e.id}`, { action: "entry-play", entryId: e.id, play: to }, (j) => {
      const refunded = Number(j.refundedCents) || 0;
      const charged = Number(j.chargedCents) || 0;
      return to === "FREE" ? `${e.name} now plays for free${refunded ? ` · ${formatMoney(refunded)} refunded` : ""}` : `${e.name} now plays for money${charged ? ` · ${formatMoney(charged)} charged` : ""}`;
    });
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-1">
        <CardHeader title={`Week ${week.weekNumber}`} subtitle={`${week.status} · deadline ${week.deadlineLabel}`} />
        <div className="mt-4 space-y-3">
          <Input label="Course" value={course} onChange={(e) => setCourse(e.target.value)} hint="As GSPro names it. A second name in brackets also matches, e.g. DPC Pebble (Pebble Beach)." />
          <Input label="Course built by" value={designer} onChange={(e) => setDesigner(e.target.value)} hint="The GSPro designer, so players pick the right version" />
          <div className="grid grid-cols-2 gap-2">
            <Input label="Regular tee" value={tee} onChange={(e) => setTee(e.target.value)} placeholder="e.g. Yellow" />
            <Input label="Yards" inputMode="numeric" value={yards} onChange={(e) => setYards(onlyYards(e.target.value))} placeholder="e.g. 5753" />
            <Input label={`Senior tee (men ${detail.league.seniorAge}+)`} value={seniorTee} onChange={(e) => setSeniorTee(e.target.value)} placeholder="e.g. White" />
            <Input label="Yards" inputMode="numeric" value={seniorYards} onChange={(e) => setSeniorYards(onlyYards(e.target.value))} placeholder="e.g. 5200" />
            <Input label="Women's tee" value={womenTee} onChange={(e) => setWomenTee(e.target.value)} placeholder="e.g. Red" />
            <Input label="Yards" inputMode="numeric" value={womenYards} onChange={(e) => setWomenYards(onlyYards(e.target.value))} placeholder="e.g. 4800" />
          </div>
          <p className="text-apple-xs text-apple-text-tertiary">Tee names as GSPro shows them. Leave the senior or women&apos;s tee empty and that group plays the regular tee.</p>
          {!tee.trim() ? <p className="text-apple-xs text-apple-orange">No regular tee yet: players can&apos;t submit this week ahead of time until one is set.</p> : null}
          <Input label="Deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} disabled={week.status === "FINAL"} hint="Local browser time" />
          <Button size="sm" variant="secondary" loading={busy === "week"} onClick={() => run("week", { action: "update-week", weekId: week.id, courseName: course, courseDesigner: designer, teeName: tee, teeYards: yards ? Number(yards) : null, seniorTeeName: seniorTee, seniorTeeYards: seniorYards ? Number(seniorYards) : null, womenTeeName: womenTee, womenTeeYards: womenYards ? Number(womenYards) : null, ...(week.status !== "FINAL" ? { deadlineAt: new Date(deadline).toISOString() } : {}) })}>Save week</Button>
          <div className="grid grid-cols-3 gap-2 pt-2 text-apple-sm">
            <Kpi label="Pot" value={formatMoney(week.potCents)} />
            <Kpi label="Scores" value={String(week.submittedCount)} />
            <Kpi label="→ Champ." value={formatMoney(week.toChampionshipCents)} />
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            {week.status !== "FINAL" ? (
              <Button size="sm" variant="secondary" loading={busy === "teams"} onClick={() => run("teams", { action: "redraw-teams", weekId: week.id }, "Teams redrawn")}>Redraw teams</Button>
            ) : null}
            <Button
              size="sm"
              variant={week.status === "CLOSED" ? "primary" : "secondary"}
              loading={busy === "finalize"}
              onClick={() => {
                if (week.status === "OPEN" && !confirm("This week is still open. Finalizing now reveals all scores and closes submissions. Continue?")) return;
                void run("finalize", { action: "finalize-week", weekId: week.id, recompute: week.status === "FINAL" }, week.status === "FINAL" ? "Week recomputed" : "Week finalized");
              }}
            >
              {week.status === "FINAL" ? "Recompute" : "Finalize now"}
            </Button>
          </div>
          <p className="text-apple-xs text-apple-text-tertiary">Weeks finalize automatically within 15 minutes of the deadline. Recompute after editing a score.</p>
        </div>
      </Card>

      <div className="space-y-4 lg:col-span-2">
        <Card>
          <CardHeader title="Scores" subtitle={week.revealed ? "Revealed" : "Hidden from players until the deadline"} action={unscored.length && week.status !== "FINAL" ? <Button size="sm" variant="secondary" onClick={() => setScoreModal({ mode: "enter", weekId: week.id, playerId: null })}>Enter score</Button> : null} />
          <div className="mt-3 divide-y divide-apple-divider">
            {adminWeek.scores.length === 0 ? <div className="py-3 text-apple-sm text-apple-text-secondary">No scores yet.</div> : null}
            {adminWeek.scores.map((s) => {
              const entry = adminWeek.entries.find((e) => e.playerId === s.playerId);
              const chk = (s.ocrSettings as { check?: { hard?: string[]; soft?: string[] } } | null)?.check;
              return (
                <div key={s.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-apple-text">{playerLink(s.playerId, s.name)} <span className="ml-1 text-apple-xs font-normal text-apple-text-tertiary">{s.source.toLowerCase()} · {fmt(s.submittedAt, detail.league.location.timezone)}</span></div>
                      <div className="text-apple-xs text-apple-text-secondary">
                        {s.front9} + {s.back9} = <b>{s.gross}</b>{s.handicap != null ? ` · hcp ${s.handicap} · net ${s.net}` : ""}
                        {entry ? <> · <Badge size="sm" tone={entryTone(entry.status, entry.isMinor)}>{entryLabel(entry.status, entry.isMinor)}</Badge></> : null}
                      </div>
                      {chk?.soft?.length ? <div className="mt-1 text-apple-xs text-apple-orange">{chk.soft.join(" ")}</div> : null}
                      {s.rejectReason ? <div className="mt-1 text-apple-xs text-apple-red">{s.rejectReason}</div> : null}
                    </div>
                    <Badge tone={s.status === "ACCEPTED" ? "success" : s.status === "REJECTED" ? "danger" : "info"}>{s.status}</Badge>
                    {s.imageId ? <Button size="sm" variant="ghost" onClick={() => setImageId(s.imageId)}>Image</Button> : null}
                    <Button size="sm" variant="ghost" onClick={() => setScoreModal({ mode: "edit", scoreId: s.id, playerName: s.name, weekNumber: week.weekNumber, holes: s.holes, par: s.par, final: week.status === "FINAL" })}>Edit</Button>
                    {s.status !== "REJECTED" ? (
                      <Button size="sm" variant="danger" loading={busy === `rej-${s.id}`} onClick={() => { const r = prompt("Reason for rejecting this score?"); if (r != null) void run(`rej-${s.id}`, { action: "review-score", scoreId: s.id, status: "REJECTED", rejectReason: r }, "Score rejected"); }}>Reject</Button>
                    ) : (
                      <Button size="sm" variant="secondary" loading={busy === `acc-${s.id}`} onClick={() => run(`acc-${s.id}`, { action: "review-score", scoreId: s.id, status: "ACCEPTED" }, "Score accepted")}>Accept</Button>
                    )}
                  </div>
                  <div className="mt-2"><HoleGrid holes={s.holes} par={s.par} /></div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <CardHeader title="Entries" subtitle="Each player plays the week for money (buy-in charged to the card on file at submission) or for free (no charge, can't win money). A declined buy-in rejects the submission. Money winners are decided among the PAID and WAIVED entries only. Waive only for comps." />
          <div className="mt-3 divide-y divide-apple-divider">
            {adminWeek.entries.length === 0 ? <div className="py-3 text-apple-sm text-apple-text-secondary">No entries yet.</div> : null}
            {adminWeek.entries.map((e) => (
              <div key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-apple-sm">
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{playerLink(e.playerId, e.name)}</span> <span className="text-apple-text-secondary">· {formatMoney(e.feeCents)} · {e.source.toLowerCase()}</span>
                  {e.failureReason ? <div className="text-apple-xs text-apple-red">{e.failureReason}</div> : null}
                </div>
                <Badge tone={entryTone(e.status, e.isMinor)}>{entryLabel(e.status, e.isMinor)}</Badge>
                {e.invoiceId ? <Link href={adminRoutes.loc.billing.invoiceDetail(detail.league.location.slug, e.invoiceId)} className="text-apple-xs text-apple-blue hover:underline">Invoice</Link> : null}
                {e.isMinor ? null : e.status === "PAID" || e.status === "WAIVED" ? (
                  <Button size="sm" variant="ghost" loading={busy === `play-${e.id}`} onClick={() => changePlay(e, "FREE")}>{e.status === "PAID" && e.feeCents > 0 ? `To free · refund ${formatMoney(e.feeCents)}` : "To free"}</Button>
                ) : e.status === "FREE" || e.status === "FAILED" ? (
                  <Button size="sm" variant="ghost" loading={busy === `play-${e.id}`} onClick={() => changePlay(e, "MONEY")}>To money · charge {formatMoney(detail.league.weeklyFeeCents)}</Button>
                ) : null}
                {e.status === "FAILED" && !e.isMinor ? <Button size="sm" variant="ghost" loading={busy === `play-${e.id}`} onClick={() => changePlay(e, "FREE")}>To free</Button> : null}
                {e.status === "FAILED" || e.status === "PENDING" ? (
                  <Button size="sm" variant="ghost" loading={busy === `waive-${e.id}`} onClick={() => run(`waive-${e.id}`, { action: "entry-waive", entryId: e.id }, "Entry waived")}>Waive</Button>
                ) : null}
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardHeader title="Teams & matches" subtitle={week.teams.length ? `${week.teams.length} teams` : "Drawn when the previous week closes"} />
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {week.teams.map((t) => (
              <div key={t.teamNumber} className="rounded-apple-sm border border-apple-border p-3 text-apple-sm">
                <div className="flex items-center justify-between">
                  <span className="text-apple-xs font-semibold text-apple-text-tertiary">TEAM {t.teamNumber} {t.opponentTeamNumber ? `vs ${t.opponentTeamNumber}` : "· bye"}</span>
                  {week.revealed ? <span className={`text-apple-xs font-semibold ${t.won ? "text-apple-green" : t.won === false ? "text-apple-red" : "text-apple-text-tertiary"}`}>{t.outcome === "BYE" ? "Bye" : t.outcome === "NOT_PLAYED" ? "—" : `${t.holesFor}–${t.holesAgainst} ${t.won ? "W" : t.won === false ? "L" : t.outcome === "TIE" ? "T" : ""}`}</span> : null}
                </div>
                <div className="mt-1 font-medium">{t.players.map((p, i) => <span key={p.playerId}>{i ? " & " : ""}{playerLink(p.playerId, p.name)}</span>)}</div>
              </div>
            ))}
          </div>
        </Card>

        {week.payouts.length ? (
          <Card>
            <CardHeader title="Payouts" subtitle={`${formatMoney(week.payouts.reduce((s, p) => s + p.amountCents, 0))} paid out · ${formatMoney(week.toChampionshipCents)} to championship pot`} />
            <div className="mt-3 divide-y divide-apple-divider text-apple-sm">
              {week.payouts.map((p, i) => (
                <div key={i} className="flex items-center justify-between py-2">
                  <span>{playerLink(p.playerId, p.name)} <span className="text-apple-text-tertiary">· {p.kind}</span></span>
                  <span className="font-semibold text-apple-green">{formatMoney(p.amountCents)}</span>
                </div>
              ))}
            </div>
          </Card>
        ) : null}
      </div>

      <ScoreModal
        state={scoreModal}
        onClose={() => setScoreModal(null)}
        league={{ id: detail.league.id, weeklyFeeCents: detail.league.weeklyFeeCents, minorAge: detail.league.minorAge }}
        weeks={detail.weeks.map((w) => ({ id: w.id, weekNumber: w.weekNumber, courseName: w.courseName, status: w.status }))}
        players={detail.players.map((p) => ({ id: p.id, name: p.name, isMinor: p.isMinor, active: p.active }))}
        taken={taken}
        run={run}
        busy={busy}
      />

      <Modal open={!!imageId} onClose={() => setImageId(null)} title="Scorecard image" wide>
        {/* eslint-disable-next-line @next/next/no-img-element -- served from the admin API, not a static asset */}
        {imageId ? <img src={`/api/admin/league/image?id=${imageId}`} alt="Scorecard" className="w-full rounded-apple-sm" /> : null}
      </Modal>
    </div>
  );
}

/* ───────────────────────── Settings ───────────────────────── */

function SettingsPanel({ detail, busy, run }: { detail: Detail; busy: string | null; run: Run }) {
  const l = detail.league;
  const [f, setF] = useState({
    name: l.name,
    description: l.description ?? "",
    status: l.status,
    weeklyFee: String(l.weeklyFeeCents / 100),
    minorAge: String(l.minorAge),
    seniorAge: String(l.seniorAge),
    openingWeeks: String(l.openingWeeks),
    handicapCap: String(l.handicapCap),
    throwOutEvery: String(l.throwOutEvery),
    pointsTop5: String(l.pointsTop5),
    pointsTop10: String(l.pointsTop10),
    pointsTop15: String(l.pointsTop15),
    pointsTeamWin: String(l.pointsTeamWin),
    pointsTeamTie: String(l.pointsTeamTie),
    firstPlacePct: String(l.firstPlacePct),
    firstPlaceCap: String(l.firstPlaceCapCents / 100),
    secondPlacePct: String(l.secondPlacePct),
    secondPlaceCap: String(l.secondPlaceCapCents / 100),
    championshipTopPct: String(l.championshipTopPct),
    championshipAt: l.championshipAt ? l.championshipAt.slice(0, 10) : "",
    championshipNote: l.championshipNote ?? "",
    gimme: String(l.gimmeDistanceFt),
    mulligans: l.mulligans,
    greenSpeed: l.greenSpeed,
    teeRules: JSON.stringify(l.teeRules ?? [], null, 0),
    rulesUrl: l.rulesUrl ?? "",
  });
  const n = (k: keyof typeof f) => Number(f[k]);
  function save() {
    let teeRules: unknown = null;
    try { teeRules = JSON.parse(f.teeRules || "[]"); } catch { return alert("Tee rules must be valid JSON"); }
    void run("settings", {
      action: "update", id: l.id,
      name: f.name, description: f.description || null, status: f.status,
      weeklyFeeCents: Math.round(n("weeklyFee") * 100), minorAge: n("minorAge"), seniorAge: n("seniorAge"), openingWeeks: n("openingWeeks"), handicapCap: n("handicapCap"), throwOutEvery: n("throwOutEvery"),
      pointsTop5: n("pointsTop5"), pointsTop10: n("pointsTop10"), pointsTop15: n("pointsTop15"), pointsTeamWin: n("pointsTeamWin"), pointsTeamTie: n("pointsTeamTie"),
      firstPlacePct: n("firstPlacePct"), firstPlaceCapCents: Math.round(n("firstPlaceCap") * 100), secondPlacePct: n("secondPlacePct"), secondPlaceCapCents: Math.round(n("secondPlaceCap") * 100),
      championshipTopPct: n("championshipTopPct"), championshipAt: f.championshipAt ? new Date(`${f.championshipAt}T12:00:00`).toISOString() : null, championshipNote: f.championshipNote || null,
      gimmeDistanceFt: n("gimme"), mulligans: f.mulligans, greenSpeed: f.greenSpeed, teeRules, rulesUrl: f.rulesUrl || null,
    }, "Settings saved");
  }
  const I = (label: string, k: keyof typeof f, type = "text", hint?: string) => <Input label={label} type={type} value={String(f[k])} hint={hint} onChange={(e) => setF({ ...f, [k]: e.target.value })} />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="League" />
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {I("Name", "name")}
          <Select label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as typeof f.status })}>
            {["DRAFT", "OPEN", "ACTIVE", "COMPLETE"].map((s) => <option key={s}>{s}</option>)}
          </Select>
          <div className="sm:col-span-2"><Textarea label="Description" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          {I("Rules URL (optional override)", "rulesUrl")}
        </div>
      </Card>
      <Card>
        <CardHeader title="Game settings" subtitle="Shown in the app and on the kiosk League screen. Tees are set per week on the Weeks tab (regular, senior, women). Leave the tees-by-age table below empty: anything in it replaces the regular / senior / women explanation players see." />
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {I("Gimme distance (ft)", "gimme", "number")}
          <Select label="Mulligans" value={f.mulligans ? "on" : "off"} onChange={(e) => setF({ ...f, mulligans: e.target.value === "on" })}><option value="off">Off — a card showing mulligans on is still saved, with a note for staff</option><option value="on">Allowed for a misread only — any other mulligan forfeits winnings</option></Select>
          {I("Green speed", "greenSpeed")}
          <div className="sm:col-span-3"><Textarea label="Tee rules (JSON: [{label, maxAge|null, tee}])" rows={3} value={f.teeRules} onChange={(e) => setF({ ...f, teeRules: e.target.value })} /></div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Entry, handicaps & points" />
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {I("Weekly entry ($)", "weeklyFee", "number")}
          {I("Minor age (free, no $)", "minorAge", "number")}
          {I("Senior age (senior tee)", "seniorAge", "number", "Men this age and over play the senior tee")}
          {I("Opening weeks (straight)", "openingWeeks", "number")}
          {I("Handicap cap (strokes back)", "handicapCap", "number")}
          {I("Throw out highest every N rounds", "throwOutEvery", "number")}
          <div />
          {I("Points top 5", "pointsTop5", "number")}
          {I("Points top 10", "pointsTop10", "number")}
          {I("Points top 15", "pointsTop15", "number")}
          {I("Points team win", "pointsTeamWin", "number")}
          {I("Points team tie", "pointsTeamTie", "number")}
        </div>
      </Card>
      <Card>
        <CardHeader title="Money & championship" />
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {I("1st place % of pot", "firstPlacePct", "number")}
          {I("1st place cap ($)", "firstPlaceCap", "number")}
          <div />
          {I("2nd place % of pot", "secondPlacePct", "number")}
          {I("2nd place cap ($)", "secondPlaceCap", "number")}
          <div />
          {I("Championship: top % qualify", "championshipTopPct", "number")}
          {I("Championship date", "championshipAt", "date")}
          {I("Championship note", "championshipNote")}
        </div>
      </Card>
      <div className="flex justify-end"><Button loading={busy === "settings"} onClick={save}>Save settings</Button></div>
    </div>
  );
}

/* ───────────────────────── Money ───────────────────────── */

function MoneyPanel({ detail, busy, run }: { detail: Detail; busy: string | null; run: Run }) {
  const l = detail.league;
  const qualified = detail.standings.filter((s) => s.championshipQualified);
  const [awards, setAwards] = useState<Record<string, string>>({});
  const total = Object.entries(awards).reduce((s, [id, v]) => s + (qualified.some((q) => q.playerId === id && q.championshipPotEligible) ? Math.round((Number(v) || 0) * 100) : 0), 0);
  const collected = detail.weeks.reduce((s, w) => s + w.potCents, 0);
  const paid = detail.weeks.reduce((s, w) => s + w.payouts.reduce((x, p) => x + p.amountCents, 0), 0);
  const router = useRouter();
  const { toast } = useToast();
  const [forfeiting, setForfeiting] = useState<string | null>(null);
  const winners = detail.players
    .map((p) => {
      const mine = detail.payouts.filter((x) => x.playerId === p.id && x.kind !== "ADJUSTMENT");
      const live = mine.filter((x) => !x.forfeitedAt);
      return { player: p, rows: mine, liveCents: live.reduce((a, x) => a + x.amountCents, 0), paidCents: live.filter((x) => x.paidAt).reduce((a, x) => a + x.amountCents, 0), forfeitedCents: mine.filter((x) => x.forfeitedAt).reduce((a, x) => a + x.amountCents, 0) };
    })
    .filter((w) => w.rows.length > 0);

  /** League rule: a mulligan on a shot that was not a misread forfeits all winnings. */
  async function forfeit(w: (typeof winners)[number]) {
    setForfeiting(w.player.id);
    const r = await forfeitWinnings({ playerId: w.player.id, name: w.player.name, liveCents: w.liveCents, paidCents: w.paidCents });
    setForfeiting(null);
    if (!r) return;
    toast({ ...r, durationMs: r.tone === "error" ? 20000 : 6000 });
    router.refresh();
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Card><div className="text-apple-xs uppercase text-apple-text-tertiary">Collected</div><div className="text-apple-xl font-semibold">{formatMoney(collected)}</div></Card>
        <Card><div className="text-apple-xs uppercase text-apple-text-tertiary">Weekly payouts</div><div className="text-apple-xl font-semibold">{formatMoney(paid)}</div></Card>
        <Card><div className="text-apple-xs uppercase text-apple-text-tertiary">Championship pot</div><div className="text-apple-xl font-semibold text-apple-green">{formatMoney(l.championshipPotCents)}</div></Card>
        <Card><div className="text-apple-xs uppercase text-apple-text-tertiary">Qualified</div><div className="text-apple-xl font-semibold">{qualified.length} <span className="text-apple-sm text-apple-text-tertiary">top {l.championshipTopPct}%</span></div></Card>
      </div>
      <Card>
        <CardHeader title="Winnings by player" subtitle="Paid at the front desk: tick each payout when you hand the money over. Players see their total on their profile." />
        <div className="mt-3 divide-y divide-apple-divider text-apple-sm">
          {winners.length === 0 ? <div className="py-2 text-apple-text-secondary">No payouts yet.</div> : null}
          {winners.map((w) => (
            <div key={w.player.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Link href={adminRoutes.leaguePlayer(l.id, w.player.id)} className="font-medium hover:underline">{w.player.name}</Link>
                  <span className="ml-2 text-apple-xs text-apple-text-secondary">
                    {formatMoney(w.paidCents)} paid out · {formatMoney(w.liveCents - w.paidCents)} still to pay
                    {w.forfeitedCents > 0 ? ` · ${formatMoney(w.forfeitedCents)} forfeited` : ""}
                  </span>
                </div>
                <span className="font-semibold tabular-nums text-apple-green">{formatMoney(w.liveCents)}</span>
                {w.liveCents > 0 ? <Button size="sm" variant="danger" loading={forfeiting === w.player.id} onClick={() => void forfeit(w)}>Forfeit winnings</Button> : null}
              </div>
              <div className="mt-2 space-y-1">
                {w.rows.map((x) => (
                  <div key={x.id} className="flex flex-wrap items-center gap-2 text-apple-xs text-apple-text-secondary">
                    <span className="min-w-0 flex-1 truncate">{x.note ?? x.kind}</span>
                    <span className={`tabular-nums ${x.forfeitedAt ? "line-through" : ""}`}>{formatMoney(x.amountCents)}</span>
                    {x.forfeitedAt ? (
                      <Badge size="sm" tone="danger">Forfeited{x.clawbackInvoiceId ? " · charged back" : ""}</Badge>
                    ) : (
                      <label className="flex items-center gap-1">
                        <input type="checkbox" checked={!!x.paidAt} disabled={busy === `paid-${x.id}`} onChange={(e) => void run(`paid-${x.id}`, { action: "payout-paid", payoutId: x.id, paid: e.target.checked }, e.target.checked ? "Marked paid" : "Marked not paid")} />
                        Paid out
                      </label>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-apple-xs text-apple-text-tertiary">Forfeit winnings: league rule for a mulligan on a shot that was not a misread. Unpaid winnings are cancelled, winnings ticked as paid out are charged to the player&apos;s card on file, and all of it goes to the championship pot. If the card is declined nothing changes for the paid part and you can press it again.</p>
      </Card>
      {l.status !== "COMPLETE" ? (
        <Card>
          <CardHeader title="Award the League Championship" subtitle={`Distribute 100% of the championship pot (${formatMoney(l.championshipPotCents)}). Awarding closes the league. Free players can qualify but are not eligible for the pot: only players who bought in at least once this season can be paid.`} />
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {qualified.map((s) => (
              <div key={s.playerId} className="flex items-center gap-2 text-apple-sm">
                <span className="w-6 text-right text-apple-text-tertiary">{s.rank}</span>
                <span className="min-w-0 flex-1 truncate">
                  <Link href={adminRoutes.leaguePlayer(l.id, s.playerId)} className="hover:underline">{s.name}</Link>
                  <span className="ml-1 text-apple-xs text-apple-text-tertiary">{s.isMinor ? "under 18 · no money" : !s.winningsEligible ? "not eligible for winnings" : s.championshipPotEligible ? `${s.buyIns} buy-in${s.buyIns === 1 ? "" : "s"} · ${s.freeRounds} free` : "free only · not eligible for the pot"}</span>
                </span>
                <input className="w-24 rounded border border-apple-border px-2 py-1 text-right disabled:bg-apple-fill-secondary" placeholder={s.championshipPotEligible ? "$0" : "—"} inputMode="decimal" value={s.championshipPotEligible ? awards[s.playerId] ?? "" : ""} disabled={!s.championshipPotEligible} onChange={(e) => setAwards({ ...awards, [s.playerId]: e.target.value })} />
              </div>
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between">
            <div className={`text-apple-sm ${total > l.championshipPotCents ? "text-apple-red" : "text-apple-text-secondary"}`}>Total {formatMoney(total)} of {formatMoney(l.championshipPotCents)}</div>
            <Button loading={busy === "champ"} disabled={total <= 0 || total > l.championshipPotCents} onClick={() => { if (confirm(`Award ${formatMoney(total)} and close the league?`)) void run("champ", { action: "award-championship", leagueId: l.id, awards: Object.entries(awards).filter(([id, v]) => Number(v) > 0 && qualified.some((q) => q.playerId === id && q.championshipPotEligible)).map(([playerId, v]) => ({ playerId, amountCents: Math.round(Number(v) * 100), note: "League Championship" })) }, "Championship awarded"); }}>Award & close</Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
