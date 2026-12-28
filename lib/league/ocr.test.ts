import { describe, expect, it } from "vitest";
import { checkSettings, courseAliases, courseOnCard, describeOcrLines, isPlaceholderCourse, parseScorecard, type OcrLine } from "./ocr";
import { bestNameMatch } from "./names";
import { COLIN_HOLES, footRow1, GUSTIN, GUSTIN_PAR, gustinCard, WINTER_LEAGUE, type Cell, type Layout } from "./gspro-card.fixture";

/** Build OCR lines for a GSPro-style card: header row, par row, player rows, settings footer. */
function cardLines(players: { name: string; holes: number[] }[], opts: { par?: number[]; settings?: string[] } = {}): OcrLine[] {
  const lines: OcrLine[] = [];
  const cols = ["HOLE", ...Array.from({ length: 9 }, (_, i) => String(i + 1)), "OUT", ...Array.from({ length: 9 }, (_, i) => String(i + 10)), "IN", "TOT"];
  let y = 100;
  lines.push({ text: cols.join(" "), x: 100, y, w: 1400, h: 24 });
  y += 40;
  if (opts.par) {
    const f = opts.par.slice(0, 9).reduce((a, b) => a + b, 0);
    const b = opts.par.slice(9).reduce((a, b) => a + b, 0);
    lines.push({ text: ["PAR", ...opts.par.slice(0, 9), f, ...opts.par.slice(9), b, f + b].join(" "), x: 100, y, w: 1400, h: 24 });
    y += 40;
  }
  for (const p of players) {
    const f = p.holes.slice(0, 9).reduce((a, b) => a + b, 0);
    const b = p.holes.slice(9).reduce((a, b) => a + b, 0);
    lines.push({ text: [p.name, ...p.holes.slice(0, 9), f, ...p.holes.slice(9), b, f + b].join(" "), x: 100, y, w: 1400, h: 24 });
    y += 40;
  }
  for (const s of opts.settings ?? []) {
    lines.push({ text: s, x: 100, y, w: 600, h: 20 });
    y += 30;
  }
  return lines;
}

const H = (front: number, back: number) => [...Array(9).fill(front), ...Array(9).fill(back)] as number[];
const PAR = [4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 3, 5, 4, 4];

describe("parseScorecard", () => {
  it("reads players, holes, totals and par from a header card", () => {
    const lines = cardLines([{ name: "Rob G", holes: H(4, 5) }, { name: "Alex", holes: H(5, 5) }], { par: PAR, settings: ["Mulligans: Off", "Gimmes: 10 ft", "Green Speed: Normal"] });
    const r = parseScorecard(lines);
    expect(r.isScorecard).toBe(true);
    expect(r.players.map((p) => p.name)).toEqual(["Rob G", "Alex"]);
    expect(r.players[0]!.front9).toBe(36);
    expect(r.players[0]!.back9).toBe(45);
    expect(r.players[0]!.total).toBe(81);
    expect(r.players[0]!.consistent).toBe(true);
    expect(r.players[1]!.total).toBe(90);
    expect(r.par).toEqual(PAR);
    expect(r.settings.mulligans).toBe(false);
    expect(r.settings.gimmeFt).toBe(10);
    expect(r.settings.greens?.toLowerCase()).toBe("normal");
  });

  it("flags inconsistent totals and reads cards without a header row", () => {
    const holes = H(4, 4);
    const lines: OcrLine[] = [{ text: ["Sam", ...holes.slice(0, 9), 36, ...holes.slice(9), 36, 99].join(" "), x: 0, y: 0, w: 1000, h: 20 }];
    const r = parseScorecard(lines);
    expect(r.players).toHaveLength(1);
    expect(r.players[0]!.total).toBe(72);
    expect(r.players[0]!.totalCell).toBe(99);
    expect(r.players[0]!.consistent).toBe(false);
    expect(r.warnings.some((w) => /do not match/.test(w))).toBe(true);
  });

  it("detects mulligans ON", () => {
    const r = parseScorecard(cardLines([{ name: "Rob", holes: H(4, 4) }], { settings: ["Mulligans: 3 per round"] }));
    expect(r.settings.mulligans).toBe(true);
  });

  it("is not a scorecard when there are no player rows", () => {
    const r = parseScorecard([{ text: "Main Menu", x: 0, y: 0, w: 100, h: 20 }, { text: "Play Golf", x: 0, y: 30, w: 100, h: 20 }]);
    expect(r.isScorecard).toBe(false);
    expect(r.players).toHaveLength(0);
  });
});

