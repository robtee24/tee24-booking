import { describe, expect, it } from "vitest";
import { classify, RoundOwner, RoundTracker, scoreboardRows, SETTLE_MIN_MS, SETTLE_MIN_READINGS, supportedCount, type OcrLine } from "../bay-app/src/main/player-count";

// The bay kiosk's player count (bay-app/src/main/player-count.ts). The kiosk has
// no test runner of its own; that file has no Electron in it so it can be tested here.

const W = 1920;
const H = 1200;
const line = (text: string, x: number, y: number, w = 120, h = 28): OcrLine => ({ text, x, y, w, h });

/** The hole card GSPro shows top-right during a round. */
const holeCard = [line("HOLE 3", 1700, 30), line("PAR 4", 1700, 70), line("412 yds", 1700, 110)];
/** One row of the top-left player list per player. */
const playerList = (n: number) => Array.from({ length: n }, (_, i) => line(`Player ${i + 1}  E  ${150 + i} yds`, 30, 40 + i * 60, 300));

describe("classify: what is a player", () => {
  it("counts the rows of the top-left player list during a round", () => {
    const c = classify([...holeCard, ...playerList(3)], W, H);
    expect(c).toMatchObject({ kind: "round", playerCount: 3 });
    expect(c.rows.map((r) => r.text)).toEqual(["Player 1  E  150 yds", "Player 2  E  151 yds", "Player 3  E  152 yds"]);
  });

  it("does not count the hole's own yardage, top-right", () => {
    expect(classify([...holeCard, ...playerList(1)], W, H).playerCount).toBe(1);
  });

  it("does not count a distance printed toward the middle of the screen", () => {
    // Up to 1.5.5 this was a third player: its text starts left of 45% of the width.
    const banner = line("Carry 187.4 yds", 760, 300, 380);
    expect(classify([...holeCard, ...playerList(2), banner], W, H).playerCount).toBe(2);
  });

  it("counts a row once when it is read as two pieces", () => {
    const [p1, p2] = playerList(2);
    const secondPiece = line("to pin 150 yds", 200, p1.y + 2, 140);
    expect(classify([...holeCard, p1, secondPiece, p2], W, H).playerCount).toBe(2);
  });

  it("does not count anything without the hole card: a list of distances on another screen is not a player list", () => {
    // Tees and their yardages, for instance. Up to 1.5.5 this read as a round with four players.
    const tees = [line("Black 7,040 yds", 60, 200), line("Blue 6,612 yds", 60, 250), line("White 6,105 yds", 60, 300), line("Red 5,210 yds", 60, 350)];
    const c = classify(tees, W, H);
    expect(c.playerCount).toBeNull();
    expect(c.rows).toEqual([]);
    // The screen is still called a round, as before, for the Export button and the idle clock.
    expect(c.kind).toBe("round");
  });

  it("never counts more than kiosks up to 1.5.5 did", () => {
    const lines = [...holeCard, ...playerList(4), line("Total 201 yds", 700, 500, 200), line("95 yds", 400, 620, 90)];
    const before = lines.filter((l) => l.x < W * 0.45 && l.y < H * 0.55 && /\b\d+(?:\.\d+)?\s*yds\b/i.test(l.text)).length;
    expect(before).toBe(6);
    expect(scoreboardRows(lines, W, H)).toHaveLength(4);
  });

  it("still recognises the other screens", () => {
    expect(classify([line("ROUND SETTINGS", 800, 40), line("Change Team / Color", 300, 300), line("Change Team / Color", 300, 380), line("Empty Slot", 300, 460), line("Select Team / Color", 300, 460)], W, H)).toMatchObject({ kind: "setup", playerCount: 2 });
    expect(classify([line("DRIVING RANGE DISTANCE", 40, 40), line("SIDE SPIN", 40, 200)], W, H).kind).toBe("range");
    expect(classify([line("WELCOME", 900, 100)], W, H).kind).toBe("menu");
    expect(classify([line("something else", 900, 600)], W, H)).toMatchObject({ kind: "unknown", playerCount: null });
  });
});

describe("supportedCount: the number a round's readings agree on", () => {
  const hist = (counts: number[]) => {
    const h = new Array(17).fill(0);
    for (const c of counts) h[c]++;
    return h;
  };

  it("is the count itself when every reading agrees", () => {
    expect(supportedCount(hist([2, 2, 2, 2, 2, 2, 2, 2]))).toBe(2);
  });

  it("ignores something extra on screen in some of the readings", () => {
    // Two players; a third "row" in 6 readings out of 10.
    expect(supportedCount(hist([2, 3, 3, 2, 3, 3, 2, 3, 3, 2]))).toBe(2);
  });

  it("sets aside a single reading that missed a row", () => {
    expect(supportedCount(hist([4, 4, 3, 4, 4, 4, 4, 4]))).toBe(4);
  });

  it("has no answer without readings", () => {
    expect(supportedCount(hist([]))).toBeNull();
  });
});

