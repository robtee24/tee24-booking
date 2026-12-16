/**
 * Weekly money.
 *
 * pot = sum of PAID entries for the week.
 *  - first-place pool  = min(pot × firstPlacePct%,  firstPlaceCap)   split equally across the week's 1st-place winners
 *  - second-place pool = min(pot × secondPlacePct%, secondPlaceCap)  split equally across the 2nd-place winners
 *  - remainder → championship pot (100% given away at the end of the season)
 *
 * The weekly winners are: straight 1st, handicapped 1st and the two players on
 * the winning team (so "divided equally across all 4 winners"). A tie for a
 * slot splits that slot's share. Shares that would go to a player who is not
 * eligible for money (minors, flagged) roll into the championship pot.
 */

export type PayoutSettings = { firstPlacePct: number; firstPlaceCapCents: number; secondPlacePct: number; secondPlaceCapCents: number };

export const DEFAULT_PAYOUTS: PayoutSettings = { firstPlacePct: 50, firstPlaceCapCents: 10000, secondPlacePct: 25, secondPlaceCapCents: 5000 };

export type PayoutKind = "GROSS_1" | "GROSS_2" | "NET_1" | "NET_2" | "TEAM_1" | "TEAM_2";

/** A slot is one of the four winner positions in a pool; it may hold several tied players. */
export type PoolSlot = { kind: PayoutKind; playerIds: string[] };

export type PayoutLine = { playerId: string; kind: PayoutKind; amountCents: number };

export function poolCents(potCents: number, pct: number, capCents: number): number {
  return Math.max(0, Math.min(Math.floor((potCents * pct) / 100), capCents));
}

/**
 * Split one pool across its slots. Every slot gets an equal share; within a
 * slot tied players split the share. Ineligible players' money is returned as
 * `toChampionship`. Cents that don't divide evenly also go to the championship pot.
 */
export function splitPool(pool: number, slots: PoolSlot[], eligible: (playerId: string) => boolean): { lines: PayoutLine[]; toChampionship: number } {
  const lines: PayoutLine[] = [];
  let paid = 0;
  const filled = slots.filter((s) => s.playerIds.length > 0);
  if (pool <= 0 || filled.length === 0) return { lines, toChampionship: pool };
  // Shares are per *slot* (4 slots = quarter each), not per filled slot, so an
  // unfilled position (e.g. nobody eligible for net) rolls to the championship.
  const share = Math.floor(pool / Math.max(slots.length, 1));
  for (const slot of filled) {
    const each = Math.floor(share / slot.playerIds.length);
    for (const pid of slot.playerIds) {
      if (!eligible(pid) || each <= 0) continue;
      lines.push({ playerId: pid, kind: slot.kind, amountCents: each });
      paid += each;
    }
  }
  return { lines, toChampionship: pool - paid };
}

export function weeklyPayouts(input: {
  potCents: number;
  settings: PayoutSettings;
  first: { gross: string[]; net: string[]; team: string[] };
  second: { gross: string[]; net: string[]; team: string[] };
  eligible: (playerId: string) => boolean;
}): { lines: PayoutLine[]; paidOutCents: number; toChampionshipCents: number; firstPool: number; secondPool: number } {
  const firstPool = poolCents(input.potCents, input.settings.firstPlacePct, input.settings.firstPlaceCapCents);
  const secondPool = poolCents(input.potCents, input.settings.secondPlacePct, input.settings.secondPlaceCapCents);
  // Team slot: both players of the team are winners, each is a slot of their own
  // so the pool divides across "all 4 winners".
  const teamSlots = (kind: "TEAM_1" | "TEAM_2", ids: string[]): PoolSlot[] => {
    if (ids.length === 0) return [{ kind, playerIds: [] }, { kind, playerIds: [] }];
    // Normally 2 players; byes / solo teams give 1. Tied teams give 4+.
    const perSlot = Math.ceil(ids.length / 2);
    return [
      { kind, playerIds: ids.slice(0, perSlot) },
      { kind, playerIds: ids.slice(perSlot) },
    ];
  };
  const a = splitPool(firstPool, [{ kind: "GROSS_1", playerIds: input.first.gross }, { kind: "NET_1", playerIds: input.first.net }, ...teamSlots("TEAM_1", input.first.team)], input.eligible);
  const b = splitPool(secondPool, [{ kind: "GROSS_2", playerIds: input.second.gross }, { kind: "NET_2", playerIds: input.second.net }, ...teamSlots("TEAM_2", input.second.team)], input.eligible);
  const lines = [...a.lines, ...b.lines];
  const paidOutCents = lines.reduce((s, l) => s + l.amountCents, 0);
  const remainder = Math.max(0, input.potCents - firstPool - secondPool);
  return { lines, paidOutCents, toChampionshipCents: remainder + a.toChampionship + b.toChampionship, firstPool, secondPool };
}

/* ───────────── Who is in the money ───────────── */