describe("checkSettings", () => {
  const required = { mulligans: false, gimmeDistanceFt: 10 };
  it("passes when the card shows mulligans off and 10 ft gimmes", () => {
    const c = checkSettings({ mulligans: false, gimmeFt: 10, gimmeOff: false, greens: "Normal", raw: [] }, required);
    expect(c.ok).toBe(true);
    expect(c.hard).toEqual([]);
  });
  it("never fails a card: mulligans on or gimmes longer than the league's are a note for staff", () => {
    const m = checkSettings({ mulligans: true, gimmeFt: 10, gimmeOff: false, greens: null, raw: [] }, required);
    expect(m).toMatchObject({ ok: true, hard: [], soft: ["The card shows mulligans ON; the league plays with mulligans off."] });
    const g = checkSettings({ mulligans: false, gimmeFt: 12, gimmeOff: false, greens: null, raw: [] }, required);
    expect(g).toMatchObject({ ok: true, hard: [], soft: ["The card shows gimmes at 12 ft; the league plays 10 ft or less."] });
    const both = checkSettings({ mulligans: true, gimmeFt: 30, gimmeOff: false, greens: "Fast", raw: [] }, { ...required, greenSpeed: "Normal" });
    expect(both).toMatchObject({ ok: true, hard: [] });
    expect(both.soft).toHaveLength(3);
  });
  it("passes any gimme distance up to the league's, and gimmes off", () => {
    for (const gimmeFt of [10, 9, 8, 5, 3, 2.5, 1]) {
      const c = checkSettings({ mulligans: false, gimmeFt, gimmeOff: false, greens: null, raw: [] }, required);
      expect(c.hard, `${gimmeFt} ft`).toEqual([]);
      expect(c.ok).toBe(true);
    }
    expect(checkSettings({ mulligans: false, gimmeFt: 0, gimmeOff: true, greens: null, raw: [] }, required).ok).toBe(true);
    for (const gimmeFt of [10.5, 11, 15, 20]) {
      const c = checkSettings({ mulligans: false, gimmeFt, gimmeOff: false, greens: null, raw: [] }, required);
      expect(c.ok, `${gimmeFt} ft`).toBe(true);
      expect(c.soft, `${gimmeFt} ft`).toEqual([`The card shows gimmes at ${gimmeFt} ft; the league plays 10 ft or less.`]);
    }
  });
  it("soft-warns when a setting is not visible", () => {
    const c = checkSettings({ mulligans: null, gimmeFt: null, gimmeOff: null, greens: null, raw: [] }, required);
    expect(c.ok).toBe(true);
    expect(c.soft).toHaveLength(2);
  });
});

describe("bestNameMatch", () => {
  const cands = [{ names: ["Rob G", "Robert Gilliam"] }, { names: ["Alex P", "Alex Park"] }, { names: ["Sam T"] }];
  it("matches typed names to card names loosely", () => {
    expect(bestNameMatch("rob g", cands, (c) => c.names)?.match).toBe(cands[0]);
    expect(bestNameMatch("Alex Park", cands, (c) => c.names)?.match).toBe(cands[1]);
    expect(bestNameMatch("ROB  G.", cands, (c) => c.names)?.match).toBe(cands[0]);
  });
  it("returns null when nothing is close", () => {
    expect(bestNameMatch("Zelda Q", cands, (c) => c.names)).toBeNull();
  });
});

describe("course check", () => {
  it("treats TBA / TBD / empty as placeholders", () => {
    expect(isPlaceholderCourse("Course TBA")).toBe(true);
    expect(isPlaceholderCourse("TBD")).toBe(true);
    expect(isPlaceholderCourse("")).toBe(true);
    expect(isPlaceholderCourse(null)).toBe(true);
    expect(isPlaceholderCourse("Pebble Beach")).toBe(false);
  });
  it("finds the scheduled course however GSPro spells it", () => {
    expect(courseOnCard("Pebble Beach", ["Pebble Beach Golf Links - Blue Tees", "1 2 3"])).toBe(true);
    expect(courseOnCard("Pebble Beach", ["PEBBLE BEACH GL"])).toBe(true);
    expect(courseOnCard("Pebble Beach", ["PebbleBeach_GSP"])).toBe(true);
    expect(courseOnCard("Pebble Beach", ["Pebb1e Beach"])).toBe(true);
    expect(courseOnCard("Pebble Beach Golf Links", ["Pebble Beach"])).toBe(true);
  });
  it("rejects a different course", () => {
    expect(courseOnCard("Pebble Beach", ["Bootleggers"])).toBe(false);
    expect(courseOnCard("Pebble Beach", ["Spyglass Hill", "Beach Road"])).toBe(false);
    expect(courseOnCard("Pebble Beach", [])).toBe(false);
  });
});