describe("RoundTracker: when a round's count is believed", () => {
  /** Feed readings 2.5 s apart, starting at `t`; returns the time after the last one. */
  const feed = (r: RoundTracker, counts: (number | null)[], t = 0, stepMs = 2500) => {
    for (const c of counts) {
      r.note(c, t);
      t += stepMs;
    }
    return t;
  };

  it("has no count until the round has been read for long enough", () => {
    const r = new RoundTracker();
    feed(r, new Array(SETTLE_MIN_READINGS).fill(3)); // enough readings, but only ~17 s of them
    expect(r.count).toBeNull();
    expect(r.settling(20_000)).toBe(true);
    // Time alone is not enough either: one more reading, 45 s after the first, settles it.
    r.note(3, SETTLE_MIN_MS);
    expect(r.count).toBe(3);
    expect(r.settling(SETTLE_MIN_MS)).toBe(false);
  });

  it("needs the readings as well as the time", () => {
    const r = new RoundTracker();
    feed(r, [3, 3, 3], 0, 30_000); // 60 s, three readings
    expect(r.count).toBeNull();
  });

  it("does not let a reading later in the round raise the count", () => {
    const r = new RoundTracker();
    const t = feed(r, new Array(20).fill(2));
    expect(r.count).toBe(2);
    // An extra distance on screen for the rest of the round: two matching readings in a row were enough up to 1.5.5.
    feed(r, new Array(200).fill(3), t, 30_000);
    expect(r.count).toBe(2);
  });

  it("lets the count come down", () => {
    const r = new RoundTracker();
    let t = feed(r, new Array(20).fill(4));
    expect(r.count).toBe(4);
    t = feed(r, new Array(4).fill(2), t, 30_000);
    expect(r.count).toBe(4); // 4 low readings of 24 are still set aside
    feed(r, new Array(4).fill(2), t, 30_000);
    expect(r.count).toBe(2);
  });

  it("settles on the players when something extra shows in part of the opening stretch", () => {
    const r = new RoundTracker();
    feed(r, [2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
    expect(r.count).toBe(2);
  });

  it("ignores scans where the player list was not readable", () => {
    const r = new RoundTracker();
    feed(r, [null, 2, null, null, 2, 2, null, 2, 2, 2, null, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
    expect(r.count).toBe(2);
  });

  it("starts over with every new round", () => {
    const r = new RoundTracker();
    expect(r.roundId).toBe(0);
    const t = feed(r, new Array(20).fill(2));
    const first = r.roundId;
    expect(first).toBeGreaterThan(0);
    r.end(); // the menu or Round Settings was seen
    expect(r.roundId).toBe(0);
    expect(r.count).toBeNull();
    feed(r, new Array(20).fill(4), t);
    expect(r.roundId).toBeGreaterThan(first);
    expect(r.count).toBe(4);
  });

  it("stops asking for fast scans when a round never shows a player list", () => {
    const r = new RoundTracker();
    r.note(null, 0);
    expect(r.settling(60_000)).toBe(true);
    expect(r.settling(4 * 60_000)).toBe(false);
  });
});

describe("RoundOwner: whose round it is", () => {
  it("ties a round to the reservation being played when it began", () => {
    const o = new RoundOwner();
    expect(o.owns("booking-a", 0)).toBe(false); // no round on screen
    expect(o.owns("booking-a", 1)).toBe(true);
    expect(o.owns("booking-a", 1)).toBe(true);
  });

  it("does not hold the previous group's round against the next member", () => {
    const o = new RoundOwner();
    expect(o.owns("booking-a", 1)).toBe(true);
    // Booking B starts; A's round is still on the screen.
    expect(o.owns("booking-b", 1)).toBe(false);
    expect(o.owns("booking-b", 1)).toBe(false);
    // B goes back to the menu and starts a round of their own.
    expect(o.owns("booking-b", 0)).toBe(false);
    expect(o.owns("booking-b", 2)).toBe(true);
  });

  it("does not count a round that began with nobody to count", () => {
    const o = new RoundOwner();
    expect(o.owns(null, 1)).toBe(false); // an admin, or a reservation with no limit
    expect(o.owns("booking-a", 1)).toBe(false);
    expect(o.owns("booking-a", 2)).toBe(true);
  });
});