/**
 * The 1st and 2nd place of one individual league, decided among the players
 * who are in the money that week (paid the buy-in) and nobody else: a lower
 * score from someone playing for free does not take a paying player's place.
 * Ties share the place, and a tie for 1st leaves no 2nd (standard "1, 1, 3").
 */
export function moneyPlaces<T extends { playerId: string }>(rows: T[], score: (row: T) => number | null | undefined, inMoney: (playerId: string) => boolean): { first: string[]; second: string[] } {
  const paying = rows.filter((r) => inMoney(r.playerId) && Number.isFinite(score(r) as number)).sort((a, b) => (score(a) as number) - (score(b) as number));
  if (paying.length === 0) return { first: [], second: [] };
  const best = score(paying[0]!) as number;
  const first = paying.filter((r) => score(r) === best);
  const rest = paying.slice(first.length);
  // Second place exists only when exactly one player holds first.
  const second = first.length === 1 && rest.length ? rest.filter((r) => score(r) === score(rest[0]!)) : [];
  return { first: first.map((r) => r.playerId), second: second.map((r) => r.playerId) };
}

export type TeamResult = { teamId: string; margin: number; bestBallTotal: number; players: string[] };

/**
 * Team of the week and the runner-up, among winning teams that have at least
 * one player in the money. Order: biggest margin of holes, then the lower
 * best-ball total; teams level on both share the place. All of a team's
 * players are returned; the share of a partner who played for free is not
 * paid (it goes to the championship pot).
 */
export function teamMoneyPlaces(winners: TeamResult[], inMoney: (playerId: string) => boolean): { first: string[]; second: string[] } {
  const paying = winners.filter((t) => t.players.some(inMoney)).sort((a, b) => b.margin - a.margin || a.bestBallTotal - b.bestBallTotal);
  if (paying.length === 0) return { first: [], second: [] };
  const same = (a: TeamResult, b: TeamResult) => a.margin === b.margin && a.bestBallTotal === b.bestBallTotal;
  const firstTeams = paying.filter((t) => same(t, paying[0]!));
  const runnerUp = paying.find((t) => !same(t, paying[0]!)) ?? null;
  const secondTeams = runnerUp ? paying.filter((t) => same(t, runnerUp)) : [];
  return { first: firstTeams.flatMap((t) => t.players), second: secondTeams.flatMap((t) => t.players) };
}

/* ───────────── The breakdown players can open ───────────── */

export type PayoutBreakdown = {
  title: string;
  /** One sentence: where the money goes. */
  intro: string;
  rows: { label: string; value: string; detail: string }[];
  example: string;
  notes: string[];
};

const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/**
 * How the money collected each week is given out, in words. One source for
 * the kiosk, the app, the public league site and the rules page.
 */
export function payoutBreakdown(s: PayoutSettings & { weeklyFeeCents: number; minorAge?: number }): PayoutBreakdown {
  const restPct = Math.max(0, 100 - s.firstPlacePct - s.secondPlacePct);
  const fee = usd(s.weeklyFeeCents);
  // A worked example with 12 paying players.
  const pot = s.weeklyFeeCents * 12;
  const first = poolCents(pot, s.firstPlacePct, s.firstPlaceCapCents);
  const second = poolCents(pot, s.secondPlacePct, s.secondPlaceCapCents);
  return {
    title: "How winnings are paid",
    intro: `All money collected is paid out to the winners. Tee24 keeps none of it. Each week's ${fee} buy-ins are divided like this:`,
    rows: [
      {
        label: "1st place each week",
        value: `${s.firstPlacePct}% of the week's buy-ins, up to ${usd(s.firstPlaceCapCents)}`,
        detail: "Split four ways: the best straight score, the best handicapped score, and each of the two players on the team of the week.",
      },
      {
        label: "2nd place each week",
        value: `${s.secondPlacePct}% of the week's buy-ins, up to ${usd(s.secondPlaceCapCents)}`,
        detail: "Split the same four ways between the 2nd-place finishers.",
      },
      {
        label: "League Championship pot",
        value: `Everything else${restPct > 0 ? `: the other ${restPct}%` : ""}`,
        detail: "Plus anything above the weekly limits, any share with no paying winner, and forfeited winnings. All of it is paid out at the League Championship, to players who bought in during the season.",
      },
    ],
    example: `Example: 12 players buy in at ${fee} = ${usd(pot)}. 1st place shares ${usd(first)} (${usd(Math.floor(first / 4))} each), 2nd place shares ${usd(second)} (${usd(Math.floor(second / 4))} each), and ${usd(pot - first - second)} goes to the championship pot.`,
    notes: [
      `Only players who paid the ${fee} buy-in that week can win money, and winners are decided among those players only: the best paying player takes 1st even if someone playing for free scored lower.`,
      "Playing for free costs nothing. You still earn points, a handicap and a place on the leaderboard, but you can't win money that week.",
      "Free players can qualify for the League Championship on points, but the championship pot is paid only to players who bought in at least once during the season.",
      "A tie splits that share.",
    ],
  };
}