describe("checkSettings when mulligans are allowed (misread only)", () => {
  const required = { mulligans: true, gimmeDistanceFt: 10 };
  it("accepts the card whether mulligans show on, off or not at all", () => {
    for (const mulligans of [true, false, null]) {
      const c = checkSettings({ mulligans, gimmeFt: 10, gimmeOff: false, greens: null, raw: [] }, required);
      expect(c.ok).toBe(true);
      expect(c.hard).toEqual([]);
      expect(c.soft.some((x) => /mulligan/i.test(x))).toBe(false);
    }
  });
  it("notes gimmes longer than the league's, and does not reject them", () => {
    expect(checkSettings({ mulligans: true, gimmeFt: 12, gimmeOff: false, greens: null, raw: [] }, required)).toMatchObject({ ok: true, hard: [], soft: ["The card shows gimmes at 12 ft; the league plays 10 ft or less."] });
  });
});

describe("courseOnCard: the 2026-27 season's courses", () => {
  it("a name with a second name in brackets matches on either", () => {
    expect(courseAliases("DPC Sodgrass (TPC Sawgrass)")).toEqual(["DPC Sodgrass", "TPC Sawgrass"]);
    expect(courseAliases("Oakmont CC")).toEqual(["Oakmont CC"]);
    expect(courseOnCard("DPC Sodgrass (TPC Sawgrass)", ["DPC Sodgrass - Blue"])).toBe(true);
    expect(courseOnCard("DPC Sodgrass (TPC Sawgrass)", ["TPC Sawgrass Stadium"])).toBe(true);
    expect(courseOnCard("DPC Pebble (Pebble Beach)", ["DPC Pebble"])).toBe(true);
    expect(courseOnCard("DPC Pebble (Pebble Beach)", ["Pebble Beach Golf Links"])).toBe(true);
    expect(courseOnCard("DPC Pebble (Pebble Beach)", ["DPC Sodgrass"])).toBe(false);
  });
  it("initials and apostrophes don't have to be read exactly", () => {
    expect(courseOnCard("A.L. Gustin Golf Course", ["A.L. Gustin Golf Course"])).toBe(true);
    expect(courseOnCard("A.L. Gustin Golf Course", ["AL Gustin GC"])).toBe(true);
    expect(courseOnCard("A.L. Gustin Golf Course", ["Gustin Golf Course"])).toBe(true);
    expect(courseOnCard("Hell's Point", ["Hell's Point"])).toBe(true);
    expect(courseOnCard("Hell's Point", ["Hells Point Golf Club"])).toBe(true);
    expect(courseOnCard("Hell's Point", ["Hell’s Point"])).toBe(true);
    expect(courseOnCard("Hell's Point", ["Point Hardy"])).toBe(false);
  });
  it("matches every scheduled course to itself and to no other week's course", () => {
    const season = [
      "A.L. Gustin Golf Course", "Oakmont CC", "Arizona National Golf Club", "Torrey South", "Abacus Golf Club", "DPC Sodgrass (TPC Sawgrass)", "Cabot Cliffs", "Austin Golf Club", "The Glades GC",
      "March Golf Club", "Northern Bear Golf Club", "Hell's Point", "Salobre Old Course", "Medalist Golf Club", "Norwegian Lights", "DPC Pebble (Pebble Beach)", "Adare Manor Golf Club",
    ];
    for (const expected of season) {
      for (const shown of season) {
        // What GSPro would show for that week: the first name, without the bracketed one.
        const card = [courseAliases(shown)[0]!, "HOLE 1 2 3 4 5 6 7 8 9 OUT"];
        expect(courseOnCard(expected, card), `${expected} vs card "${card[0]}"`).toBe(expected === shown);
      }
    }
    expect(courseOnCard("Torrey South", ["Torrey Pines South Course"])).toBe(true);
    expect(courseOnCard("Torrey South", ["Torrey Pines North"])).toBe(false);
  });
});

