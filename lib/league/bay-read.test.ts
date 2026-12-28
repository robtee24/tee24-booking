import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkSettings, courseOnCard, parseScorecard, type OcrLine } from "./ocr";
import { BAY_READ_2026_12_27 } from "./bay-read-2026-12-27.fixture";
import { bayReadWithRows } from "./bay-read-rows.fixture";
import { COLIN_HOLES, GUSTIN_PAR, gustinCard, WINTER_LEAGUE } from "./gspro-card.fixture";

/**
 * The first real read of a GSPro scorecard off a bay (27 Dec 2026). The card
 * was turned away that night with "No player row could be read". What the
 * server must make of it now: the card is up, it is the week's course, its
 * settings are fine, it shows two players, and neither player's scores were
 * read. That is a card for staff to enter, not one to refuse.
 */
describe("the real bay read of 27 Dec 2026", () => {
  const card = parseScorecard(BAY_READ_2026_12_27);

  it("is a scorecard for A.L. Gustin with its table found", () => {
    expect(BAY_READ_2026_12_27).toHaveLength(126);
    expect(card.isScorecard).toBe(true);
    expect(card.table).toBe(true);
    expect(card.par).toEqual(GUSTIN_PAR);
    expect(courseOnCard("A.L. Gustin Golf Course", BAY_READ_2026_12_27)).toBe(true);
  });

  it("reads the round settings: gimmes 10, mulligans on, and neither is a problem", () => {
    expect(card.settings).toMatchObject({ gimmeFt: 10, gimmeOff: false, mulligans: true });
    expect(checkSettings(card.settings, WINTER_LEAGUE)).toMatchObject({ ok: true, hard: [], soft: [] });
  });

  it("has no score it could read, and does not invent one", () => {
    expect(card.players).toEqual([]);
  });

  it("counts the two player rows under Hole / Par / Index / Distance, both unread", () => {
    // Row 1: only its bold totals were read (38, 37, 75), no name. Row 2: "{2B ROGER", in 44, total 93.
    expect(card.rows?.map((r) => [r.label, r.read])).toEqual([["", false], ["ROGER", false]]);
    // One row apart, the same step as the labels above them (about 51 px on this screen).
    expect(Math.round(card.rows![1]!.y - card.rows![0]!.y)).toBe(52);
  });

  it("takes nothing outside the table for a player row", () => {
    // The shot numbers at the right edge (1149, 4.4) and the footer (ROUND SETTINGS ...) sit at other heights or past the table.
    expect(card.rows).toHaveLength(2);
  });
});

describe("player rows counted on cards that are read", () => {
  it("the drawn card: one row, read", () => {
    for (const footer of ["rows", "cells", "columns"] as const) expect(parseScorecard(gustinCard({ table: "cells", footer })).rows?.map((r) => [r.label, r.read])).toEqual([["COLIN", true]]);
  });

  it("a read that merges each label into its row cannot be counted, and says so", () => {
    const c = parseScorecard(gustinCard({ table: "rows" }));
    expect(c.rows).toBeNull();
    expect(c.table).toBe(true);
    expect(c.players.map((p) => p.name)).toEqual(["COLIN"]);
  });

  it("the kiosk reader's answers for the bench pictures: every row counted once, every one read", () => {
    const dir = join(process.cwd(), "bay-app/bench/card-rows/read");
    const read = (f: string) => parseScorecard((JSON.parse(readFileSync(join(dir, f), "utf8").replace(/^\uFEFF/, "")) as { lines: OcrLine[] }).lines);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    for (const f of files.filter((f) => f.startsWith("gustin-") || f === "live-screen.json")) expect(read(f).rows?.map((r) => r.read), f).toEqual([true]);
    for (const f of files.filter((f) => f.startsWith("group-"))) expect(read(f).rows?.map((r) => r.read), f).toEqual([true, true, true]);
    for (const f of files.filter((f) => f.startsWith("bay-"))) expect(read(f).rows?.map((r) => r.read), f).toEqual([true, true]);
    for (const f of files.filter((f) => f.startsWith("bay3-"))) expect(read(f).rows?.map((r) => r.read), f).toEqual([true, true, true]);
    const none = read("not-a-card-1920.json");
    expect([none.rows, none.table, none.isScorecard]).toEqual([null, false, false]);
  });
});

