import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = {
  league: { findUnique: vi.fn() },
  leagueWeek: { findMany: vi.fn() },
  location: { findUnique: vi.fn() },
};
vi.mock("@/lib/db", () => ({ getPrisma: () => db }));

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kioskCheck, kioskSubmit } from "./league.service";
import { footRow1, GUSTIN, gustinCard, type Cell } from "@/lib/league/gspro-card.fixture";

/** The Winter League and its first week as they stand in production (23 Dec 2026). */
const LEAGUE = { id: "league_season_2026", locationId: "clarksville", organizationId: null, gimmeDistanceFt: 10, mulligans: true, greenSpeed: "Normal", location: { id: "clarksville", name: "Clarksville", slug: "clarksville", timezone: "America/Chicago", organizationId: null } };
const WEEKS = [
  { id: "league_season_2026_w1", leagueId: LEAGUE.id, weekNumber: 1, courseName: "A.L. Gustin Golf Course", teeName: "Yellow", opensAt: new Date("2026-12-14T05:00:00Z"), deadlineAt: new Date("2026-12-28T04:59:59Z"), finalizedAt: null },
  { id: "league_season_2026_w2", leagueId: LEAGUE.id, weekNumber: 2, courseName: "Oakmont CC", teeName: "Green", opensAt: new Date("2026-12-28T05:00:00Z"), deadlineAt: new Date("2027-01-04T04:59:59Z"), finalizedAt: null },
];

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-23T17:00:00Z"));
  db.league.findUnique.mockResolvedValue(LEAGUE);
  db.leagueWeek.findMany.mockResolvedValue(WEEKS);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

const check = (lines: Parameters<typeof kioskCheck>[2], weekId = "league_season_2026_w1") => kioskCheck("clarksville", LEAGUE.id, lines, weekId);
const logged = () => warn.mock.calls.map((c) => String(c[0]));

describe("kioskCheck: the card the bays show", () => {
  it("passes Colin's A.L. Gustin card: gimmes 10 beside 'Wind: No Wind'", async () => {
    for (const footer of ["rows", "cells", "columns"] as const) {
      const r = await check(gustinCard({ footer }));
      expect(r.hard, footer).toEqual([]);
      expect(r).toMatchObject({ ok: true, isScorecard: true, cardNames: ["COLIN"], settings: { gimmeFt: 10, mulligans: true }, course: { expected: "A.L. Gustin Golf Course", found: true }, soft: [] });
    }
    expect(logged()).toEqual([]);
  });

  it("passes any gimme distance under 10 ft, and gimmes off", async () => {
    for (const shown of ["Gimmes: 9", "Gimmes: 8", "Gimmes: 5", "Gimmes: 3", "Gimmes: 1", "Gimmes: Off"]) {
      const r = await check(gustinCard({ row1: footRow1(shown) }));
      expect(r.hard, shown).toEqual([]);
      expect(r.ok, shown).toBe(true);
    }
    expect(logged()).toEqual([]);
  });

  it("rejects gimmes over 10 ft and logs what the kiosk read", async () => {
    const lines = gustinCard({ row1: footRow1("Gimmes: 15") });
    const r = await check(lines);
    expect(r.ok).toBe(false);
    expect(r.isScorecard).toBe(true);
    expect(r.hard).toEqual(["Gimmes must be 10 ft or less (card shows 15 ft)."]);
    const out = logged();
    expect(out[0]).toMatch(new RegExp(`^\\[league\\] check turned a card away \\(week 1, read \\w+, ${lines.length} lines\\): Gimmes must be 10 ft or less \\(card shows 15 ft\\)\\.$`));
    expect(out.slice(1).join("\n")).toContain("Gimmes: 15 Wind: No Wind");
    expect(out.slice(1).join("\n")).toContain("COLIN 5 4 4 4 4 4 4 5 5 39");
  });

  it("a card on another week's course is still rejected", async () => {
    const r = await check(gustinCard(), "league_season_2026_w2");
    expect(r.ok).toBe(false);
    expect(r.hard.join(" ")).toMatch(/isn't for Oakmont CC/);
  });

  it("says so, and logs the read, when the score row cannot be read", async () => {
    // Every other cell of the row missing from the read.
    const colin: Cell[] = GUSTIN.colin.filter((_, i) => i === 0 || i % 2 === 1);
    const r = await check(gustinCard({ colin }));
    expect(r).toMatchObject({ ok: false, isScorecard: false, cardNames: [], hard: [], settings: { gimmeFt: 10 } });
    expect(logged()[0]).toMatch(/check turned a card away \(week 1, read \w+, \d+ lines\): No player row could be read\.$/);
    expect(logged().length).toBeGreaterThan(1);
  });

  it("nothing on screen, or no lines at all, is not a scorecard and does not throw", async () => {
    expect(await check([])).toMatchObject({ ok: false, isScorecard: false });
    expect(await check(undefined as unknown as [])).toMatchObject({ ok: false, isScorecard: false });
  });
});

describe("kioskCheck: what the kiosk's own reader returns for Colin's card", () => {
  // bay-app/bench/card-rows/read: the answers of the kiosk's screen reader (Windows OCR), see lib/league/kiosk-card-read.test.ts.
  const dir = join(process.cwd(), "bay-app/bench/card-rows/read");
  const cards = readdirSync(dir).filter((f) => f.startsWith("gustin-") && f.endsWith(".json"));

  it("passes: a scorecard, Colin's row found, gimmes 10, the week's course", async () => {
    expect(cards.length).toBeGreaterThanOrEqual(6);
    for (const f of cards) {
      const { lines } = JSON.parse(readFileSync(join(dir, f), "utf8"));
      const r = await check(lines);
      expect(r.hard, f).toEqual([]);
      expect(r, f).toMatchObject({ ok: true, isScorecard: true, cardNames: ["COLIN"], settings: { gimmeFt: 10, mulligans: true }, course: { expected: "A.L. Gustin Golf Course", found: true } });
    }
    expect(logged()).toEqual([]);
  });
});

describe("kioskSubmit: a rejected card", () => {
  it("is turned away before anyone is looked up or charged, and the read is logged", async () => {
    const lines = gustinCard({ row1: footRow1("Gimmes: 15") });
    const r = await kioskSubmit("clarksville", { leagueId: LEAGUE.id, weekId: "league_season_2026_w1", imageBase64: "iVBORw0KGgo=", imageMime: "image/png", ocr: { w: 1920, h: 1200, lines }, entries: [{ phone: "5025550100", name: "Colin", play: "FREE" }] });
    expect(r).toMatchObject({ ok: false, rejected: true, rejectReasons: ["Gimmes must be 10 ft or less (card shows 15 ft)."] });
    expect(r.results).toEqual([{ phone: "5025550100", name: "Colin", status: "FAILED", code: "CARD_REJECTED", message: "Gimmes must be 10 ft or less (card shows 15 ft)." }]);
    expect(logged()[0]).toMatch(/^\[league\] submit turned a card away \(week 1, read \w+, \d+ lines\)/);
  });
});
