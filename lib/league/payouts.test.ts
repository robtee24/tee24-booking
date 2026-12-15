import { describe, expect, it } from "vitest";
import { DEFAULT_PAYOUTS, moneyPlaces, payoutBreakdown, poolCents, splitPool, teamMoneyPlaces, weeklyPayouts } from "./payouts";

const all = () => true;

describe("poolCents", () => {
  it("takes the percentage up to the cap", () => {
    expect(poolCents(10000, 50, 10000)).toBe(5000); // $100 pot → $50
    expect(poolCents(40000, 50, 10000)).toBe(10000); // $400 pot → capped at $100
    expect(poolCents(40000, 25, 5000)).toBe(5000); // 2nd capped at $50
    expect(poolCents(0, 50, 10000)).toBe(0);
  });
});

describe("splitPool", () => {
  it("splits equally across the 4 winner slots; ties share a slot", () => {
    const r = splitPool(10000, [
      { kind: "GROSS_1", playerIds: ["a"] },
      { kind: "NET_1", playerIds: ["b", "c"] },
      { kind: "TEAM_1", playerIds: ["d"] },
      { kind: "TEAM_1", playerIds: ["e"] },
    ], all);
    expect(r.lines).toEqual([
      { playerId: "a", kind: "GROSS_1", amountCents: 2500 },
      { playerId: "b", kind: "NET_1", amountCents: 1250 },
      { playerId: "c", kind: "NET_1", amountCents: 1250 },
      { playerId: "d", kind: "TEAM_1", amountCents: 2500 },
      { playerId: "e", kind: "TEAM_1", amountCents: 2500 },
    ]);
    expect(r.toChampionship).toBe(0);
  });
  it("ineligible (under 18) shares and empty slots roll to the championship pot", () => {
    const r = splitPool(10000, [
      { kind: "GROSS_1", playerIds: ["minor"] },
      { kind: "NET_1", playerIds: ["b"] },
      { kind: "TEAM_1", playerIds: [] },
      { kind: "TEAM_1", playerIds: [] },
    ], (id) => id !== "minor");
    expect(r.lines).toEqual([{ playerId: "b", kind: "NET_1", amountCents: 2500 }]);
    expect(r.toChampionship).toBe(7500);
  });
});

describe("weeklyPayouts", () => {
  it("20 players × $10: 1st $50 pool, 2nd $25 pool, $125 to championship", () => {
    const r = weeklyPayouts({
      potCents: 20000,
      settings: DEFAULT_PAYOUTS,
      first: { gross: ["g1"], net: ["n1"], team: ["t1a", "t1b"] },
      second: { gross: ["g2"], net: ["n2"], team: ["t2a", "t2b"] },
      eligible: all,
    });
    expect(r.firstPool).toBe(10000);
    expect(r.secondPool).toBe(5000);
    expect(r.paidOutCents).toBe(15000);
    expect(r.toChampionshipCents).toBe(5000);
    expect(r.lines.find((l) => l.playerId === "g1")?.amountCents).toBe(2500);
    expect(r.lines.find((l) => l.playerId === "t1a")?.amountCents).toBe(2500);
    expect(r.lines.find((l) => l.playerId === "g2")?.amountCents).toBe(1250);
  });
  it("caps the pools on a big pot and sends the rest to the championship", () => {
    const r = weeklyPayouts({
      potCents: 60000,
      settings: DEFAULT_PAYOUTS,
      first: { gross: ["g1"], net: ["n1"], team: ["t1a", "t1b"] },
      second: { gross: ["g2"], net: ["n2"], team: ["t2a", "t2b"] },
      eligible: all,
    });
    expect(r.firstPool).toBe(10000);
    expect(r.secondPool).toBe(5000);
    expect(r.toChampionshipCents).toBe(45000);
  });
  it("every cent is accounted for: paid + championship = pot", () => {
    const r = weeklyPayouts({
      potCents: 7000,
      settings: DEFAULT_PAYOUTS,
      first: { gross: ["g1", "g1b", "g1c"], net: [], team: ["t1a"] },
      second: { gross: ["g2"], net: ["n2"], team: [] },
      eligible: (id) => id !== "n2",
    });
    expect(r.paidOutCents + r.toChampionshipCents).toBe(7000);
  });
});

describe("moneyPlaces: winners are decided among the players who bought in", () => {
  const rows = [
    { playerId: "free-low", gross: 70 },
    { playerId: "paid-a", gross: 78 },
    { playerId: "minor", gross: 74 },
    { playerId: "paid-b", gross: 81 },
    { playerId: "free-high", gross: 95 },
    { playerId: "paid-c", gross: 81 },
  ];
  const paid = (id: string) => id.startsWith("paid");
  it("a lower score from a free player does not take a paying player's place", () => {
    expect(moneyPlaces(rows, (r) => r.gross, paid)).toEqual({ first: ["paid-a"], second: ["paid-b", "paid-c"] });
  });
  it("a tie for first shares first and leaves no second", () => {
    const tied = [{ playerId: "paid-a", gross: 78 }, { playerId: "paid-b", gross: 78 }, { playerId: "paid-c", gross: 80 }, { playerId: "free", gross: 60 }];
    expect(moneyPlaces(tied, (r) => r.gross, paid)).toEqual({ first: ["paid-a", "paid-b"], second: [] });
  });
  it("nobody bought in: nobody places", () => {
    expect(moneyPlaces(rows, (r) => r.gross, () => false)).toEqual({ first: [], second: [] });
  });
  it("one paying player: first only", () => {
    expect(moneyPlaces(rows, (r) => r.gross, (id) => id === "paid-c")).toEqual({ first: ["paid-c"], second: [] });
  });
});

