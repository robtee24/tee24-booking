// Season stats from a player's rounds. Pure: the caller decides which rounds
// count (the public pages pass revealed rounds only, the admin passes all).

export type RoundForStats = {
  gross: number;
  front9: number;
  back9: number;
  net: number | null;
  holes: number[] | null;
  /** Par per hole when the scorecard showed a par row. */
  par: number[] | null;
};

export type RoundStats = {
  rounds: number;
  avgGross: number | null;
  bestGross: number | null;
  worstGross: number | null;
  avgNet: number | null;
  bestNet: number | null;
  avgFront9: number | null;
  avgBack9: number | null;
  avgPerHole: number | null;
  /** Holes counted against par (only rounds whose card showed par). */
  holesWithPar: number;
  birdiesOrBetter: number;
  pars: number;
  bogeys: number;
  doublePlus: number;
};

const total = (a: number[]) => a.reduce((s, n) => s + n, 0);
const avg = (a: number[], places = 1) => (a.length ? Math.round((total(a) / a.length) * 10 ** places) / 10 ** places : null);

export function roundStats(rounds: RoundForStats[]): RoundStats {
  const gross = rounds.map((r) => r.gross);
  const net = rounds.filter((r) => r.net != null).map((r) => r.net as number);
  const holesAll = rounds.flatMap((r) => (Array.isArray(r.holes) ? r.holes : []));
  let birdiesOrBetter = 0;
  let pars = 0;
  let bogeys = 0;
  let doublePlus = 0;
  let holesWithPar = 0;
  for (const r of rounds) {
    if (!r.par || !r.holes || r.par.length !== 18 || r.holes.length !== 18) continue;
    for (let i = 0; i < 18; i++) {
      const d = r.holes[i]! - r.par[i]!;
      holesWithPar++;
      if (d <= -1) birdiesOrBetter++;
      else if (d === 0) pars++;
      else if (d === 1) bogeys++;
      else doublePlus++;
    }
  }
  return {
    rounds: rounds.length,
    avgGross: avg(gross),
    bestGross: gross.length ? Math.min(...gross) : null,
    worstGross: gross.length ? Math.max(...gross) : null,
    avgNet: avg(net),
    bestNet: net.length ? Math.min(...net) : null,
    avgFront9: avg(rounds.map((r) => r.front9)),
    avgBack9: avg(rounds.map((r) => r.back9)),
    avgPerHole: avg(holesAll, 2),
    holesWithPar,
    birdiesOrBetter,
    pars,
    bogeys,
    doublePlus,
  };
}

/**
 * Championship pot: a player can be paid from it only if they are eligible for
 * winnings at all (adults) and bought in at least once during the season.
 * Someone who only ever played for free can qualify on points but not be paid.
 */
export function championshipPotEligible(p: { winningsEligible: boolean; buyIns: number }): boolean {
  return p.winningsEligible && p.buyIns > 0;
}

/**
 * How a player entered their weeks. A buy-in is a week played for money: the
 * buy-in was paid, or staff waived it. An under-18 player's entries are stored
 * as waived too, but they play free and never count as buy-ins.
 */
export function entryCounts(entries: { status: string }[], isMinor: boolean): { buyIns: number; freeRounds: number; failed: number } {
  let buyIns = 0;
  let freeRounds = 0;
  let failed = 0;
  for (const e of entries) {
    if (e.status === "PAID" || (e.status === "WAIVED" && !isMinor)) buyIns++;
    else if (e.status === "FREE" || e.status === "WAIVED") freeRounds++;
    else if (e.status === "FAILED") failed++;
  }
  return { buyIns, freeRounds, failed };
}
