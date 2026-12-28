import { useEffect, useState } from 'react';
import { kiosk, isErr, formatPhoneInput } from './bridge';
import type { LeagueInfo, LeagueLookup, LeagueCheckResult, LeagueSubmitResult, LeagueWeekInfo, LeaguePlay } from './types';
import { CheckIcon, CloseIcon, DeleteIcon, PhoneIcon } from './Icons';

/**
 * League on the bay kiosk. Everything league-flavoured is wrapped in
 * `.league-theme`, which re-points the kiosk CSS variables at the Tee24 app's
 * design tokens so the league looks the same on the bay as on the phone.
 *
 *  - useLeagues()          load the leagues running at this location (+ the open week)
 *  - <LeagueSettings>      the "League Settings" card (gimmes, mulligans, greens, tees)
 *  - <LeagueTutorial>      step-by-step tutorial (server-provided steps)
 *  - <LeagueRulesSummary>  three leagues / points / money / championship
 *  - <LeagueJoin>          join by phone (not currently shown; submitting joins new players)
 *  - <LeagueSubmitFlow>    week → players (each picks: play for money or play for free) → read the card
 *                          (pre-check: settings + course) → confirm → charge the money players + save → results
 *  - <LeaguePayoutBreakdown> tap to see how winnings are distributed
 */

