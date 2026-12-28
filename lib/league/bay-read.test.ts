import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkSettings, courseOnCard, parseScorecard, type OcrLine } from "./ocr";
import { BAY_READ_2026_12_27 } from "./bay-read-2026-12-27.fixture";
import { GUSTIN_PAR, gustinCard, WINTER_LEAGUE } from "./gspro-card.fixture";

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
    const none = read("not-a-card-1920.json");
    expect([none.rows, none.table, none.isScorecard]).toEqual([null, false, false]);
  });
});
