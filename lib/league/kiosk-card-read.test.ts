import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseScorecard, type OcrLine } from "./ocr";

/**
 * What the bay kiosk's screen reader really returns for a GSPro scorecard, given to the parser
 * the server uses on it.
 *
 * The files in bay-app/bench/card-rows/read are the answers of bay-app/resources/screen-ocr.ps1
 * (its `card` command, the one a league submission uses) for the pictures in cards/, read on
 * Windows with the Windows OCR engine by bay-app/bench/card-rows/run.ps1 (live-screen.json: by
 * live.ps1, off the screen itself). The pictures are stand-ins drawn from the bay photo of the
 * A.L. Gustin card, in several fonts and screen sizes; they are not GSPro screenshots.
 */
const DIR = join(process.cwd(), "bay-app/bench/card-rows/read");
type Read = { ok: boolean; w: number; h: number; lines: OcrLine[]; rows: { plain: number; skipped?: string; rows?: { row: string; numbers: number; read: number; tries: number }[] } };
const reads = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ name: f.replace(/\.json$/, ""), read: JSON.parse(readFileSync(join(DIR, f), "utf8").replace(/^\uFEFF/, "")) as Read }));

const PAR = [5, 3, 4, 4, 3, 4, 4, 4, 4, 3, 4, 5, 3, 4, 4, 4, 4, 4];
const COLIN = [5, 4, 4, 4, 4, 4, 4, 5, 5, 3, 4, 5, 4, 5, 5, 5, 5, 6];
const MIKE = [4, 2, 3, 5, 3, 4, 6, 4, 4, 2, 4, 7, 3, 4, 3, 5, 4, 4];
const JEN = [10, 8, 7, 6, 5, 9, 4, 5, 6, 5, 6, 8, 1, 7, 6, 5, 11, 6];

describe("the kiosk's read of a scorecard, through the server's parser", () => {
  it("has the bench reads to work on", () => {
    expect(reads.filter((r) => r.name.startsWith("gustin-")).length).toBeGreaterThanOrEqual(6);
    expect(reads.filter((r) => r.name.startsWith("group-")).length).toBeGreaterThanOrEqual(4);
    for (const { name, read } of reads) expect(read.ok, name).toBe(true);
  });

  for (const { name, read } of reads.filter((r) => r.name.startsWith("gustin-"))) {
    it(`${name}: Colin's 81, every hole`, () => {
      const card = parseScorecard(read.lines);
      expect(card.isScorecard).toBe(true);
      expect(card.par).toEqual(PAR);
      expect(card.players).toHaveLength(1);
      expect(card.players[0]).toMatchObject({ name: "COLIN", holes: COLIN, front9: 39, back9: 42, total: 81, outCell: 39, inCell: 42, consistent: true });
      expect(card.warnings).toEqual([]);
      expect(card.settings.gimmeFt).toBe(10);
    });
  }

  for (const { name, read } of reads.filter((r) => r.name.startsWith("group-"))) {
    it(`${name}: three players, with a 1, a 10 and an 11 among the scores`, () => {
      const card = parseScorecard(read.lines);
      expect(card.par).toEqual(PAR);
      // The little icon beside a name is sometimes read as a stray mark after it ("MIKE T e,").
      expect(card.players.map((p) => p.name.slice(0, 6).trim())).toEqual(["COLIN", "MIKE T", "JEN"]);
      expect(card.players.map((p) => p.holes)).toEqual([COLIN, MIKE, JEN]);
      expect(card.players.map((p) => [p.outCell, p.inCell, p.total])).toEqual([[39, 42, 81], [35, 36, 71], [60, 55, 115]]);
      expect(card.players.every((p) => p.consistent)).toBe(true);
      expect(card.warnings).toEqual([]);
    });
  }

  it("live-screen: the same read taken off a Windows screen showing Colin's card (bench live.ps1)", () => {
    const { read } = reads.find((r) => r.name === "live-screen")!;
    expect([read.w, read.h]).toEqual([1920, 1080]);
    const card = parseScorecard(read.lines);
    expect(card.par).toEqual(PAR);
    expect(card.players).toHaveLength(1);
    expect(card.players[0]).toMatchObject({ name: "COLIN", holes: COLIN, outCell: 39, inCell: 42, total: 81, consistent: true });
  });

  it("settles every number of every row it goes over (the to-par figure aside)", () => {
    for (const { name, read } of reads.filter((r) => r.name !== "not-a-card-1920")) {
      expect(read.rows.skipped, name).toBeUndefined();
      const rows = read.rows.rows ?? [];
      expect(rows.length, name).toBe(name.startsWith("group-") ? 5 : 3);
      for (const r of rows) {
        // Hole: 18 + Out + In. Par: those and the total. A player: those, the total and the to-par figure.
        const scores = /^hole$/i.test(r.row) ? 20 : 21;
        expect(r.numbers, `${name} ${r.row}`).toBe(/^(hole|par)$/i.test(r.row) ? scores : 22);
        expect(r.read, `${name} ${r.row}`).toBeGreaterThanOrEqual(scores);
      }
    }
  });

  it("leaves a screen with no scorecard as the plain read had it", () => {
    const { read } = reads.find((r) => r.name === "not-a-card-1920")!;
    expect(read.rows).toEqual({ plain: read.lines.length, skipped: "no scorecard table found" });
    expect(parseScorecard(read.lines)).toMatchObject({ isScorecard: false, players: [] });
  });
});
