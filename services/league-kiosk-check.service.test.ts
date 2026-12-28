import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = {
  league: { findUnique: vi.fn() },
  leagueWeek: { findMany: vi.fn() },
  location: { findUnique: vi.fn() },
  // The rest is what a submission touches once a card is let through.
  $queryRaw: vi.fn(),
  member: { findMany: vi.fn(), findUnique: vi.fn() },
  paymentMethod: { findFirst: vi.fn() },
  leaguePlayer: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  leagueScore: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  leagueEntry: { findUnique: vi.fn(), upsert: vi.fn() },
  leagueScorecardImage: { create: vi.fn(), delete: vi.fn() },
  leaguePendingCard: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  auditLog: { create: vi.fn() },
  adminNotification: { create: vi.fn() },
};
vi.mock("@/lib/db", () => ({ getPrisma: () => db }));
// Nothing here may reach the card processor: a submission in these tests must never charge.
const billing = vi.hoisted(() => ({ createInvoice: vi.fn(), chargeInvoiceWithDefaultCard: vi.fn(), refundCharge: vi.fn(), writeOffInvoice: vi.fn() }));
vi.mock("@/services/billing.service", () => billing);

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kioskCheck, kioskSubmit } from "./league.service";
import { footRow1, GUSTIN, gustinCard, type Cell } from "@/lib/league/gspro-card.fixture";
import { BAY_READ_2026_12_27 } from "@/lib/league/bay-read-2026-12-27.fixture";

