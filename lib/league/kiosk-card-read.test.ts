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
 *
 * The bay-* pictures are drawn from the first real read of a bay (27 Dec 2026, see
 * bay-read-2026-12-27.fixture.ts and bench/card-rows/make-bay-card.py): the same places on a
 * 1920 x 1200 screen, a badge left of each name, a statistics panel right beside the card, and
 * scores marked three ways (filled circle and whole-cell fills; outlines; filled shapes smaller
 * than the cell). In two of them the reader was made to forget the line with the first player's
 * name, which is what the real read lacked. The bay3-* pictures add a third player with a 10,
 * an 11 and a hole in one, so two-digit scores and a 1 sit inside the marks too.
 */
const DIR = join(process.cwd(), "bay-app/bench/card-rows/read");
type Read = { ok: boolean; w: number; h: number; lines: OcrLine[]; rows: { plain: number; skipped?: string; forgot?: string; rows?: { row: string; numbers: number; read: number; tries: number; cells?: number }[] } };
const reads = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ name: f.replace(/\.json$/, ""), read: JSON.parse(readFileSync(join(DIR, f), "utf8").replace(/^\uFEFF/, "")) as Read }));

const PAR = [5, 3, 4, 4, 3, 4, 4, 4, 4, 3, 4, 5, 3, 4, 4, 4, 4, 4];
const COLIN = [5, 4, 4, 4, 4, 4, 4, 5, 5, 3, 4, 5, 4, 5, 5, 5, 5, 6];
const MIKE = [4, 2, 3, 5, 3, 4, 6, 4, 4, 2, 4, 7, 3, 4, 3, 5, 4, 4];
const JEN = [10, 8, 7, 6, 5, 9, 4, 5, 6, 5, 6, 8, 1, 7, 6, 5, 11, 6];
const SAM = [3, 4, 4, 5, 3, 5, 5, 5, 4, 3, 3, 6, 3, 4, 5, 4, 5, 4];
const ROGER = [6, 4, 5, 6, 5, 6, 5, 6, 6, 4, 5, 7, 4, 5, 4, 5, 5, 5];

describe("the kiosk's read of a scorecard, through the server's parser", () => {
  it("has the bench reads to work on", () => {
    expect(reads.filter((r) => r.name.startsWith("gustin-")).length).toBeGreaterThanOrEqual(6);
    expect(reads.filter((r) => r.name.startsWith("group-")).length).toBeGreaterThanOrEqual(4);
    expect(reads.filter((r) => r.name.startsWith("bay3-")).length).toBeGreaterThanOrEqual(3);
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

  for (const { name, read } of reads.filter((r) => r.name.startsWith("bay-"))) {
    const forgot = !!read.rows.forgot;
    it(`${name}: the bay's screen, Sam's 75 and Roger's 93${forgot ? ", Sam's name not read" : ""}`, () => {
      const card = parseScorecard(read.lines);
      expect(card.isScorecard).toBe(true);
      expect(card.par).toEqual(PAR);
      // The badge left of a name is read as a letter before it ("O ROGER"); it is not part of the name.
      expect(card.players.map((p) => p.name)).toEqual([forgot ? "" : "SAM", "ROGER"]);
      expect(card.players.map((p) => p.holes)).toEqual([SAM, ROGER]);
      expect(card.players.map((p) => [p.outCell, p.inCell, p.total, p.consistent])).toEqual([[38, 37, 75, true], [49, 44, 93, true]]);
      expect(card.rows?.map((r) => [r.label, r.read])).toEqual([[forgot ? "" : "SAM", true], ["ROGER", true]]);
      expect(card.warnings).toEqual([]);
      expect(card.settings).toMatchObject({ gimmeFt: 10, mulligans: true });
    });
  }

  for (const { name, read } of reads.filter((r) => r.name.startsWith("bay3-"))) {
    it(`${name}: three players on the bay's screen, with a 10, an 11 and a 1 inside the marks`, () => {
      const card = parseScorecard(read.lines);
      expect(card.par).toEqual(PAR);
      expect(card.players.map((p) => p.name)).toEqual(["SAM", "ROGER", "JEN"]);
      expect(card.players.map((p) => p.holes)).toEqual([SAM, ROGER, JEN]);
      expect(card.players.map((p) => [p.outCell, p.inCell, p.total, p.consistent])).toEqual([[38, 37, 75, true], [49, 44, 93, true], [60, 55, 115, true]]);
      expect(card.rows?.map((r) => [r.label, r.read])).toEqual([["SAM", true], ["ROGER", true], ["JEN", true]]);
      expect(card.warnings).toEqual([]);
      // Jen has one par; in the filled-circle picture only her hole in one is in a circle, the rest fill their cells.
      expect(read.rows.rows![4]!.cells, name).toBe(/-disc-/.test(name) ? 1 : 17);
    });
  }

  it("the bay's screen: scores inside a circle or a box are read from the middle of their cell", () => {
    const bay = reads.filter((r) => r.name.startsWith("bay-"));
    expect(bay.length).toBeGreaterThanOrEqual(4);
    expect(bay.filter((r) => r.read.rows.forgot).length).toBeGreaterThanOrEqual(2);
    // Sam: an eagle, a birdie and eight bogeys are marked. Roger: every hole but the one par.
    for (const { name, read } of bay) {
      const [, , sam, roger] = read.rows.rows!;
      expect(sam!.row, name).toMatch(read.rows.forgot ? /^\?$/ : /SAM$/);
      expect(roger!.row, name).toMatch(/ROGER$/);
      if (/-(ring|box)-/.test(name)) expect([sam!.cells, roger!.cells], name).toEqual([10, 17]);
      // Whole-cell fills need no second look; the filled circles do.
      else expect([sam!.cells, roger!.cells], name).toEqual([2, undefined]);
    }
  });

  it("live-screen: the same read taken off a Windows screen showing Colin's card (bench live.ps1)", () => {
    const { read } = reads.find((r) => r.name === "live-screen")!;
    expect([read.w, read.h]).toEqual([1920, 1080]);
    const card = parseScorecard(read.lines);
    expect(card.par).toEqual(PAR);
    expect(card.players).toHaveLength(1);
    expect(card.players[0]).toMatchObject({ name: "COLIN", holes: COLIN, outCell: 39, inCell: 42, total: 81, consistent: true });
  });

  it("settles every number of every row it goes over, and stops one column after In", () => {
    for (const { name, read } of reads.filter((r) => r.name !== "not-a-card-1920")) {
      expect(read.rows.skipped, name).toBeUndefined();
      const rows = read.rows.rows ?? [];
      expect(rows.length, name).toBe(/^(group|bay3)-/.test(name) ? 5 : name.startsWith("bay-") ? 4 : 3);
      for (const r of rows) {
        // Hole: 18 + Out + In. Par and a player: those and the total. The to-par figure and
        // anything beside the card (the bay pictures have a panel of large numbers there) is past the table.
        // One exception: a three-digit total in a wide typeface reaches the edge and is left as the full pass had it (115).
        const cut = name === "bay3-box-verdana-1920" && /JEN$/.test(r.row);
        const scores = /^hole$/i.test(r.row) || cut ? 20 : 21;
        expect([r.numbers, r.read], `${name} ${r.row}`).toEqual([scores, scores]);
      }
    }
  });

  it("leaves a screen with no scorecard as the plain read had it", () => {
    const { read } = reads.find((r) => r.name === "not-a-card-1920")!;
    expect(read.rows).toEqual({ plain: read.lines.length, skipped: "no scorecard table found" });
    expect(parseScorecard(read.lines)).toMatchObject({ isScorecard: false, players: [] });
  });
});