describe("a card showing mulligans ON is accepted when the league allows them", () => {
  const allowed = { mulligans: true, gimmeDistanceFt: 10, greenSpeed: null };
  const verdict = (settings: string[]) => {
    const r = parseScorecard(cardLines([{ name: "Rob G", holes: H(4, 5) }], { par: PAR, settings }));
    return { settings: r.settings, check: checkSettings(r.settings, allowed) };
  };
  it.each([
    [["Mulligans: On", "Gimmes: 10 ft"]],
    [["Gimmes: 10 ft", "Mulligans: On"]],
    [["Gimmes: 10 ft", "Mulligans: Yes"]],
    [["Gimmes: 10 ft", "Mulligans: Unlimited"]],
    [["Gimmes: 10 ft", "Mulligans: 3 per round"]],
    [["Gimmes: 10", "Mulligans: 3"]],
    [["Gimmes 10'", "Mulligans Enabled", "Green Speed: Normal"]],
    [["Gimmes: 10ft Mulligans: On Greens: Normal"]],
    [["Gimmes", "Mulligans", "10 ft", "On"]],
    [["Mulligans: On"]],
    [[] as string[]],
  ])("%j", (settings) => {
    const v = verdict(settings);
    expect(v.check.hard).toEqual([]);
    expect(v.check.ok).toBe(true);
  });
  it("mulligans shown off after the gimme line are not read as gimmes off", () => {
    for (const word of ["Off", "No", "None"]) {
      const v = verdict(["Gimmes: 10 ft", `Mulligans: ${word}`]);
      expect(v.settings.gimmeFt).toBe(10);
      expect(v.settings.mulligans).toBe(false);
      expect(v.check.ok).toBe(true);
    }
  });
  it("gimmes longer than 10 ft are noted, not rejected; shorter ones and off pass without a note", () => {
    expect(verdict(["Gimmes: 15 ft", "Mulligans: On"]).check).toMatchObject({ ok: true, hard: [], soft: ["The card shows gimmes at 15 ft; the league plays 10 ft or less."] });
    expect(verdict(["Gimmes: 12", "Mulligans: On"]).check).toMatchObject({ ok: true, hard: [], soft: ["The card shows gimmes at 12 ft; the league plays 10 ft or less."] });
    expect(verdict(["Gimmes: 6 ft", "Mulligans: On"]).check.ok).toBe(true);
    const off = verdict(["Gimmes: Off", "Mulligans: On"]);
    expect(off.settings.gimmeOff).toBe(true);
    expect(off.settings.gimmeFt).toBe(0);
    expect(off.check.ok).toBe(true);
  });
});