export function useLeagues(force = false) {
  const [leagues, setLeagues] = useState<LeagueInfo[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function load(f = force) {
    const r = await kiosk.leagues(f);
    if (isErr(r)) return setErr(r.error);
    setErr(null);
    setLeagues(r as LeagueInfo[]);
  }
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(true), 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { leagues, err, reload: () => load(true) };
}

export const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

export function weekTitle(l: LeagueInfo): string {
  if (!l.week) return l.name;
  return 'Submit a league score';
}

export function championshipLabel(l: LeagueInfo): string | null {
  if (!l.championshipAt) return null;
  return new Date(l.championshipAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

type TeeRule = { label: string; maxAge: number | null; tee: string };
function teeRules(raw: unknown): TeeRule[] {
  return Array.isArray(raw) ? (raw.filter((r) => r && typeof r === 'object') as TeeRule[]) : [];
}

/* ───────────────────────── Settings ───────────────────────── */

/** "Yellow tees · 5,753 yds" for a week, "Tees to be announced" when the league sets a tee per week and this one has none, else null. */
export function weekTee(league: LeagueInfo, w: LeagueWeekInfo | null | undefined): string | null {
  if (!w) return null;
  if (w.teeLabel) return w.teeLabel;
  const perWeek = (league.weeks ?? []).some((x) => !!x.teeLabel);
  return perWeek && !w.courseTba ? 'Tees to be announced' : null;
}

export function LeagueSettings({ league, compact, week }: { league: LeagueInfo; compact?: boolean; week?: LeagueWeekInfo | null }) {
  const s = league.settings;
  const tees = teeRules(s.teeRules);
  const mull = league.mulliganRule;
  const tee = weekTee(league, week ?? league.week);
  return (
    <div className={`league-settings ${compact ? 'compact' : ''}`}>
      <div className="league-setting">
        <div className="league-setting-k">Gimmes</div>
        <div className="league-setting-v">{s.gimmeDistanceFt}&apos;</div>
        {!compact && <div className="league-setting-note">Checked on the card</div>}
      </div>
      <div className="league-setting">
        <div className="league-setting-k">Mulligans</div>
        <div className={`league-setting-v ${s.mulligans ? '' : 'warn'} ${mull?.allowed ? 'league-setting-v-text' : ''}`}>{mull?.value ?? (s.mulligans ? 'ON' : 'OFF')}</div>
        {!compact && <div className="league-setting-note">{mull?.note ?? (s.mulligans ? 'Allowed' : 'Flagged for staff if ON')}</div>}
      </div>
      <div className="league-setting">
        <div className="league-setting-k">Greens</div>
        <div className="league-setting-v">{s.greenSpeed}</div>
        {!compact && <div className="league-setting-note">Honor system</div>}
      </div>
      {tees.length > 0 && (
        <div className="league-setting league-setting-wide">
          <div className="league-setting-k">Tees by age · honor system</div>
          <div className="league-tees">
            {tees.map((t) => (
              <span key={t.label} className="league-tee">
                <b>{t.label}</b> {t.tee}
              </span>
            ))}
          </div>
        </div>
      )}
      {tees.length === 0 && tee && !compact && (
        <div className="league-setting league-setting-wide">
          <div className="league-setting-k">Tee · same for everyone</div>
          <div className="league-tees">
            <span className="league-tee"><b>{tee}</b></span>
          </div>
        </div>
      )}
      {mull?.allowed && !compact && (
        <div className="league-setting league-setting-wide">
          <div className="league-setting-k">Mulligans</div>
          <div className="league-setting-note" style={{ marginTop: 4, fontSize: 14, lineHeight: 1.45 }}>{mull.full}</div>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── How winnings are paid ───────────────────────── */

/** Tap to open: where every dollar of the buy-ins goes. Text and numbers come from the server. */
export function LeaguePayoutBreakdown({ league, startOpen }: { league: LeagueInfo; startOpen?: boolean }) {
  const [open, setOpen] = useState(!!startOpen);
  const b = league.payoutBreakdown;
  if (!b) return null;
  return (
    <div className="league-breakdown">
      <button type="button" className="btn league-breakdown-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Hide how winnings are distributed' : 'See how winnings are distributed'}
      </button>
      {open && (
        <div className="league-breakdown-body">
          <div className="league-breakdown-title">{b.title}</div>
          <div className="muted league-note">{b.intro}</div>
          <div className="league-breakdown-rows">
            {b.rows.map((r) => (
              <div key={r.label} className="league-breakdown-row">
                <div className="league-breakdown-k">{r.label}</div>
                <div className="league-breakdown-v">{r.value}</div>
                <div className="league-breakdown-d">{r.detail}</div>
              </div>
            ))}
          </div>
          <div className="league-breakdown-example">{b.example}</div>
          <ul className="league-rules" style={{ marginTop: 8 }}>
            {b.notes.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Tutorial ───────────────────────── */

export function LeagueTutorial({ league, compact }: { league: LeagueInfo; compact?: boolean }) {
  return (
    <ol className={`league-tutorial ${compact ? 'compact' : ''}`}>
      {league.tutorialSteps.map((s, i) => (
        <li key={i} className="league-tutorial-step">
          <div className="league-tutorial-num">{i + 1}</div>
          <div>
            <div className="league-tutorial-title">{s.title}</div>
            <div className="league-tutorial-body">{s.body}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Short bullet summary of how the league works; the full text lives at league.rulesUrl. */
export function LeagueRulesSummary({ league }: { league: LeagueInfo }) {
  const s = league.settings;
  const champ = championshipLabel(league);
  return (
    <div className="league-rules-grid">
      <div className="card league-rule-card">
        <div className="card-title">Three leagues, one score</div>
        <ul className="league-rules">
          <li><b>Straight</b> — your gross score.</li>
          <li><b>Handicapped</b> — gross minus your league handicap. Weeks 1–{s.openingWeeks} play straight; after week {s.openingWeeks} closes, handicaps are applied back to those weeks and update every week after.</li>
          <li><b>Team</b> — new 2-player teams drawn every week, best-ball match play.</li>
        </ul>
      </div>
      <div className="card league-rule-card">
        <div className="card-title">Points · one leaderboard</div>
        <div className="league-kv-row">
          <Kv k="Top 5" v={`${s.pointsTop5} pts`} />
          <Kv k="Top 10" v={`${s.pointsTop10} pts`} />
          <Kv k="Top 15" v={`${s.pointsTop15} pts`} />
          <Kv k="Team win" v={`${s.pointsTeamWin} pts`} />
          <Kv k="Team tie" v={`${s.pointsTeamTie} pt`} />
        </div>
        <div className="muted league-note">Earned in both individual leagues each week. Tap any player in the Tee24 app for their scorecards, stats and winnings.</div>
      </div>
      <div className="card league-rule-card">
        <div className="card-title">Money · all of it goes to the winners</div>
        <ul className="league-rules">
          {league.freePlay && <li><b>Play for money or for free.</b> Each time you submit, choose the {money(league.weeklyFeeCents)} buy-in or play for free (no charge, no winnings). Only players who bought in can win money, and the winners are decided among them.</li>}
          <li><b>All money collected is paid out to the winners.</b> Tee24 keeps none of it.</li>
          <li><b>1st</b> — {s.firstPlacePct}% of the week&apos;s pot (up to {money(s.firstPlaceCapCents)}), split across the straight winner, handicapped winner and both players on the winning team.</li>
          <li><b>2nd</b> — {s.secondPlacePct}% (up to {money(s.secondPlaceCapCents)}), split the same way.</li>
          <li><b>The rest</b> rolls into the League Championship pot{champ ? ` — ${champ}` : ''}. Top {s.championshipTopPct}% by points qualify.</li>
          <li>Under {s.minorAge}s play free, earn points, and aren&apos;t eligible for money.</li>
          {league.mulliganRule?.allowed && <li><b>Mulligans: misread only.</b> {league.mulliganRule.full}</li>}
        </ul>
        <LeaguePayoutBreakdown league={league} />
      </div>
    </div>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div className="league-kv">
      <div className="league-kv-k">{k}</div>
      <div className="league-kv-v">{v}</div>
    </div>
  );
}

/* ───────────────────────── Join (home) ───────────────────────── */

export function LeagueJoin({ league, onDone }: { league: LeagueInfo; onDone?: () => void }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lookup, setLookup] = useState<LeagueLookup | null>(null);
  const [joined, setJoined] = useState<LeagueLookup | null>(null);
  const digits = phone.replace(/\D/g, '');

  async function find() {
    setBusy(true);
    setErr(null);
    const r = await kiosk.leagueLookup(league.id, digits);
    setBusy(false);
    if (isErr(r)) return setErr(r.error);
    const lk = r as LeagueLookup;
    setLookup(lk);
    setName(lk.player?.displayName ?? `${lk.member.firstName} ${lk.member.lastName}`);
  }

  async function join() {
    setBusy(true);
    setErr(null);
    const r = await kiosk.leagueJoin(league.id, digits, name.trim() || null);
    setBusy(false);
    if (isErr(r)) return setErr(r.error);
    setJoined(r as LeagueLookup);
  }

  if (joined) {
    return (
      <div className="league-done">
        <div className="league-done-icon"><CheckIcon size={40} /></div>
        <h2>You&apos;re in, {joined.member.firstName}!</h2>
        <p className="muted">
          {joined.isMinor
            ? `Under ${league.settings.minorAge}: you play free and earn points, but aren't eligible for money.`
            : league.freePlay
              ? joined.hasCard
                ? `Each week you submit a score, choose: play for money (${money(league.weeklyFeeCents)} buy-in, charged to your card ending ${joined.card?.last4 ?? ''}) or play for free (no charge, no winnings).`
                : `You can play for free without a card. To play for money (${money(league.weeklyFeeCents)} buy-in), add a card in the Tee24 app (Settings → Membership → Payment method) first.`
              : joined.hasCard
                ? `${money(league.weeklyFeeCents)} is charged to your card ending ${joined.card?.last4 ?? ''} each week you submit a score.`
                : `Add a card in the Tee24 app (Settings → Membership → Payment method) before you submit — the ${money(league.weeklyFeeCents)} weekly entry is charged when your score is submitted, and a score can't be accepted without it.`}
        </p>
        <p className="muted">Play this week&apos;s round, then tap <b>League</b> on the side toolbar when your scorecard is up.</p>
        {onDone && <button className="btn btn-primary btn-lg" style={{ marginTop: 20 }} onClick={onDone}>Done</button>}
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="field">
        <label>Your phone number</label>
        <div className="row">
          <input
            className="input input-xl"
            inputMode="numeric"
            autoFocus
            placeholder="(555) 555-5555"
            value={phone}
            onChange={(e) => {
              setPhone(formatPhoneInput(e.target.value));
              setLookup(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && digits.length === 10 && !lookup && void find()}
          />
          {!lookup && (
            <button className="btn btn-primary btn-lg" disabled={digits.length !== 10 || busy} onClick={find}>
              {busy ? <span className="spinner" /> : 'Find me'}
            </button>
          )}
        </div>
      </div>
      {lookup && (
        <div className="card league-member">
          <div className="row between">
            <div>
              <div className="card-title" style={{ marginBottom: 2 }}>{lookup.member.firstName} {lookup.member.lastName}</div>
              <div className="muted" style={{ fontSize: 15 }}>
                {lookup.inLeague ? 'Already in the league' : lookup.isMinor ? `Under ${league.settings.minorAge} · plays free, no money` : lookup.hasCard ? `Card on file ····${lookup.card?.last4 ?? ''}` : league.freePlay ? 'No card on file — you can play for free, or add a card in the Tee24 app to play for money' : 'No card on file — add one in the Tee24 app before you submit'}
              </div>
            </div>
            {lookup.inLeague && <span className="badge badge-ok">Member</span>}
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label>Name as it appears on your GSPro scorecard</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rob G" />
          </div>
          <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
            <button className="btn btn-primary btn-lg" disabled={busy} onClick={join}>
              {busy ? <span className="spinner" /> : lookup.inLeague ? 'Update name' : `Join · ${lookup.isMinor ? 'free' : league.freePlay ? `free or ${money(league.weeklyFeeCents)}/week` : `${money(league.weeklyFeeCents)}/week`}`}
            </button>
          </div>
        </div>
      )}
      {err && <div className="error">{err}</div>}
    </div>
  );
}

/* ───────────────────────── Submit (overlay) ───────────────────────── */

/** `play` is the player's own pick for this score: nothing is assumed, each adult taps money or free. */
type Entry = { phone: string; name: string; lookup: LeagueLookup | null; error: string | null; busy: boolean; play: LeaguePlay | null };
const blank = (): Entry => ({ phone: '', name: '', lookup: null, error: null, busy: false, play: null });
const digitsOf = (s: string) => s.replace(/\D/g, '');

type Stage = 'players' | 'checking' | 'confirm' | 'submitting' | 'result';

/** Case/space-insensitive "is this name on the card" check, mirroring the server's matcher loosely. */
function nameOnCard(name: string, cardNames: string[]): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const n = norm(name);
  if (!n) return false;
  return cardNames.some((c) => {
    const cn = norm(c);
    return cn === n || cn.startsWith(n) || n.startsWith(cn);
  });
}

/** Weeks still taking scores (any week can be played ahead), plus announced-later ones shown greyed out. */
function selectableWeeks(league: LeagueInfo): LeagueWeekInfo[] {
  const all = league.weeks ?? (league.week ? [league.week] : []);
  return all.filter((w) => w.isOpen);
}

export function weekOptionLabel(w: LeagueWeekInfo): string {
  return `Week ${w.weekNumber} - ${w.courseTba || !w.courseName ? 'Course TBA' : w.courseName}`;
}

/** Why a week can't be picked, for the week list. */
function weekOptionNote(w: LeagueWeekInfo): string {
  if (w.courseTba) return ' (coming soon)';
  if (w.teeTba) return ' (tees coming soon)';
  return `${w.teeName ? ` · ${w.teeName} tees` : ''} · due ${w.deadlineLabel}`;
}

export function LeagueSubmitFlow({ league, onClose, onOpenRules }: { league: LeagueInfo; onClose: () => void; onOpenRules?: () => void }) {
  const [entries, setEntries] = useState<Entry[]>([blank()]);
  const [stage, setStage] = useState<Stage>('players');
  const [check, setCheck] = useState<LeagueCheckResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<LeagueSubmitResult | null>(null);
  const weeks = selectableWeeks(league);
  const defaultWeek = weeks.find((w) => w.id === league.week?.id && (w.submittable ?? w.isOpen)) ?? weeks.find((w) => w.submittable ?? w.isOpen) ?? null;
  const [weekId, setWeekId] = useState<string | null>(defaultWeek?.id ?? null);
  const week = weeks.find((w) => w.id === weekId) ?? defaultWeek;
  const weekOk = !!week && (week.submittable ?? week.isOpen);

  function update(i: number, patch: Partial<Entry>) {
    setEntries((es) => es.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  }

  async function lookup(i: number, forWeek = week?.id ?? null, base = entries[i]) {
    const e = base;
    if (!e) return;
    const digits = digitsOf(e.phone);
    if (digits.length !== 10) return;
    update(i, { busy: true, error: null });
    const r = await kiosk.leagueLookup(league.id, digits, forWeek);
    if (isErr(r)) return update(i, { busy: false, error: r.error, lookup: null });
    const lk = r as LeagueLookup;
    update(i, { busy: false, lookup: lk, name: e.name || lk.player?.displayName || `${lk.member.firstName} ${lk.member.lastName}` });
  }

  /** "Already submitted" is per week, so re-check everyone when the week changes. */
  function chooseWeek(id: string) {
    setWeekId(id);
    setCheck(null);
    entries.forEach((e, i) => {
      if (digitsOf(e.phone).length === 10) void lookup(i, id, e);
    });
  }

  const phoneCounts = entries.reduce<Record<string, number>>((m, e) => {
    const d = digitsOf(e.phone);
    if (d.length === 10) m[d] = (m[d] ?? 0) + 1;
    return m;
  }, {});
  const isDuplicate = (e: Entry) => (phoneCounts[digitsOf(e.phone)] ?? 0) > 1;
  const freePlay = !!league.freePlay;
  /** Adults pick money or free when the league has a buy-in; under-18s always play free. */
  const needsChoice = (e: Entry) => freePlay && !!e.lookup && !e.lookup.isMinor && league.weeklyFeeCents > 0;
  /** What this entry will be submitted as (null = an adult who hasn't picked yet). */
  const playOf = (e: Entry): LeaguePlay | null => (needsChoice(e) ? e.play : e.lookup?.isMinor ? 'FREE' : 'MONEY');
  // No card: can still play for free. Without the free option (older server) a card is required, as before.
  const blocked = (e: Entry) => !!e.error || isDuplicate(e) || !!(e.lookup && (e.lookup.alreadySubmitted || (!freePlay && !e.lookup.canPay)));
  const choiceMissing = (e: Entry) => needsChoice(e) && (e.play == null || (e.play === 'MONEY' && !e.lookup!.hasCard));

  const ready = entries.filter((e) => digitsOf(e.phone).length === 10 && e.name.trim() && e.lookup && !blocked(e) && !choiceMissing(e));
  const allResolved = entries.every((e) => e.lookup && !e.busy);
  const canContinue = ready.length > 0 && ready.length === entries.length && allResolved && weekOk;

  async function readCard() {
    setErr(null);
    setStage('checking');
    const r = await kiosk.leagueCheck(league.id, week?.id ?? null);
    if (isErr(r)) {
      setStage('players');
      return setErr(r.error);
    }
    setCheck(r as LeagueCheckResult);
    setStage('confirm');
  }

  async function submit() {
    setErr(null);
    setStage('submitting');
    const r = await kiosk.leagueSubmit({ leagueId: league.id, weekId: week?.id ?? null, entries: ready.map((e) => ({ phone: digitsOf(e.phone), name: e.name.trim(), ...(freePlay ? { play: playOf(e) ?? 'MONEY' } : {}) })) });
    if (isErr(r)) {
      setStage('confirm');
      return setErr(r.error);
    }
    setResult(r as LeagueSubmitResult);
    setStage('result');
  }

  if (!week) {
    return (
      <div className="league-theme league-done">
        <h2>No league week is taking scores right now</h2>
        <p className="muted">Check back when the next course is announced.</p>
        <button className="btn btn-lg" style={{ marginTop: 20 }} onClick={onClose}>Close</button>
      </div>
    );
  }

  /* ── Results ── */
  if (stage === 'result' && result) {
    const accepted = result.results.filter((r) => r.status === 'ACCEPTED');
    const failed = result.results.filter((r) => r.status === 'FAILED');
    const allBad = result.rejected || accepted.length === 0;
    return (
      <div className="league-theme league-done">
        <div className={`league-done-icon ${allBad ? 'bad' : ''}`}>{allBad ? <CloseIcon size={40} /> : <CheckIcon size={40} />}</div>
        <h2>{result.rejected ? 'Scorecard rejected' : accepted.length ? `${accepted.length} score${accepted.length === 1 ? '' : 's'} submitted for Week ${result.weekNumber}` : 'Nothing was submitted'}</h2>
        {result.rejected && (
          <div className="error" style={{ marginTop: 10, textAlign: 'left' }}>
            {result.rejectReasons.map((r, i) => <div key={i}>{r}</div>)}
            <div className="muted" style={{ marginTop: 8, fontSize: 15 }}>No one was charged. Fix the settings in GSPro, replay if needed, and submit again before {week.deadlineLabel}.</div>
          </div>
        )}
        <div className="league-results">
          {result.results.map((r, i) => (
            <div key={i} className={`league-result ${r.status === 'ACCEPTED' ? 'ok' : 'bad'}`}>
              <div className="league-result-icon">{r.status === 'ACCEPTED' ? <CheckIcon size={20} /> : <CloseIcon size={20} />}</div>
              <div style={{ flex: 1, textAlign: 'left' }}>
                <div style={{ fontWeight: 700 }}>
                  {r.name}
                  {r.status === 'ACCEPTED' && r.gross != null && <span className="muted" style={{ fontWeight: 500 }}> · {r.front9} + {r.back9} = <b style={{ color: 'var(--text)' }}>{r.gross}</b></span>}
                </div>
                <div className="muted" style={{ fontSize: 15 }}>{r.message}{r.joined ? ' · joined the league' : ''}</div>
                {r.status === 'FAILED' && r.code === 'PAYMENT_REQUIRED' && (
                  <div className="league-fix">
                    {freePlay
                      ? `Nothing was charged and this score wasn't saved. Submit again from this scorecard before ${week.deadlineLabel} and choose Play for free, or add a card in the Tee24 app → Settings → Membership → Payment method to play for money.`
                      : `Add a card in the Tee24 app → Settings → Membership → Payment method, then submit again from this scorecard before ${week.deadlineLabel}. Nothing was charged.`}
                  </div>
                )}
                {r.status === 'FAILED' && r.code === 'NAME_NOT_ON_CARD' && result.cardNames.length > 0 && (
                  <div className="league-fix">Names on the card: {result.cardNames.join(', ')}</div>
                )}
              </div>
            </div>
          ))}
        </div>
        {result.warnings.length > 0 && (
          <div className="hint" style={{ marginTop: 12, textAlign: 'left' }}>
            {result.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
          </div>
        )}
        {!result.rejected && accepted.length > 0 && (
          <p className="muted" style={{ marginTop: 14 }}>
            Scores show as “Submitted” until {week.deadlineLabel}, then the week is revealed, points are awarded and the pot is paid out to the winners among the players who bought in. Next week&apos;s teams are drawn right after. Follow along in the Tee24 app.
          </p>
        )}
        {!result.rejected && failed.length > 0 && accepted.length > 0 && (
          <p className="muted" style={{ marginTop: 8, fontSize: 15 }}>Players marked ✕ weren&apos;t saved or charged — they can submit again from this scorecard once the issue is fixed.</p>
        )}
        <button className="btn btn-primary btn-lg" style={{ marginTop: 22 }} onClick={onClose}>Done</button>
      </div>
    );
  }

  /* ── Reading the screen ── */
  if (stage === 'checking' || stage === 'submitting') {
    return (
      <div className="league-theme league-done">
        <div className="league-done-icon"><span className="spinner spinner-lg" /></div>
        <h2>{stage === 'checking' ? 'Reading the scorecard…' : 'Submitting…'}</h2>
        <p className="muted">
          {stage === 'checking'
            ? 'This window hides for a moment while the kiosk takes a picture of GSPro.'
            : 'Charging the buy-ins and saving scores. This takes a few seconds.'}
        </p>
      </div>
    );
  }

  /* ── Confirm ── */
  if (stage === 'confirm' && check) {
    const minors = ready.filter((e) => e.lookup?.isMinor ?? false);
    const paying = ready.filter((e) => !(e.lookup?.isMinor ?? false) && playOf(e) === 'MONEY');
    const freePlayers = ready.filter((e) => !(e.lookup?.isMinor ?? false) && playOf(e) === 'FREE');
    const mull = league.mulliganRule;
    const mullAllowed = mull?.allowed ?? league.settings.mulligans;
    const tee = weekTee(league, week);
    const missing = ready.filter((e) => check.isScorecard && !nameOnCard(e.name, check.cardNames));
    const hardBlock = !check.isScorecard || check.hard.length > 0;
    return (
      <div className="league-theme stack">
        <div className={`card league-check ${hardBlock ? 'bad' : 'ok'}`}>
          <div className="row between" style={{ alignItems: 'flex-start' }}>
            <div>
              <div className="eyebrow">{check.isScorecard ? 'Scorecard found' : 'No scorecard on screen'}</div>
              <div className="card-title" style={{ marginBottom: 4 }}>
                {check.isScorecard ? `${check.cardNames.length} player${check.cardNames.length === 1 ? '' : 's'} on the card` : 'Bring up the GSPro scorecard, then try again'}
              </div>
              {check.isScorecard && <div className="muted" style={{ fontSize: 15 }}>{check.cardNames.join(' · ')}</div>}
            </div>
            <div className="league-check-settings">
              {check.course?.expected && <SettingPill label="Course" value={check.course.found ? check.course.expected : `Not ${check.course.expected}`} bad={!check.course.found} />}
              {tee && <SettingPill label="Tee" value={week.teeName ?? 'TBA'} unknown={!week.teeName} />}
              <SettingPill label="Mulligans" value={check.settings.mulligans == null ? (mullAllowed ? 'Misread only' : '?') : check.settings.mulligans ? 'ON' : 'OFF'} bad={!mullAllowed && check.settings.mulligans === true} unknown={!mullAllowed && check.settings.mulligans == null} />
              <SettingPill label="Gimmes" value={check.settings.gimmeFt == null ? '?' : `${check.settings.gimmeFt}'`} bad={check.settings.gimmeFt != null && check.settings.gimmeFt > league.settings.gimmeDistanceFt} unknown={check.settings.gimmeFt == null} />
              {check.settings.greens && <SettingPill label="Greens" value={check.settings.greens} />}
            </div>
          </div>
          {check.hard.length > 0 && (
            <div className="error" style={{ marginTop: 12 }}>
              {check.hard.map((h, i) => <div key={i}>{h}</div>)}
              <div className="muted" style={{ marginTop: 6, fontSize: 15 }}>The card can't be submitted for this week and no one is charged. Pick the week that matches the course you played and read the card again.</div>
            </div>
          )}
          {check.soft.length > 0 && (
            <div className="hint" style={{ marginTop: 10 }}>
              {check.soft.map((h, i) => <div key={i}>⚠ {h}</div>)}
            </div>
          )}
          {missing.length > 0 && !hardBlock && (
            <div className="hint" style={{ marginTop: 10 }}>
              ⚠ {missing.map((e) => `“${e.name}”`).join(', ')} {missing.length === 1 ? "doesn't" : "don't"} match a name on the card. Go back and fix the name, or that player's score won't be saved.
            </div>
          )}
        </div>

        <div className="card league-confirm">
          <div className="card-title">Before you submit</div>
          <ul className="league-rules">
            {paying.length > 0 && (
              <li>
                <b>Playing for money · {money(league.weeklyFeeCents)} buy-in each</b> — charged right now to the card on file: {paying.map((e) => `${e.lookup!.member.firstName} ····${e.lookup!.card?.last4 ?? ''}`).join(', ')}.
              </li>
            )}
            {freePlayers.length > 0 && (
              <li>
                <b>Playing for free</b> — {freePlayers.map((e) => e.lookup!.member.firstName).join(', ')}: no charge, on the leaderboard and earning points, but <b>not eligible for winnings</b> this week.
              </li>
            )}
            {minors.length > 0 && (
              <li>
                <b>Under {league.settings.minorAge}</b> — {minors.map((e) => e.lookup!.member.firstName).join(', ')}: {minors.length === 1 ? 'plays' : 'play'} free, {minors.length === 1 ? 'earns' : 'earn'} points, not eligible for money.
              </li>
            )}
            {!freePlay && paying.length === 0 && minors.length === 0 && <li><b>{money(league.weeklyFeeCents)} per player, per week</b> — charged right now to each member&apos;s card on file.</li>}
            <li><b>All money collected is paid out to the winners</b> — {league.settings.firstPlacePct}% to 1st (up to {money(league.settings.firstPlaceCapCents)}), {league.settings.secondPlacePct}% to 2nd (up to {money(league.settings.secondPlaceCapCents)}), the rest builds the League Championship pot.{freePlay ? ' Winners are decided among the players who bought in.' : ''}</li>
            <li><b>One score per player per week.</b> Scores stay hidden until {week.deadlineLabel}. Nothing can be submitted after that, and there are no make-up rounds.</li>
            {tee && <li><b>{week.teeLabel ? `Tee: ${week.teeLabel}.` : 'Tees to be announced.'}</b> Everyone plays the same tee.</li>}
            {mullAllowed ? (
              <li><b>Mulligans: misread only.</b> {mull?.full ?? 'A mulligan may be taken only when the simulator misreads your shot.'} <b>Gimmes {league.settings.gimmeDistanceFt}&apos; or less.</b> A card showing more is still saved, and is flagged for staff to review.</li>
            ) : (
              <li><b>Mulligans OFF, gimmes {league.settings.gimmeDistanceFt}&apos; or less.</b> A card showing otherwise is still saved, and is flagged for staff to review.</li>
            )}
          </ul>
          <LeaguePayoutBreakdown league={league} />
          <div className="row" style={{ marginTop: 12, gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            {onOpenRules && <button className="btn btn-ghost" style={{ fontSize: 15 }} onClick={onOpenRules}>Read the full rules</button>}
            <span className="muted league-url">{league.rulesUrl.replace(/^https?:\/\//, '')}</span>
          </div>
        </div>

        {err && <div className="error">{err}</div>}
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <button className="btn btn-lg" onClick={() => setStage('players')}>Back</button>
          <div className="row">
            <button className="btn btn-lg" onClick={readCard}>Read the card again</button>
            <button className="btn btn-primary btn-lg" onClick={submit} disabled={hardBlock}>
              Confirm &amp; submit {ready.length} score{ready.length === 1 ? '' : 's'}{paying.length > 0 ? ` · ${money(league.weeklyFeeCents * paying.length)}` : ' · no charge'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* ── Players ── */
  return (
    <div className="league-theme stack">
      <div className="field">
        <label>Which week are you submitting for?</label>
        <select className="input input-xl" value={week.id} onChange={(ev) => chooseWeek(ev.target.value)}>
          {weeks.map((w) => (
            <option key={w.id} value={w.id} disabled={!(w.submittable ?? w.isOpen)}>
              {weekOptionLabel(w)}{weekOptionNote(w)}{w.isCurrent ? ' · this week' : ''}
            </option>
          ))}
        </select>
        <div className="hint">Any week can be played ahead of time, but never after its deadline. Pick the week for the course you just played — the kiosk checks that the course on the scorecard matches.</div>
      </div>
      <div className="league-week-banner">
        <div>
          <div className="eyebrow">{weekOptionLabel(week)}</div>
          {(week.courseDesigner || weekTee(league, week)) && (
            <div style={{ fontSize: 16, fontWeight: 700, margin: '2px 0' }}>
              {[week.courseDesigner ? `Course by ${week.courseDesigner}` : null, weekTee(league, week)].filter(Boolean).join(' · ')}
            </div>
          )}
          <div className="muted" style={{ fontSize: 15 }}>Deadline {week.deadlineLabel} · pot <b>{money(week.potCents)}</b> · {week.submittedCount} submitted</div>
        </div>
        <LeagueSettings league={league} compact />
      </div>
      {!weekOk && (
        <div className="error">
          {week.courseTba
            ? `The course for week ${week.weekNumber} hasn't been announced yet.`
            : week.teeTba
              ? `The tees for week ${week.weekNumber} haven't been announced yet, so it can't be played ahead.`
              : `Week ${week.weekNumber} isn't taking scores any more.`}
        </div>
      )}

      {league.mulliganRule?.allowed ?? league.settings.mulligans ? (
        <div className="hint league-warning">Finish all 18 holes and leave the GSPro scorecard on screen. <b>Mulligans are for a misread only.</b> Anyone who uses a mulligan on any other shot loses all of their winnings, including winnings already paid.</div>
      ) : (
        <div className="hint league-warning">Finish all 18 holes and leave the GSPro scorecard on screen. <b>Mulligans must be OFF</b> — a card showing mulligans on is still saved, and is flagged for staff to review.</div>
      )}

      {freePlay && league.weeklyFeeCents > 0 && (
        <div className="card league-play-card">
          <div className="card-title" style={{ marginBottom: 6 }}>Play for money or play for free</div>
          <div className="league-play-explain">
            <div>
              <b>Play for money</b> · {money(league.weeklyFeeCents)} weekly buy-in, charged to your card when you submit. <b>All money collected is paid out to the winners.</b>
            </div>
            <div>
              <b>Play for free</b> · no charge. You are on the leaderboard and earn points, but you are not eligible for winnings. The winners are decided among the players who bought in.
            </div>
          </div>
          <LeaguePayoutBreakdown league={league} />
        </div>
      )}

      <div className="card-title" style={{ marginBottom: 0 }}>Who&apos;s on this scorecard?</div>
      <div className="muted" style={{ fontSize: 15, marginTop: -6 }}>
        Phone number + name exactly as GSPro shows it. Up to 5 players.{' '}
        {freePlay ? 'Each player then picks: play for money or play for free.' : `Each player is charged ${money(league.weeklyFeeCents)} to their card on file.`}
      </div>

      {entries.map((e, i) => {
        const digits = digitsOf(e.phone);
        const dup = isDuplicate(e);
        return (
          <div key={i} className={`card league-entry ${blocked(e) ? 'blocked' : ''}`}>
            <div className="league-entry-num">{i + 1}</div>
            <div className="league-entry-fields">
              <div className="field">
                <label><PhoneIcon size={14} /> Phone</label>
                <input
                  className="input"
                  inputMode="numeric"
                  placeholder="(555) 555-5555"
                  value={e.phone}
                  autoFocus={i === 0}
                  onChange={(ev) => update(i, { phone: formatPhoneInput(ev.target.value), lookup: null, error: null, play: null })}
                  onBlur={() => digits.length === 10 && !e.lookup && void lookup(i)}
                  onKeyDown={(ev) => ev.key === 'Enter' && void lookup(i)}
                />
              </div>
              <div className="field">
                <label>Name on scorecard</label>
                <input className="input" placeholder="e.g. Rob G" value={e.name} onChange={(ev) => update(i, { name: ev.target.value })} />
              </div>
            </div>
            <div className="league-entry-status">
              {e.busy && <span className="spinner" />}
              {!e.busy && dup && <span className="badge badge-bad">Same phone twice</span>}
              {!e.busy && !dup && e.lookup && <LookupBadges lk={e.lookup} league={league} />}
              {!e.busy && !dup && !e.lookup && !e.error && digits.length === 10 && (
                <button className="btn" onClick={() => void lookup(i)}>Find</button>
              )}
              {!e.busy && e.error && <span className="badge badge-bad">{e.error}</span>}
              {entries.length > 1 && (
                <button className="btn btn-ghost" aria-label="Remove" onClick={() => setEntries((es) => es.filter((_, j) => j !== i))}><DeleteIcon size={20} /></button>
              )}
            </div>
            {!e.busy && !dup && e.lookup && !e.lookup.alreadySubmitted && needsChoice(e) && (
              <div className="league-play" role="radiogroup" aria-label={`How is ${e.lookup.member.firstName} playing?`}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={e.play === 'MONEY'}
                  className={`league-play-opt ${e.play === 'MONEY' ? 'selected' : ''}`}
                  disabled={!e.lookup.hasCard}
                  onClick={() => update(i, { play: 'MONEY' })}
                >
                  <span className="league-play-title">Play for money</span>
                  <span className="league-play-sub">
                    {e.lookup.hasCard ? `${money(league.weeklyFeeCents)} weekly buy-in · card ····${e.lookup.card?.last4 ?? ''}` : `${money(league.weeklyFeeCents)} weekly buy-in · needs a card on file`}
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={e.play === 'FREE'}
                  className={`league-play-opt ${e.play === 'FREE' ? 'selected' : ''}`}
                  onClick={() => update(i, { play: 'FREE' })}
                >
                  <span className="league-play-title">Play for free</span>
                  <span className="league-play-sub">No charge · not eligible for winnings</span>
                </button>
              </div>
            )}
            {!e.busy && !dup && e.lookup && !e.lookup.alreadySubmitted && needsChoice(e) && e.play == null && (
              <div className="league-entry-note">
                {e.lookup.hasCard
                  ? `Choose how ${e.lookup.member.firstName} is playing this week.`
                  : `${e.lookup.member.firstName} has no card on file, so can only play for free today. To play for money, add a card in the Tee24 app (Settings → Membership → Payment method) and tap Find again.`}
              </div>
            )}
            {!e.busy && e.lookup && !freePlay && !e.lookup.canPay && (
              <div className="league-entry-note">
                No card on file — {e.lookup.member.firstName} must add a card in the Tee24 app (Settings → Membership → Payment method) before this score can be accepted. Remove them for now, or add the card and tap Find again.
              </div>
            )}
            {!e.busy && e.lookup && e.lookup.alreadySubmitted && (
              <div className="league-entry-note">
                {e.lookup.member.firstName} already has a score in for Week {e.lookup.weekNumber ?? week.weekNumber}. One score per player per week — remove them to continue.
              </div>
            )}
          </div>
        );
      })}
      {entries.length < 5 && (
        <button className="btn" onClick={() => setEntries((es) => [...es, blank()])}>+ Add another player</button>
      )}
      {err && <div className="error">{err}</div>}
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <button className="btn btn-lg" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary btn-lg" disabled={!canContinue} onClick={readCard}>
          Continue {ready.length > 0 ? `· ${ready.length} player${ready.length === 1 ? '' : 's'}` : ''}
        </button>
      </div>
    </div>
  );
}

function LookupBadges({ lk, league }: { lk: LeagueLookup; league: LeagueInfo }) {
  const name = `${lk.member.firstName} ${lk.member.lastInitial}.`;
  if (lk.alreadySubmitted) return <span className="badge badge-bad">{name} · already submitted</span>;
  if (lk.isMinor) return <span className="badge badge-warn">{name} · under {league.settings.minorAge} · free{!lk.inLeague ? ' · new' : ''}</span>;
  if (!lk.hasCard) return league.freePlay ? <span className="badge badge-warn">{name} · no card · free only{!lk.inLeague ? ' · new' : ''}</span> : <span className="badge badge-bad">{name} · no card</span>;
  return <span className="badge badge-ok">{name} · ····{lk.card?.last4 ?? ''}{!lk.inLeague ? ' · new' : ''}</span>;
}

function SettingPill({ label, value, bad, unknown }: { label: string; value: string; bad?: boolean; unknown?: boolean }) {
  return (
    <div className={`league-pill ${bad ? 'bad' : unknown ? 'unknown' : 'ok'}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