/** The Winter League and its first week as they stand in production (23 Dec 2026). */
const LEAGUE = { id: "league_season_2026", locationId: "clarksville", organizationId: null, status: "ACTIVE", name: "Tee24 Winter League", weeklyFeeCents: 1000, minorAge: 18, gimmeDistanceFt: 10, mulligans: true, greenSpeed: "Normal", location: { id: "clarksville", name: "Clarksville", slug: "clarksville", timezone: "America/Chicago", organizationId: null } };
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

  it("does not stop a card for gimmes over 10 ft: it passes with a note", async () => {
    for (const shown of ["Gimmes: 11", "Gimmes: 15", "Gimmes: 30"]) {
      const r = await check(gustinCard({ row1: footRow1(shown) }));
      expect(r, shown).toMatchObject({ ok: true, isScorecard: true, hard: [], cardNames: ["COLIN"] });
      expect(r.soft, shown).toEqual([`The card shows gimmes at ${shown.slice(8)} ft; the league plays 10 ft or less.`]);
    }
    expect(logged()).toEqual([]);
  });

  it("does not stop a card for mulligans on, in a league that plays with them off", async () => {
    db.league.findUnique.mockResolvedValue({ ...LEAGUE, mulligans: false });
    const r = await check(gustinCard());
    expect(r).toMatchObject({ ok: true, isScorecard: true, hard: [], settings: { mulligans: true }, soft: ["The card shows mulligans ON; the league plays with mulligans off."] });
    expect(logged()).toEqual([]);
  });

  it("a card on another week's course is still rejected", async () => {
    const r = await check(gustinCard(), "league_season_2026_w2");
    expect(r.ok).toBe(false);
    expect(r.hard.join(" ")).toMatch(/isn't for Oakmont CC/);
    expect(logged()[0]).toMatch(/^\[league\] check turned a card away \(week 2, read \w+, \d+ lines\): This scorecard isn't for Oakmont CC/);
  });

  it("lets a card through when its score row cannot be read: the kiosk is told staff will enter it, and the read is logged", async () => {
    // Every other cell of the row missing from the read.
    const colin: Cell[] = GUSTIN.colin.filter((_, i) => i === 0 || i % 2 === 1);
    const r = await check(gustinCard({ colin }));
    expect(r).toMatchObject({ ok: true, isScorecard: true, hard: [], settings: { gimmeFt: 10 } });
    expect(r.soft[0]).toMatch(/couldn't read every score on this card\. Submit anyway: the screenshot is saved and staff enter the score from it\. Nothing is charged until they do\./);
    // Nothing the kiosk would warn a typed name against: a name it read, or "?" (which the kiosk matches to any name).
    expect(r.cardNames.length).toBeGreaterThan(0);
    for (const n of r.cardNames) expect(n === "?" || /COLIN/.test(n), n).toBe(true);
    expect(logged()[0]).toMatch(/^\[league\] check could not read a card, kept for staff \(week 1, read \w+, \d+ lines\): /);
    expect(logged().length).toBeGreaterThan(1);
  });

  it("the real bay read of 27 Dec 2026 is no longer turned away", async () => {
    const r = await check(BAY_READ_2026_12_27);
    expect(r).toMatchObject({ ok: true, isScorecard: true, hard: [], cardNames: ["?", "ROGER"], settings: { gimmeFt: 10, mulligans: true }, course: { expected: "A.L. Gustin Golf Course", found: true } });
    expect(r.soft).toHaveLength(1);
    expect(r.soft[0]).toMatch(/screenshot is saved and staff enter the score/);
    expect(logged()[0]).toMatch(/kept for staff \(week 1, read \w+, 126 lines\): 2 player rows on the card could not be read\.$/);
  });

  it("that card on the wrong week is still stopped, without the staff note", async () => {
    const r = await check(BAY_READ_2026_12_27, "league_season_2026_w2");
    expect(r.ok).toBe(false);
    expect(r.hard.join(" ")).toMatch(/isn't for Oakmont CC/);
    expect(r.soft).toEqual([]);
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

describe("kioskSubmit", () => {
  const W1 = "league_season_2026_w1";
  const submit = (lines: Parameters<typeof kioskCheck>[2], entries: { phone: string; name: string; play?: "MONEY" | "FREE" }[], weekId = W1) =>
    kioskSubmit("clarksville", { leagueId: LEAGUE.id, weekId, imageBase64: "iVBORw0KGgo=", imageMime: "image/png", ocr: { w: 1920, h: 1200, lines }, entries });

  /** Members by the last four digits of their phone; all already in the league, none with a card on file. */
  const PEOPLE: Record<string, { id: string; firstName: string; lastName: string }> = {
    "0100": { id: "m_colin", firstName: "Colin", lastName: "Test" },
    "0101": { id: "m_roger", firstName: "Roger", lastName: "Test" },
    "0102": { id: "m_sam", firstName: "Sam", lastName: "Test" },
  };
  beforeEach(() => {
    let last = "";
    db.$queryRaw.mockImplementation(async (_sql: unknown, digits: string) => {
      last = String(digits).slice(-4);
      return PEOPLE[last] ? [{ id: PEOPLE[last]!.id }] : [];
    });
    db.member.findMany.mockImplementation(async () => [{ ...PEOPLE[last]!, status: "ACTIVE", updatedAt: new Date(), locationId: "clarksville", organizationId: null, location: { slug: "clarksville", name: "Clarksville" } }]);
    db.member.findUnique.mockResolvedValue({ dob: null });
    db.leaguePlayer.findUnique.mockImplementation(async ({ where }: { where: { leagueId_memberId: { memberId: string } } }) => ({ id: `p_${where.leagueId_memberId.memberId}`, memberId: where.leagueId_memberId.memberId, displayName: null, isMinor: false, winningsEligible: true, active: true }));
    db.leaguePlayer.update.mockResolvedValue({});
    db.paymentMethod.findFirst.mockResolvedValue(null);
    db.leagueScore.findUnique.mockResolvedValue(null);
    db.leagueScore.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "score_1", ...data }));
    db.leagueEntry.findUnique.mockResolvedValue(null);
    db.leagueEntry.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ id: "entry_1", ...create }));
    db.leagueScorecardImage.create.mockResolvedValue({ id: "img_1" });
    db.leagueScorecardImage.delete.mockResolvedValue({});
    db.leaguePendingCard.findFirst.mockResolvedValue(null);
    db.leaguePendingCard.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "card_1", ...data }));
    db.leaguePendingCard.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "card_0", ...data }));
    db.leaguePendingCard.updateMany.mockResolvedValue({ count: 0 });
    db.auditLog.create.mockResolvedValue({});
    db.adminNotification.create.mockResolvedValue({});
  });
  const noMoneyMoved = () => {
    for (const f of Object.values(billing)) expect(f).not.toHaveBeenCalled();
  };

  it("a card for another week's course is turned away before anyone is looked up or charged, and the read is logged", async () => {
    const r = await submit(gustinCard(), [{ phone: "5025550100", name: "Colin", play: "FREE" }], "league_season_2026_w2");
    expect(r).toMatchObject({ ok: false, rejected: true });
    expect(r.rejectReasons.join(" ")).toMatch(/isn't for Oakmont CC/);
    expect(r.results).toMatchObject([{ phone: "5025550100", name: "Colin", status: "FAILED", code: "CARD_REJECTED" }]);
    expect(logged()[0]).toMatch(/^\[league\] submit turned a card away \(week 2, read \w+, \d+ lines\)/);
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.leagueScorecardImage.create).not.toHaveBeenCalled();
    noMoneyMoved();
  });

  it("a card showing gimmes 15 is saved, with the screenshot attached and a note for staff", async () => {
    const r = await submit(gustinCard({ row1: footRow1("Gimmes: 15") }), [{ phone: "5025550100", name: "Colin", play: "FREE" }]);
    expect(r).toMatchObject({ ok: true, rejected: false, rejectReasons: [], warnings: ["The card shows gimmes at 15 ft; the league plays 10 ft or less."] });
    expect(r.results).toMatchObject([{ name: "COLIN", status: "ACCEPTED", gross: 81, front9: 39, back9: 42, entry: "FREE" }]);
    // The screenshot the kiosk sent is stored and the score points at it.
    expect(db.leagueScorecardImage.create).toHaveBeenCalledTimes(1);
    expect(db.leagueScorecardImage.create.mock.calls[0]![0].data).toMatchObject({ mimeType: "image/png", sizeBytes: 8 });
    const saved = db.leagueScore.create.mock.calls[0]![0].data;
    expect(saved).toMatchObject({ imageId: "img_1", gross: 81, source: "KIOSK", status: "SUBMITTED" });
    expect(saved.ocrSettings.check.soft).toEqual(["The card shows gimmes at 15 ft; the league plays 10 ft or less."]);
    expect(db.leaguePendingCard.create).not.toHaveBeenCalled();
    noMoneyMoved();
  });

  it("the real bay read: each player's screenshot is kept for staff; no score, no entry, no charge", async () => {
    const r = await submit(BAY_READ_2026_12_27, [{ phone: "5025550101", name: "Roger", play: "FREE" }, { phone: "5025550102", name: "Sam", play: "FREE" }]);
    expect(r).toMatchObject({ ok: true, rejected: false, rejectReasons: [], cardNames: ["?", "ROGER"] });
    expect(r.results.map((x) => [x.name, x.status, x.code, x.gross])).toEqual([["Roger", "ACCEPTED", "SAVED_FOR_STAFF", undefined], ["Sam", "ACCEPTED", "SAVED_FOR_STAFF", undefined]]);
    expect(r.results[0]!.message).toBe("Scorecard saved. We couldn't read your score off the card, so staff will enter it from the screenshot. Nothing is charged until then.");
    expect(db.leaguePendingCard.create).toHaveBeenCalledTimes(2);
    expect(db.leaguePendingCard.create.mock.calls.map((c) => c[0].data)).toMatchObject([
      { leagueId: LEAGUE.id, weekId: W1, playerId: "p_m_roger", name: "Roger", phone: "5025550101", play: "FREE", imageId: "img_1", locationId: "clarksville", reason: "2 player rows on the card could not be read." },
      { playerId: "p_m_sam", name: "Sam", play: "FREE", imageId: "img_1" },
    ]);
    expect(db.leaguePendingCard.create.mock.calls[0]![0].data.ocrText).toHaveLength(126);
    expect(db.leagueScorecardImage.create).toHaveBeenCalledTimes(2);
    expect(db.leagueScore.create).not.toHaveBeenCalled();
    expect(db.leagueEntry.upsert).not.toHaveBeenCalled();
    noMoneyMoved();
    // Staff are told, with a link to the Scores tab.
    const note = db.adminNotification.create.mock.calls.map((c) => c[0].data).find((d) => d.kind === "league.scorecard-to-enter");
    expect(note).toMatchObject({ severity: "WARN", link: `/admin/league/${LEAGUE.id}?tab=scores` });
    expect(note.title).toContain("Roger, Sam");
    expect(logged().some((l) => /submit could not read a card, kept for staff \(week 1, read \w+, 126 lines\)/.test(l))).toBe(true);
  });

  it("the real bay read, playing for money with no card on file: told to add a card, nothing kept", async () => {
    const r = await submit(BAY_READ_2026_12_27, [{ phone: "5025550101", name: "Roger", play: "MONEY" }]);
    expect(r.results).toMatchObject([{ name: "Roger", status: "FAILED", code: "PAYMENT_REQUIRED" }]);
    expect(db.leaguePendingCard.create).not.toHaveBeenCalled();
    noMoneyMoved();
  });

  it("submitting the unread card again replaces the waiting screenshot", async () => {
    db.leaguePendingCard.findFirst.mockResolvedValue({ id: "card_0", imageId: "img_old" });
    db.leagueScorecardImage.create.mockResolvedValue({ id: "img_new" });
    const r = await submit(BAY_READ_2026_12_27, [{ phone: "5025550101", name: "Roger", play: "FREE" }]);
    expect(r.results).toMatchObject([{ status: "ACCEPTED", code: "SAVED_FOR_STAFF" }]);
    expect(db.leaguePendingCard.create).not.toHaveBeenCalled();
    expect(db.leaguePendingCard.update.mock.calls[0]![0]).toMatchObject({ where: { id: "card_0" }, data: { imageId: "img_new", heldNoticeAt: null } });
    expect(db.leagueScorecardImage.delete).toHaveBeenCalledWith({ where: { id: "img_old" } });
  });

  it("a name that is not on a card that was read in full is told so, and nothing is kept", async () => {
    const r = await submit(gustinCard({ table: "cells" }), [{ phone: "5025550102", name: "Sam", play: "FREE" }]);
    expect(r.results).toMatchObject([{ name: "Sam", status: "FAILED", code: "NAME_NOT_ON_CARD" }]);
    expect(db.leaguePendingCard.create).not.toHaveBeenCalled();
    expect(db.leagueScore.create).not.toHaveBeenCalled();
  });

  it("nothing on screen is still turned away", async () => {
    const r = await submit([], [{ phone: "5025550100", name: "Colin", play: "FREE" }]);
    expect(r).toMatchObject({ ok: false, rejected: true });
    expect(r.rejectReasons[0]).toMatch(/couldn't read a scorecard on the screen/);
    expect(db.leagueScorecardImage.create).not.toHaveBeenCalled();
  });
});
