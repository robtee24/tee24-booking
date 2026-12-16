import { describe, expect, it } from "vitest";
import { championshipPotEligible, entryCounts, roundStats } from "./stats";

const PAR = [4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 3, 5, 4, 4];
const round = (holes: number[], net: number | null = null, par: number[] | null = PAR) => ({ holes, par, net, front9: holes.slice(0, 9).reduce((a, b) => a + b, 0), back9: holes.slice(9).reduce((a, b) => a + b, 0), gross: holes.reduce((a, b) => a + b, 0) });

describe("roundStats", () => {
  it("is empty for no rounds", () => {
    const s = roundStats([]);
    expect(s).toMatchObject({ rounds: 0, avgGross: null, bestGross: null, worstGross: null, avgNet: null, avgPerHole: null, holesWithPar: 0 });
  });
  it("averages, best and worst", () => {
    const even = round([...PAR], 70); // 72
    const plus = round(PAR.map((p) => p + 1), null); // 90
    const s = roundStats([even, plus]);
    expect(s.rounds).toBe(2);
    expect(s.avgGross).toBe(81);
    expect(s.bestGross).toBe(72);
    expect(s.worstGross).toBe(90);
    expect(s.avgNet).toBe(70); // only the round that has a net score
    expect(s.bestNet).toBe(70);
    expect(s.avgFront9).toBe(40.5);
    expect(s.avgBack9).toBe(40.5);
    expect(s.avgPerHole).toBe(4.5);
  });
  it("counts holes against par, and skips rounds with no par row", () => {
    const holes = [...PAR];
    holes[0] = 3; // birdie
    holes[1] = 2; // eagle counts as birdie or better
    holes[2] = 4; // bogey
    holes[3] = 8; // triple
    const s = roundStats([round(holes), round(PAR.map((p) => p + 2), null, null)]);
    expect(s.holesWithPar).toBe(18);
    expect(s.birdiesOrBetter).toBe(2);
    expect(s.bogeys).toBe(1);
    expect(s.doublePlus).toBe(1);
    expect(s.pars).toBe(14);
  });
});

describe("championshipPotEligible", () => {
  it("needs at least one buy-in during the season", () => {
    expect(championshipPotEligible({ winningsEligible: true, buyIns: 0 })).toBe(false);
    expect(championshipPotEligible({ winningsEligible: true, buyIns: 1 })).toBe(true);
  });
  it("never includes players who can't win money (under 18)", () => {
    expect(championshipPotEligible({ winningsEligible: false, buyIns: 5 })).toBe(false);
  });
});

describe("entryCounts", () => {
  const e = (...s: string[]) => s.map((status) => ({ status }));
  it("counts paid and staff-waived weeks as buy-ins, free weeks as free", () => {
    expect(entryCounts(e("PAID", "WAIVED", "FREE", "FAILED", "PENDING"), false)).toEqual({ buyIns: 2, freeRounds: 1, failed: 1 });
  });
  it("an under-18 player's weeks are free, never buy-ins", () => {
    expect(entryCounts(e("WAIVED", "WAIVED", "WAIVED"), true)).toEqual({ buyIns: 0, freeRounds: 3, failed: 0 });
  });
});