describe("the GSPro scorecard as the bays show it", () => {
  const layouts: ["rows" | "cells", Layout][] = [["rows", "rows"], ["rows", "cells"], ["rows", "columns"], ["cells", "rows"], ["cells", "cells"], ["cells", "columns"]];

  it.each(layouts)("reads the round and passes the card (table by %s, footer by %s)", (table, footer) => {
    const lines = gustinCard({ table, footer });
    const r = parseScorecard(lines);
    expect(r.players.map((p) => p.name)).toEqual(["COLIN"]);
    expect(r.players[0]!.holes).toEqual(COLIN_HOLES);
    expect([r.players[0]!.front9, r.players[0]!.back9, r.players[0]!.total]).toEqual([39, 42, 81]);
    expect(r.players[0]!.consistent).toBe(true);
    expect(r.par).toEqual(GUSTIN_PAR);
    expect(courseOnCard("A.L. Gustin Golf Course", lines)).toBe(true);
    // "Gimmes: 10" sits beside "Wind: No Wind": the wind's "No" is not gimmes off.
    expect(r.settings.gimmeFt).toBe(10);
    expect(r.settings.gimmeOff).toBe(false);
    expect(r.settings.mulligans).toBe(true);
    const c = checkSettings(r.settings, WINTER_LEAGUE);
    expect(c.hard).toEqual([]);
    expect(c.ok).toBe(true);
  });

  it.each(["rows", "cells", "columns"] as Layout[])("reads whatever gimme distance the footer shows (footer by %s)", (footer) => {
    const read = (gimmes: string) => parseScorecard(gustinCard({ footer, row1: footRow1(gimmes) })).settings;
    for (const [shown, ft] of [["Gimmes: 10", 10], ["Gimmes: 8", 8], ["Gimmes: 3", 3], ["Gimmes: 5 ft", 5], ["Gimmes: 10ft", 10], ["Gimmes: 10'", 10], ["Gimmes: 2.5", 2.5], ["Gimmes: 15", 15], ["Gimmes 10", 10], ["Gimmes : 10", 10], ["Gimme Distance: 10", 10]] as [string, number][]) {
      expect(read(shown).gimmeFt, shown).toBe(ft);
      expect(read(shown).gimmeOff, shown).toBe(false);
    }
    // Digits the screen reader confuses with letters.
    for (const shown of ["Gimmes: 1O", "Gimmes: lO", "Gimmes: IO", "Gimmes: 10|"]) expect(read(shown).gimmeFt, shown).toBe(10);
    for (const shown of ["Gimmes: Off", "Gimmes: None", "Gimmes: No", "Gimmes: Disabled", "Gimmes: 0"]) {
      expect(read(shown).gimmeFt, shown).toBe(0);
      expect(read(shown).gimmeOff, shown).toBe(true);
    }
  });

  it.each(["rows", "cells", "columns"] as Layout[])("10 ft and under pass without a note; over 10 ft passes with one (footer by %s)", (footer) => {
    const verdict = (gimmes: string) => checkSettings(parseScorecard(gustinCard({ footer, row1: footRow1(gimmes) })).settings, WINTER_LEAGUE);
    for (const shown of ["Gimmes: 10", "Gimmes: 9", "Gimmes: 8", "Gimmes: 5", "Gimmes: 3", "Gimmes: 1", "Gimmes: Off"]) expect(verdict(shown), shown).toMatchObject({ ok: true, hard: [], soft: [] });
    expect(verdict("Gimmes: 11")).toMatchObject({ ok: true, hard: [], soft: ["The card shows gimmes at 11 ft; the league plays 10 ft or less."] });
    expect(verdict("Gimmes: 15")).toMatchObject({ ok: true, hard: [], soft: ["The card shows gimmes at 15 ft; the league plays 10 ft or less."] });
  });

  it.each(["rows", "cells", "columns"] as Layout[])("a gimme value that was not read is 'not visible', never a neighbour's value (footer by %s)", (footer) => {
    for (const shown of ["Gimmes:", "Gimmes", "Gimmes: ~"]) {
      const s = parseScorecard(gustinCard({ footer, row1: footRow1(shown) })).settings;
      expect(s.gimmeFt, shown).toBeNull();
      const c = checkSettings(s, WINTER_LEAGUE);
      expect(c.ok).toBe(true);
      expect(c.soft).toEqual(["Gimme distance not visible on this screen."]);
    }
  });

  it("finds the eighteen by the OUT and IN cells when a stray mark is read as a number", () => {
    // The icon beside the name read as "0", and a stray "1" after the card's +/- cell.
    const colin: Cell[] = [GUSTIN.colin[0]!, ["0", 236], ...GUSTIN.colin.slice(1), ["1", 1010]];
    for (const table of ["rows", "cells"] as const) {
      const r = parseScorecard(gustinCard({ table, colin }));
      expect(r.players.map((p) => p.name), table).toEqual(["COLIN"]);
      expect(r.players[0]!.holes).toEqual(COLIN_HOLES);
      expect(r.players[0]!.total).toBe(81);
      expect(r.players[0]!.consistent).toBe(true);
    }
  });

  it("does not invent a round when holes are missing from the read", () => {
    const withoutLast = GUSTIN.colin.filter(([t, x]) => !(t === "6" && x === 902));
    for (const table of ["rows", "cells"] as const) expect(parseScorecard(gustinCard({ table, colin: withoutLast })).players).toEqual([]);
  });
});

describe("describeOcrLines", () => {
  it("lists every line with its box, in chunks", () => {
    const lines = gustinCard();
    const one = describeOcrLines(lines, 100_000);
    expect(one).toHaveLength(1);
    expect(one[0]!.split(" ¦ ")).toHaveLength(lines.length);
    expect(one[0]).toContain("Gimmes: 10 Wind: No Wind");
    expect(one[0]).toMatch(/\d+,\d+,\d+,\d+ COLIN 5 4 4 4 4 4 4 5 5 39 3 4 5 4 5 5 5 5 6 42 81 \+11/);
    const many = describeOcrLines(lines, 300);
    expect(many.length).toBeGreaterThan(1);
    expect(many.join(" ¦ ")).toBe(one[0]);
  });
  it("copes with anything a kiosk might send", () => {
    expect(describeOcrLines(undefined)).toEqual([]);
    expect(describeOcrLines("nope")).toEqual([]);
    expect(describeOcrLines([null, { text: "x" }, { x: 1, y: 2, w: 3, h: 4 }])).toEqual(["?,?,?,?  ¦ ?,?,?,? x ¦ 1,2,3,4 "]);
  });
});
