/**
 * League rules + settings copy. Shared by the public web rules page; the app
 * and kiosk render the same facts from the hub payload.
 */
import { Card, L, SectionTitle, money } from "./ui";

export type RulesSettings = {
  weeklyFeeCents: number;
  minorAge: number;
  openingWeeks: number;
  handicapCap: number;
  throwOutEvery: number;
  pointsTop5: number;
  pointsTop10: number;
  pointsTop15: number;
  pointsTeamWin: number;
  pointsTeamTie: number;
  firstPlacePct: number;
  firstPlaceCapCents: number;
  secondPlacePct: number;
  secondPlaceCapCents: number;
  championshipTopPct: number;
  gimmeDistanceFt: number;
  mulligans: boolean;
  greenSpeed: string;
  teeRules: unknown;
};

/** How the money is given out, in words (server: payoutBreakdown()). */
export type Breakdown = { title: string; intro: string; rows: { label: string; value: string; detail: string }[]; example: string; notes: string[] };

/** The mulligan rule in words (server: mulliganRule()). */
export type MulliganRule = { allowed: boolean; value: string; note: string; full: string };

/** `weekTees`: tees are set per week on the schedule. `groupTees`: each week has a regular, a senior and a women's tee (who plays which is in `teeRules`). */
export type RulesExtras = { breakdown: Breakdown; mulligan: MulliganRule; weekTees: boolean; groupTees?: boolean; /** Shown while some bays have no "Play for free" button yet. */ freePlayNote?: string | null };

export function teeRulesList(raw: unknown): { label: string; tee: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && typeof r === "object").map((r) => ({ label: String((r as { label?: string }).label ?? ""), tee: String((r as { tee?: string }).tee ?? "") }));
}

export function GameSettings({ s, mulligan, weekTees }: { s: RulesSettings; mulligan?: MulliganRule; weekTees?: boolean }) {
  const tees = teeRulesList(s.teeRules);
  const m: MulliganRule = mulligan ?? { allowed: s.mulligans, value: s.mulligans ? "Misread only" : "OFF", note: s.mulligans ? "Any other mulligan forfeits your winnings" : "A card showing mulligans on is flagged for staff", full: "" };
  return (
    <Card>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Setting label="Gimmes" value={`${s.gimmeDistanceFt}'`} note="Set gimme distance in GSPro" />
        <Setting label="Mulligans" value={m.value} note={m.note} warn />
        <Setting label="Green speed" value={s.greenSpeed} />
      </div>
      {m.allowed && m.full ? <p className="mt-3 text-xs leading-5" style={{ color: L.text2 }}>{m.full}</p> : null}
      {!tees.length && weekTees ? (
        <div className="mt-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: L.text3 }}>Tees</div>
          <div className="mt-1 text-sm" style={{ color: L.text2 }}>Everyone plays the same tee each week. It is listed with that week&apos;s course on the schedule.</div>
        </div>
      ) : null}
      {tees.length ? (
        <div className="mt-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: L.text3 }}>{weekTees ? "Which tee you play (honor system)" : "Tees (by age — honor system)"}</div>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {tees.map((t) => (
              <span key={t.label} className="rounded-full px-3 py-1 text-xs" style={{ background: L.surface2, color: L.text2 }}>
                <span style={{ color: L.text }}>{t.label}</span> · {t.tee}
              </span>
            ))}
          </div>
          {weekTees ? <div className="mt-2 text-xs" style={{ color: L.text2 }}>Each week&apos;s tees are listed with that week&apos;s course on the schedule.</div> : null}
        </div>
      ) : null}
    </Card>
  );
}

function Setting({ label, value, note, warn }: { label: string; value: string; note?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl p-3" style={{ background: L.surface2 }}>
      <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: L.text3 }}>{label}</div>
      <div className="mt-0.5 text-lg font-semibold" style={{ color: warn ? L.amber : L.text }}>{value}</div>
      {note ? <div className="text-[11px]" style={{ color: L.text3 }}>{note}</div> : null}
    </div>
  );
}