describe("teamMoneyPlaces", () => {
  const t = (teamId: string, margin: number, bestBallTotal: number, players: string[]) => ({ teamId, margin, bestBallTotal, players });
  const paid = (id: string) => id.startsWith("paid");
  it("skips winning teams where nobody bought in", () => {
    const winners = [t("all-free", 9, 60, ["free-1", "free-2"]), t("mixed", 5, 66, ["paid-1", "free-3"]), t("paid", 3, 70, ["paid-2", "paid-3"])];
    expect(teamMoneyPlaces(winners, paid)).toEqual({ first: ["paid-1", "free-3"], second: ["paid-2", "paid-3"] });
  });
  it("orders by margin, then the lower best-ball total; level teams share", () => {
    const winners = [t("a", 4, 70, ["paid-1", "paid-2"]), t("b", 4, 68, ["paid-3", "paid-4"]), t("c", 4, 68, ["paid-5", "paid-6"]), t("d", 2, 60, ["paid-7", "paid-8"])];
    expect(teamMoneyPlaces(winners, paid)).toEqual({ first: ["paid-3", "paid-4", "paid-5", "paid-6"], second: ["paid-1", "paid-2"] });
  });
  it("no paying team: nothing", () => {
    expect(teamMoneyPlaces([t("x", 3, 70, ["free-1", "free-2"])], paid)).toEqual({ first: [], second: [] });
  });
});

describe("a week with paying and free players", () => {
  it("pays only the players who bought in; a free partner's share goes to the championship pot", () => {
    const paid = (id: string) => id.startsWith("paid");
    // 4 buy-ins of $10 = $40 pot: 1st pool $20 ($5 a share), 2nd pool $10 ($2.50 a share).
    const scores = [{ playerId: "free-low", gross: 70 }, { playerId: "paid-a", gross: 78 }, { playerId: "paid-b", gross: 80 }, { playerId: "paid-c", gross: 84 }, { playerId: "paid-d", gross: 90 }];
    const gross = moneyPlaces(scores, (r) => r.gross, paid);
    const team = teamMoneyPlaces([{ teamId: "t1", margin: 5, bestBallTotal: 68, players: ["paid-a", "free-low"] }, { teamId: "t2", margin: 2, bestBallTotal: 75, players: ["paid-b", "paid-c"] }], paid);
    const r = weeklyPayouts({ potCents: 4000, settings: DEFAULT_PAYOUTS, first: { gross: gross.first, net: [], team: team.first }, second: { gross: gross.second, net: [], team: team.second }, eligible: paid });
    expect(r.lines).toEqual([
      { playerId: "paid-a", kind: "GROSS_1", amountCents: 500 },
      { playerId: "paid-a", kind: "TEAM_1", amountCents: 500 },
      { playerId: "paid-b", kind: "GROSS_2", amountCents: 250 },
      { playerId: "paid-b", kind: "TEAM_2", amountCents: 250 },
      { playerId: "paid-c", kind: "TEAM_2", amountCents: 250 },
    ]);
    expect(r.lines.some((l) => l.playerId === "free-low")).toBe(false);
    // Every cent of the pot is either paid to a winner or in the championship pot.
    expect(r.paidOutCents + r.toChampionshipCents).toBe(4000);
    expect(r.toChampionshipCents).toBe(2250);
  });
});

describe("payoutBreakdown", () => {
  const b = payoutBreakdown({ ...DEFAULT_PAYOUTS, weeklyFeeCents: 1000 });
  it("says all money collected goes to the winners", () => {
    expect(b.intro).toContain("All money collected is paid out to the winners");
  });
  it("lists 1st, 2nd and the championship pot with the league's numbers", () => {
    expect(b.rows.map((r) => r.label)).toEqual(["1st place each week", "2nd place each week", "League Championship pot"]);
    expect(b.rows[0]!.value).toBe("50% of the week's buy-ins, up to $100");
    expect(b.rows[1]!.value).toBe("25% of the week's buy-ins, up to $50");
    expect(b.rows[2]!.value).toBe("Everything else: the other 25%");
  });
  it("works an example that adds up", () => {
    expect(b.example).toBe("Example: 12 players buy in at $10 = $120. 1st place shares $60 ($15 each), 2nd place shares $30 ($7.50 each), and $30 goes to the championship pot.");
  });
  it("explains that only players who bought in can win", () => {
    expect(b.notes[0]).toContain("Only players who paid the $10 buy-in that week can win money");
  });
});