describe("a row whose scores were read and whose name was not", () => {
  const card = gustinCard({ table: "cells" });
  const colin = card.filter((l) => l.text === "COLIN")[0]!;
  const scores = card.filter((l) => Math.abs(l.y - colin.y) < 4 && l !== colin);
  const at = (dy: number) => scores.map((l) => ({ ...l, y: l.y + dy }));

  it("is a player where a player's row is, straight under the table's labels", () => {
    const c = parseScorecard(card.filter((l) => l !== colin));
    expect(c.players.map((p) => [p.name, p.holes, p.outCell, p.inCell, p.total, p.consistent])).toEqual([["", COLIN_HOLES, 39, 42, 81, true]]);
    expect(c.rows?.map((r) => [r.label, r.read])).toEqual([["", true]]);
    expect(c.warnings).toEqual([]);
  });

  it("is not a player anywhere else on the screen", () => {
    // The same numbers again four rows further down (nothing between), and above the table.
    for (const dy of [4 * 57, -6 * 57]) {
      const c = parseScorecard([...card, ...at(dy)]);
      expect(c.players.map((p) => p.name), String(dy)).toEqual(["COLIN"]);
      expect(c.rows?.map((r) => [r.label, r.read]), String(dy)).toEqual([["COLIN", true]]);
    }
  });

  it("is a second player when it is the next row down", () => {
    const c = parseScorecard([...card, ...at(57)]);
    expect(c.players.map((p) => [p.name, p.total])).toEqual([["COLIN", 81], ["", 81]]);
    expect(c.rows?.map((r) => [r.label, r.read])).toEqual([["COLIN", true], ["", true]]);
  });

  it("is not a player when the rows of the table cannot be counted", () => {
    // Labels merged into their rows: no label column, so no saying where a player's row would be.
    const merged = gustinCard({ table: "rows" });
    const row = merged.find((l) => l.text.startsWith("COLIN"))!;
    const c = parseScorecard(merged.map((l) => (l === row ? { ...l, text: l.text.replace(/^COLIN /, ""), x: l.x + 120, w: l.w - 120 } : l)));
    expect(c.players).toEqual([]);
  });

  it("what the screen draws left of a name is not part of the name", () => {
    // The real read's second row: "{2B ROGER", starting 40 px left of the labels.
    const c = parseScorecard(card.map((l) => (l === colin ? { ...l, text: "{2B COLIN", x: l.x - 40, w: l.w + 40 } : l)));
    expect(c.players.map((p) => [p.name, p.total])).toEqual([["COLIN", 81]]);
    expect(c.rows?.map((r) => r.label)).toEqual(["COLIN"]);
  });
});

describe("the real bay read with both rows' scores filled in, as kiosk 1.5.13 is built to send it", () => {
  const card = parseScorecard(bayReadWithRows());

  it("the hole numbers of the real read sit where the filled-in scores were put", () => {
    const holeRow = BAY_READ_2026_12_27.filter((l) => /^\d{1,2}$/.test(l.text.trim()) && Math.abs(l.y + l.h / 2 - 311) < 6).sort((a, b) => a.x - b.x);
    expect(holeRow.map((l) => Number(l.text))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    holeRow.forEach((l, i) => expect(Math.abs(l.x + l.w / 2 - (i < 9 ? 480 + 60 * i : 1080 + 60 * (i - 9))), `hole ${i + 1}`).toBeLessThan(6));
  });

  it("reads two players: a row with no name (75) and Roger (93), without the badge before his name", () => {
    expect(card.players.map((p) => [p.name, p.outCell, p.inCell, p.total, p.totalCell, p.consistent])).toEqual([["", 38, 37, 75, null, true], ["ROGER", 49, 44, 93, null, true]]);
    expect(card.rows?.map((r) => [r.label, r.read])).toEqual([["", true], ["ROGER", true]]);
    expect(card.par).toEqual(GUSTIN_PAR);
    expect(card.warnings).toEqual([]);
  });

  it("with the letter O still on hole 11 (the score inside the circle not read), the first row stays unread and nothing is invented", () => {
    const withO = [...bayReadWithRows().filter((l) => !(l.y === 509 && Math.abs(l.x + l.w / 2 - 1140) < 6)), ...BAY_READ_2026_12_27.filter((l) => l.text === "O" && l.w === 40)];
    const c = parseScorecard(withO);
    expect(c.players.map((p) => p.name)).toEqual(["ROGER"]);
    expect(c.rows?.map((r) => [r.label, r.read])).toEqual([["", false], ["ROGER", true]]);
  });
});