/** "See how winnings are distributed": closed until tapped. */
export function PayoutBreakdownDetails({ b, open }: { b: Breakdown; open?: boolean }) {
  return (
    <details open={open} className="mt-3 rounded-xl p-3" style={{ background: L.surface2 }}>
      <summary className="cursor-pointer text-sm font-semibold" style={{ color: L.green }}>See how winnings are distributed</summary>
      <p className="mt-3 text-sm leading-6" style={{ color: L.text2 }}>{b.intro}</p>
      <div className="mt-2 space-y-2">
        {b.rows.map((r) => (
          <div key={r.label} className="rounded-xl p-3" style={{ background: L.surface }}>
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: L.text3 }}>{r.label}</div>
            <div className="mt-0.5 text-sm font-semibold" style={{ color: L.text }}>{r.value}</div>
            <div className="mt-0.5 text-xs leading-5" style={{ color: L.text3 }}>{r.detail}</div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-sm leading-6" style={{ color: L.text }}>{b.example}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5" style={{ color: L.text2 }}>
        {b.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
    </details>
  );
}

export function RulesBody({ s, championshipAt, leagueName, extras }: { s: RulesSettings; championshipAt: string | null; leagueName: string; extras: RulesExtras }) {
  const champ = championshipAt ? new Date(championshipAt).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) : null;
  const { breakdown, mulligan, weekTees, groupTees, freePlayNote } = extras;
  const tee = groupTees ? "your tee for that week's course (Regular, Senior or Women)" : weekTees ? "the tee listed for that week's course" : "the tee for your age group";
  return (
    <div className="space-y-1">
      <SectionTitle>Joining</SectionTitle>
      <Card>
        <Ol>
          <li>Open to Tee24 members at every location — it&apos;s one league. Join any time during the season from the Tee24 app (Events → League → Join) or at the bay kiosk (League → Join). There&apos;s no sign-up fee, and you can play every week for free.</li>
          <li>Each week you choose: <b>play for money</b> ({money(s.weeklyFeeCents)} buy-in) or <b>play for free</b>. To play for money, keep a card on file in the Tee24 app (Settings → Membership → Payment method); the buy-in is charged to it. Playing for free needs no card.</li>
          <li>Players under {s.minorAge} are flagged on the leaderboard, play every week free, earn points and can qualify for the championship, but can&apos;t win money.</li>
          <li>Join late and you simply start earning points from your first week; weeks you didn&apos;t play score nothing.</li>
        </Ol>
      </Card>

      <SectionTitle>How it works</SectionTitle>
      <Card>
        <Ol>
          <li>Play one 18-hole round each week at the week&apos;s course, from {tee}, any time before <b>Sunday 11:59 PM</b>. One score per player per week. There are no make-up rounds.</li>
          <li>You can play ahead: a round for any later week can be turned in early, any day up to that week&apos;s own Sunday 11:59 PM deadline. Once a week has closed, no score can be added to it.</li>
          <li>When you submit your score you pick one of two options. <b>Play for money</b>: the {money(s.weeklyFeeCents)} buy-in is charged to your card on file right then, and you can win that week&apos;s money. <b>Play for free</b>: nothing is charged; you still earn points, a handicap and a place on a team, but you can&apos;t win money that week. You choose again every week.</li>
          <li>If you play for money and have no card on file, or the card is declined, the score isn&apos;t accepted — add a card in the Tee24 app (Settings → Membership → Payment method) and resubmit before the deadline, or submit it for free. Players under {s.minorAge} always play free — they earn points and appear on the leaderboard but aren&apos;t eligible for money.</li>
          <li>Scores are hidden (shown as “Submitted”) until the Sunday deadline, when the whole week is revealed at once.</li>
          <li>Every score counts in <b>three leagues</b> at the same time: Individual Straight, Individual Handicapped, and Team.</li>
        </Ol>
        {freePlayNote ? <P><b style={{ color: L.text }}>Right now:</b> {freePlayNote}</P> : null}
      </Card>

      <SectionTitle>Game settings</SectionTitle>
      <GameSettings s={s} mulligan={mulligan} weekTees={weekTees} />

      <SectionTitle>Points · one leaderboard</SectionTitle>
      <Card>
        <P>Rankings are by points, not score. Each week in <b>both</b> individual leagues:</P>
        <Grid>
          <Kv k="Top 5" v={`${s.pointsTop5} pts`} />
          <Kv k="Top 10" v={`${s.pointsTop10} pts`} />
          <Kv k="Top 15" v={`${s.pointsTop15} pts`} />
          <Kv k="Team win" v={`${s.pointsTeamWin} pts`} />
          <Kv k="Team tie" v={`${s.pointsTeamTie} pt each`} />
        </Grid>
        <P>Finish top 5 straight and top 10 handicapped, and your team wins: {s.pointsTop5 + s.pointsTop10 + s.pointsTeamWin} points that week. Everyone is on one leaderboard, ranked by total points; ties on points share the rank. Tap any player on the leaderboard to see every scorecard, stats, weekly teams and winnings.</P>
      </Card>

      <SectionTitle>Handicaps</SectionTitle>
      <Card>
        <Ol>
          <li>The first {s.openingWeeks} weeks are played straight. Once week {s.openingWeeks} closes, handicaps are calculated for everyone and the handicapped results for weeks 1–{s.openingWeeks} are filled in.</li>
          <li>Each week, the lowest gross score is the 0. Everyone else&apos;s “strokes back” from it is recorded, capped at {s.handicapCap}.</li>
          <li>Your handicap is the average of your strokes-back. For every {s.throwOutEvery} rounds you&apos;ve played, your highest is thrown out.</li>
          <li>Handicaps update every week: your week-N score uses the handicap calculated after week N-1 closed. New players play straight until they have a closed week.</li>
        </Ol>
      </Card>

      <SectionTitle>Teams · best-ball match play</SectionTitle>
      <Card>
        <Ol>
          <li>Teams of two change every week. After each Sunday deadline the following week&apos;s teams are drawn — strongest paired with weakest by handicap, avoiding repeat partners — and matched against the closest-strength team.</li>
          <li>Your team&apos;s best gross score on each hole counts. Win a hole, win a point; the team with more holes wins the match ({s.pointsTeamWin} pts; ties are {s.pointsTeamTie} pt each). If only one player on a team posts a score, their ball is the team ball; a team with no score forfeits.</li>
          <li>The team money each week goes to the winning team with the biggest margin of holes; if tied on margin, the lower combined best-ball total takes it. Only teams with a player who bought in that week are in the running, and only the players who bought in are paid.</li>
          <li>See this week&apos;s teams under <b>Weeks</b> and your history on your profile.</li>
        </Ol>
      </Card>

      <SectionTitle>Money</SectionTitle>
      <Card>
        <P><b style={{ color: L.text }}>All money collected is paid out to the winners.</b> Tee24 keeps none of it.</P>
        <Grid>
          <Kv k="1st place" v={`${s.firstPlacePct}% of pot, up to ${money(s.firstPlaceCapCents)}`} sub="split equally across the 4 weekly winners: straight 1st, handicapped 1st, and both players on the winning team" />
          <Kv k="2nd place" v={`${s.secondPlacePct}% of pot, up to ${money(s.secondPlaceCapCents)}`} sub="split the same way across the 2nd-place finishers" />
          <Kv k="Remainder" v="Championship pot" sub="whatever is left each week rolls into the League Championship" />
        </Grid>
        <P>Money is won only by players who paid the {money(s.weeklyFeeCents)} buy-in that week, and the winners are decided among those players: the best paying player takes 1st even if someone playing for free scored lower. Ties share a slot. A share with no paying winner (for example, a teammate who played for free, or a player under {s.minorAge}) rolls into the championship pot. Winnings are tracked on your profile and paid at the front desk.</P>
        <PayoutBreakdownDetails b={breakdown} />
      </Card>

      {mulligan.allowed ? (
        <>
          <SectionTitle>Mulligans</SectionTitle>
          <Card tone="amber">
            <P>{mulligan.full}</P>
          </Card>
        </>
      ) : null}

      <SectionTitle>League Championship</SectionTitle>
      <Card tone="green">
        <P>The top {s.championshipTopPct}% of the leaderboard by points qualify for the League Championship{champ ? ` on ${champ}` : ""}. 100% of the championship pot is paid out.</P>
        <P>Players who play for free can qualify for the championship like anyone else, but they are not eligible for the pot: it is paid only to players who bought in at least once during the season.</P>
      </Card>

      <SectionTitle>Submitting from the bay</SectionTitle>
      <Card>
        <P>Scores are submitted <b>only at the bay kiosk</b>, straight from the GSPro scorecard. The app is for joining, your card on file, the leaderboard, teams and your profile.</P>
        <Ol>
          <li>Before you tee off, open <b>League Settings</b> in GSPro and set gimmes to {s.gimmeDistanceFt}&apos;, {mulligan.allowed ? null : <>mulligans <b>OFF</b>, </>}{s.greenSpeed.toLowerCase()} greens, and {tee}.</li>
          <li>Finish all 18 holes and bring up the scorecard screen.</li>
          <li>Tap <b>League</b> on the bay toolbar. Enter your phone number and your name <b>exactly as it appears on the GSPro scorecard</b> — that&apos;s how your line on the card is matched to you. Add up to 5 players from the same card; each player picks money or free.</li>
          <li>Tap Submit and confirm. The kiosk takes a screenshot of the scorecard, reads the scores, checks the settings and the course, and charges {money(s.weeklyFeeCents)} to each player who is playing for money. Players playing for free are not charged.</li>
          <li>If {mulligan.allowed ? null : "mulligans are on, "}the card can&apos;t be read, the course isn&apos;t the one for the week you picked, or a buy-in is declined, that score isn&apos;t accepted and nothing is charged. Fix it and resubmit before Sunday 11:59 PM.</li>
          <li>One score per player per week — the first accepted submission counts. Rounds played without the league settings don&apos;t count. The kiosk keeps the scorecard screenshot so staff can review any disputed card.</li>
        </Ol>
      </Card>
      <div className="pt-4 text-center text-xs" style={{ color: L.text3 }}>{leagueName}</div>
    </div>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="my-2 text-sm leading-6" style={{ color: L.text2 }}>{children}</p>;
}
function Ol({ children }: { children: React.ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 marker:font-semibold marker:text-[#22C55E]" style={{ color: L.text2 }}>{children}</ol>;
}
function Grid({ children }: { children: React.ReactNode }) {
  return <div className="my-3 grid grid-cols-1 gap-2 sm:grid-cols-2">{children}</div>;
}
function Kv({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="rounded-xl p-3" style={{ background: L.surface2 }}>
      <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: L.text3 }}>{k}</div>
      <div className="mt-0.5 text-sm font-semibold" style={{ color: L.text }}>{v}</div>
      {sub ? <div className="mt-0.5 text-xs" style={{ color: L.text3 }}>{sub}</div> : null}
    </div>
  );
}
