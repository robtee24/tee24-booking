/**
 * Tee24 League (v2).
 *
 * Three leagues run off one weekly score: individual straight (gross),
 * individual handicapped (net) and 2-player weekly teams (best-ball match
 * play). One points leaderboard. Each week a player either plays for money
 * ($10 buy-in charged to the card on file at submission) or plays for free
 * (no charge, not eligible for winnings); minors always play free. Money is
 * won only among the players who bought in that week.
 * Scores stay hidden until the Sunday 11:59 PM deadline; the deadline job then
 * reveals the week, computes handicaps / ranks / points / matches / payouts,
 * and draws next week's teams.
 */
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { adminNotify } from "@/lib/admin-notify";
import { createInvoice, chargeInvoiceWithDefaultCard, refundCharge, writeOffInvoice } from "@/services/billing.service";
import { findMemberByPhone } from "@/services/mobile-auth.service";
import { handicapForWeek, strokesBack, weekLows, type HandicapSettings } from "@/lib/league/handicap";
import { pointsForRank, rankByScore, type PointsSettings } from "@/lib/league/points";
import { moneyPlaces, payoutBreakdown, teamMoneyPlaces, weeklyPayouts, type PayoutKind, type TeamResult } from "@/lib/league/payouts";
import { courseLine, hasGroupTees, kioskWeekCourse, teeGroupRules, teeLabel, weekTees } from "@/lib/league/course";
import { leagueScopeWhere, leagueVisibleAt } from "@/lib/league/scope";
import { championshipPotEligible, entryCounts, roundStats } from "@/lib/league/stats";
import { kioskVersionAtLeast } from "@/lib/kiosk-switches";
import { bestBall, drawTeams, pairKey, playMatch, type HoleCard } from "@/lib/league/teams";
import { ageAt, buildWeeks, fmtDeadline } from "@/lib/league/schedule";
import { bestNameMatch, normName } from "@/lib/league/names";
import { checkSettings, courseOnCard, describeOcrLines, isPlaceholderCourse, parseScorecard, type OcrLine, type ParsedPlayerRow } from "@/lib/league/ocr";

export class LeagueError extends Error {
  constructor(message: string, public status = 400, public code = "BAD_REQUEST", public extra?: Record<string, unknown>) {
    super(message);
    this.name = "LeagueError";
  }
}

const HOLE_MIN = 1;
const HOLE_MAX = 15;

/* ───────────────────────────── helpers ───────────────────────────── */

function cleanHoles(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length !== 18) throw new LeagueError("Enter all 18 holes", 400, "HOLES_REQUIRED");
  const holes = raw.map((h) => Math.round(Number(h)));
  if (holes.some((h) => !Number.isFinite(h) || h < HOLE_MIN || h > HOLE_MAX)) throw new LeagueError(`Each hole must be between ${HOLE_MIN} and ${HOLE_MAX} strokes`, 400, "HOLES_INVALID");
  return holes;
}

function sum(a: number[]) {
  return a.reduce((s, v) => s + v, 0);
}

export function playerName(p: { displayName: string | null; member: { firstName: string; lastName: string } }): string {
  return p.displayName?.trim() || `${p.member.firstName} ${p.member.lastName}`.trim();
}

type LeagueRow = Prisma.LeagueGetPayload<{ include: { location: { select: { id: true; name: true; slug: true; timezone: true; organizationId: true } } } }>;

async function loadLeague(leagueId: string): Promise<LeagueRow> {
  const league = await getPrisma().league.findUnique({ where: { id: leagueId }, include: { location: { select: { id: true, name: true, slug: true, timezone: true, organizationId: true } } } });
  if (!league) throw new LeagueError("League not found", 404, "LEAGUE_NOT_FOUND");
  return league;
}

/**
 * The league is organization-wide: one league shared by every Tee24 location.
 * `League.locationId` is only the "home" location used for the time zone and
 * invoice bookkeeping. These helpers decide whether a kiosk / admin at a given
 * location can see a league.
 */
export async function leagueScopeForLocations(locationIds: string[]): Promise<Prisma.LeagueWhereInput> {
  if (locationIds.length === 0) return leagueScopeWhere([], []);
  const locs = await getPrisma().location.findMany({ where: { id: { in: locationIds } }, select: { organizationId: true } });
  return leagueScopeWhere(locationIds, locs.map((l) => l.organizationId));
}

async function assertLeagueVisibleAt(league: { id: string; locationId: string; organizationId: string | null }, locationId: string) {
  if (league.locationId === locationId) return;
  const loc = await getPrisma().location.findUnique({ where: { id: locationId }, select: { id: true, organizationId: true } });
  if (leagueVisibleAt(league, loc)) return;
  throw new LeagueError("This league isn't available at this location", 403, "WRONG_LOCATION");
}

function hcSettings(l: { handicapCap: number; throwOutEvery: number; openingWeeks: number }): HandicapSettings {
  return { handicapCap: l.handicapCap, throwOutEvery: l.throwOutEvery, openingWeeks: l.openingWeeks };
}

function ptSettings(l: { pointsTop5: number; pointsTop10: number; pointsTop15: number; pointsTeamWin: number; pointsTeamTie: number }): PointsSettings {
  return { pointsTop5: l.pointsTop5, pointsTop10: l.pointsTop10, pointsTop15: l.pointsTop15, pointsTeamWin: l.pointsTeamWin, pointsTeamTie: l.pointsTeamTie };
}

/** The week that is open for submissions right now (or the next one to open). */
export function currentWeekOf<T extends { opensAt: Date; deadlineAt: Date; weekNumber: number }>(weeks: T[], now = new Date()): T | null {
  const sorted = [...weeks].sort((a, b) => a.weekNumber - b.weekNumber);
  return sorted.find((w) => w.opensAt <= now && w.deadlineAt >= now) ?? sorted.find((w) => w.opensAt > now) ?? null;
}

export function isMinorFor(dob: Date | null | undefined, minorAge: number, at = new Date()): boolean {
  return !!dob && ageAt(dob, at) < minorAge;
}

/* ───────────────────────────── admin: leagues ───────────────────────────── */

export type CreateLeagueInput = {
  locationId: string;
  name: string;
  description?: string | null;
  firstWeekStart: Date;
  weekCount: number;
  withChampionshipWeek?: boolean;
  courses?: (string | null)[];
  championshipAt?: Date | null;
  championshipNote?: string | null;
  weeklyFeeCents?: number;
  gimmeDistanceFt?: number;
  mulligans?: boolean;
  greenSpeed?: string;
  teeRules?: { label: string; maxAge: number | null; tee: string }[] | null;
  rulesUrl?: string | null;
};

export async function createLeague(input: CreateLeagueInput, actorId?: string) {
  const prisma = getPrisma();
  const loc = await prisma.location.findUnique({ where: { id: input.locationId }, select: { id: true, timezone: true, organizationId: true } });
  if (!loc) throw new LeagueError("Location not found", 404, "LOCATION_NOT_FOUND");
  if (!input.name.trim()) throw new LeagueError("Name is required");
  if (!Number.isInteger(input.weekCount) || input.weekCount < 1 || input.weekCount > 30) throw new LeagueError("Week count must be 1–30");
  const running = await prisma.league.findFirst({
    where: { status: { in: ["OPEN", "ACTIVE"] }, ...(await leagueScopeForLocations([loc.id])) },
    select: { id: true, name: true },
  });
  if (running) throw new LeagueError(`"${running.name}" is already running. There is one league for all Tee24 locations — complete it before starting another.`, 409, "LEAGUE_ALREADY_RUNNING");
  const weeks = buildWeeks(input.firstWeekStart, input.weekCount, loc.timezone, !!input.withChampionshipWeek);
  const league = await prisma.league.create({
    data: {
      organizationId: loc.organizationId,
      locationId: loc.id,
      name: input.name.trim().slice(0, 120),
      description: input.description?.trim() || null,
      status: "OPEN",
      championshipAt: input.championshipAt ?? null,
      championshipNote: input.championshipNote?.trim() || null,
      weeklyFeeCents: input.weeklyFeeCents ?? 1000,
      gimmeDistanceFt: input.gimmeDistanceFt ?? 10,
      mulligans: input.mulligans ?? false,
      greenSpeed: input.greenSpeed?.trim() || "Normal",
      teeRules: input.teeRules === undefined ? defaultTeeRules() : (input.teeRules as Prisma.InputJsonValue | null) ?? undefined,
      rulesUrl: input.rulesUrl?.trim() || null,
      weeks: { create: weeks.map((w, i) => ({ weekNumber: w.weekNumber, opensAt: w.opensAt, deadlineAt: w.deadlineAt, isChampionship: w.isChampionship, courseName: input.courses?.[i]?.trim() || null })) },
    },
    include: { weeks: { orderBy: { weekNumber: "asc" } } },
  });
  void audit({ organizationId: loc.organizationId, actorId, action: "league.create", entityType: "League", entityId: league.id, after: league });
  return league;
}

export function defaultTeeRules() {
  return [
    { label: "Under 50", maxAge: 49, tee: "Blue" },
    { label: "50–64", maxAge: 64, tee: "White" },
    { label: "65 and over", maxAge: null, tee: "Gold" },
  ] as Prisma.InputJsonValue;
}

export type UpdateLeagueInput = Partial<Pick<CreateLeagueInput, "name" | "description" | "championshipAt" | "championshipNote" | "weeklyFeeCents" | "gimmeDistanceFt" | "mulligans" | "greenSpeed" | "teeRules" | "rulesUrl">> &
  Partial<{ status: "DRAFT" | "OPEN" | "ACTIVE" | "COMPLETE"; minorAge: number; seniorAge: number; firstPlacePct: number; firstPlaceCapCents: number; secondPlacePct: number; secondPlaceCapCents: number; openingWeeks: number; handicapCap: number; throwOutEvery: number; pointsTop5: number; pointsTop10: number; pointsTop15: number; pointsTeamWin: number; pointsTeamTie: number; championshipTopPct: number }>;

export async function updateLeague(leagueId: string, patch: UpdateLeagueInput, actorId?: string) {
  const prisma = getPrisma();
  const before = await loadLeague(leagueId);
  const data: Prisma.LeagueUpdateInput = {};
  const num = (k: keyof UpdateLeagueInput, min: number, max: number) => {
    const v = patch[k];
    if (v === undefined) return;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new LeagueError(`${k} must be between ${min} and ${max}`);
    (data as Record<string, unknown>)[k] = Math.round(n);
  };
  if (patch.name !== undefined) data.name = String(patch.name).trim().slice(0, 120) || before.name;
  if (patch.description !== undefined) data.description = patch.description?.trim() || null;
  if (patch.status !== undefined) data.status = patch.status;
  if (patch.championshipAt !== undefined) data.championshipAt = patch.championshipAt;
  if (patch.championshipNote !== undefined) data.championshipNote = patch.championshipNote?.trim() || null;
  if (patch.mulligans !== undefined) data.mulligans = !!patch.mulligans;
  if (patch.greenSpeed !== undefined) data.greenSpeed = String(patch.greenSpeed).trim() || "Normal";
  if (patch.teeRules !== undefined) data.teeRules = (patch.teeRules as Prisma.InputJsonValue | null) ?? undefined;
  if (patch.rulesUrl !== undefined) data.rulesUrl = patch.rulesUrl?.trim() || null;
  num("weeklyFeeCents", 0, 100000);
  num("minorAge", 0, 25);
  num("seniorAge", 30, 100);
  num("firstPlacePct", 0, 100);
  num("firstPlaceCapCents", 0, 1000000);
  num("secondPlacePct", 0, 100);
  num("secondPlaceCapCents", 0, 1000000);
  num("openingWeeks", 0, 10);
  num("handicapCap", 0, 54);
  num("throwOutEvery", 0, 20);
  num("pointsTop5", 0, 50);
  num("pointsTop10", 0, 50);
  num("pointsTop15", 0, 50);
  num("pointsTeamWin", 0, 50);
  num("pointsTeamTie", 0, 50);
  num("championshipTopPct", 1, 100);
  num("gimmeDistanceFt", 0, 60);
  const after = await prisma.league.update({ where: { id: leagueId }, data });
  void audit({ organizationId: before.organizationId, actorId, action: "league.update", entityType: "League", entityId: leagueId, before, after });
  return after;
}

export async function updateWeek(weekId: string, patch: { courseName?: string | null; courseDesigner?: string | null; teeName?: string | null; teeYards?: number | null; seniorTeeName?: string | null; seniorTeeYards?: number | null; womenTeeName?: string | null; womenTeeYards?: number | null; opensAt?: Date; deadlineAt?: Date; isChampionship?: boolean }, actorId?: string) {
  const prisma = getPrisma();
  const week = await prisma.leagueWeek.findUnique({ where: { id: weekId }, include: { league: { select: { organizationId: true } } } });
  if (!week) throw new LeagueError("Week not found", 404, "WEEK_NOT_FOUND");
  if (week.finalizedAt && (patch.deadlineAt || patch.opensAt)) throw new LeagueError("This week is already finalized", 409, "WEEK_FINALIZED");
  const data: Prisma.LeagueWeekUpdateInput = {};
  if (patch.courseName !== undefined) data.courseName = patch.courseName?.trim() || null;
  if (patch.courseDesigner !== undefined) data.courseDesigner = patch.courseDesigner?.trim().slice(0, 80) || null;
  const teeYards = (v: number | null): number | null => {
    const y = v == null ? null : Math.round(Number(v));
    if (y != null && (!Number.isFinite(y) || y < 1000 || y > 9000)) throw new LeagueError("Yardage must be between 1,000 and 9,000");
    return y;
  };
  if (patch.teeName !== undefined) data.teeName = patch.teeName?.trim().slice(0, 40) || null;
  if (patch.teeYards !== undefined) data.teeYards = teeYards(patch.teeYards);
  if (patch.seniorTeeName !== undefined) data.seniorTeeName = patch.seniorTeeName?.trim().slice(0, 40) || null;
  if (patch.seniorTeeYards !== undefined) data.seniorTeeYards = teeYards(patch.seniorTeeYards);
  if (patch.womenTeeName !== undefined) data.womenTeeName = patch.womenTeeName?.trim().slice(0, 40) || null;
  if (patch.womenTeeYards !== undefined) data.womenTeeYards = teeYards(patch.womenTeeYards);
  if (patch.opensAt) data.opensAt = patch.opensAt;
  if (patch.deadlineAt) data.deadlineAt = patch.deadlineAt;
  if (patch.isChampionship !== undefined) data.isChampionship = patch.isChampionship;
  const after = await prisma.leagueWeek.update({ where: { id: weekId }, data });
  void audit({ organizationId: week.league.organizationId, actorId, action: "league.week-update", entityType: "LeagueWeek", entityId: weekId, before: week, after });
  return after;
}

export async function listLeagues(locationIds?: string[] | null) {
  const prisma = getPrisma();
  const rows = await prisma.league.findMany({
    where: locationIds ? await leagueScopeForLocations(locationIds) : {},
    include: {
      location: { select: { id: true, name: true, slug: true, timezone: true } },
      weeks: { orderBy: { weekNumber: "asc" }, select: { id: true, weekNumber: true, courseName: true, opensAt: true, deadlineAt: true, finalizedAt: true, revealedAt: true, potCents: true, isChampionship: true } },
      _count: { select: { players: { where: { active: true } } } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  const now = new Date();
  return rows.map((l) => ({ ...l, currentWeek: currentWeekOf(l.weeks, now), playerCount: l._count.players }));
}

/* ───────────────────────────── players ───────────────────────────── */

async function memberForLeague(memberId: string) {
  const m = await getPrisma().member.findUnique({ where: { id: memberId }, select: { id: true, firstName: true, lastName: true, phone: true, email: true, dob: true, locationId: true, organizationId: true, status: true, mergedIntoId: true } });
  if (!m || m.mergedIntoId) throw new LeagueError("Member not found", 404, "MEMBER_NOT_FOUND");
  return m;
}

export async function joinLeague(input: { leagueId: string; memberId: string; displayName?: string | null; via: "APP" | "KIOSK" | "ADMIN"; actorId?: string }) {
  const prisma = getPrisma();
  const league = await loadLeague(input.leagueId);
  if (league.status === "COMPLETE" || league.status === "DRAFT") throw new LeagueError("This league isn't open for new players", 409, "LEAGUE_CLOSED");
  const member = await memberForLeague(input.memberId);
  const existing = await prisma.leaguePlayer.findUnique({ where: { leagueId_memberId: { leagueId: league.id, memberId: member.id } } });
  const isMinor = isMinorFor(member.dob, league.minorAge);
  const displayName = input.displayName?.trim().slice(0, 80) || null;
  if (existing) {
    if (existing.active && !displayName) return { player: existing, created: false };
    const player = await prisma.leaguePlayer.update({ where: { id: existing.id }, data: { active: true, ...(displayName ? { displayName } : {}) } });
    return { player, created: false };
  }
  const player = await prisma.leaguePlayer.create({
    data: { leagueId: league.id, memberId: member.id, displayName, isMinor, winningsEligible: !isMinor, joinedVia: input.via },
  });
  void audit({ organizationId: league.organizationId, actorId: input.actorId, action: "league.join", entityType: "LeaguePlayer", entityId: player.id, after: player, metadata: { via: input.via } });
  return { player, created: true };
}

export async function updatePlayer(playerId: string, patch: { displayName?: string | null; aliases?: string[] | null; winningsEligible?: boolean; isMinor?: boolean; active?: boolean; notes?: string | null }, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.leaguePlayer.findUnique({ where: { id: playerId }, include: { league: { select: { organizationId: true } } } });
  if (!before) throw new LeagueError("Player not found", 404, "PLAYER_NOT_FOUND");
  const data: Prisma.LeaguePlayerUpdateInput = {};
  if (patch.displayName !== undefined) data.displayName = patch.displayName?.trim().slice(0, 80) || null;
  if (patch.aliases !== undefined) data.aliases = patch.aliases ? (patch.aliases.map((a) => String(a).trim()).filter(Boolean) as Prisma.InputJsonValue) : undefined;
  if (patch.winningsEligible !== undefined) data.winningsEligible = !!patch.winningsEligible;
  if (patch.isMinor !== undefined) data.isMinor = !!patch.isMinor;
  if (patch.active !== undefined) data.active = !!patch.active;
  if (patch.notes !== undefined) data.notes = patch.notes?.trim() || null;
  const after = await prisma.leaguePlayer.update({ where: { id: playerId }, data });
  void audit({ organizationId: before.league.organizationId, actorId, action: "league.player-update", entityType: "LeaguePlayer", entityId: playerId, before, after });
  return after;
}

/* ───────────────────────────── entries (money) ───────────────────────────── */

/** Does the member have a chargeable card on file? */
async function defaultCard(memberId: string) {
  return getPrisma().paymentMethod.findFirst({
    where: { memberId, status: { not: "EXPIRED" }, squareCardId: { not: null } },
    select: { id: true, last4: true, brand: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
  });
}

export const ADD_CARD_HINT = "Add a card in the Tee24 app (Settings → Membership → Payment method), then resubmit before Sunday 11:59 PM.";

/** How a player enters a week: for money (buy-in charged, can win) or for free (no charge, no winnings). */
export type PlayChoice = "MONEY" | "FREE";

/** Entry statuses that put a player in the money for the week. */
export const MONEY_ENTRY_STATUSES = ["PAID", "WAIVED"] as const;

/**
 * Record how the player enters the week. This runs BEFORE a score is saved.
 *
 *  - Play for free: a FREE entry, nothing charged, not eligible for winnings.
 *  - Play for money: the buy-in is charged to the card on file and the
 *    submission only counts once it is paid. No card on file or a declined
 *    card throws PAYMENT_REQUIRED and nothing is saved — there is no cash
 *    option; the player adds a card in the app and resubmits, or plays free.
 *  - Minors (or a $0 fee) are WAIVED either way.
 */
export async function chargeEntry(input: { league: LeagueRow; week: { id: string; weekNumber: number }; player: { id: string; memberId: string; isMinor: boolean }; source: "APP" | "KIOSK" | "ADMIN"; play?: PlayChoice; actorId?: string }) {
  const prisma = getPrisma();
  const existing = await prisma.leagueEntry.findUnique({ where: { weekId_playerId: { weekId: input.week.id, playerId: input.player.id } } });
  // Already bought in (e.g. resubmitting after a rejected card): the buy-in stands.
  if (existing && (existing.status === "PAID" || existing.status === "WAIVED")) return existing;

  const fee = input.league.weeklyFeeCents;
  if (input.player.isMinor || fee <= 0) {
    return prisma.leagueEntry.upsert({
      where: { weekId_playerId: { weekId: input.week.id, playerId: input.player.id } },
      create: { leagueId: input.league.id, weekId: input.week.id, playerId: input.player.id, feeCents: 0, status: "WAIVED", source: input.source, paidAt: new Date() },
      update: { status: "WAIVED", feeCents: 0, paidAt: new Date() },
    });
  }

  if (input.play === "FREE") {
    // Nothing is charged and no invoice is created.
    return prisma.leagueEntry.upsert({
      where: { weekId_playerId: { weekId: input.week.id, playerId: input.player.id } },
      create: { leagueId: input.league.id, weekId: input.week.id, playerId: input.player.id, feeCents: 0, status: "FREE", source: input.source },
      update: { status: "FREE", feeCents: 0, source: input.source, invoiceId: null, chargeId: null, paidAt: null, failureReason: null },
    });
  }

  const card = await defaultCard(input.player.memberId);
  if (!card) {
    await prisma.leagueEntry.upsert({
      where: { weekId_playerId: { weekId: input.week.id, playerId: input.player.id } },
      create: { leagueId: input.league.id, weekId: input.week.id, playerId: input.player.id, feeCents: fee, status: "FAILED", source: input.source, failureReason: "No card on file" },
      update: { status: "FAILED", feeCents: fee, failureReason: "No card on file" },
    });
    throw new LeagueError(`No card on file for the $${(fee / 100).toFixed(0)} buy-in. ${ADD_CARD_HINT}`, 402, "PAYMENT_REQUIRED", { reason: "NO_CARD" });
  }

  const inv = await createInvoice(
    {
      organizationId: input.league.organizationId,
      locationId: input.league.locationId,
      memberId: input.player.memberId,
      description: `${input.league.name} — Week ${input.week.weekNumber} entry`,
      dueDate: new Date(),
      lines: [{ description: `League entry · Week ${input.week.weekNumber}`, unitCents: fee }],
      adminNotes: `League entry (${input.source.toLowerCase()})`,
    },
    input.actorId,
  );
  const pending = await prisma.leagueEntry.upsert({
    where: { weekId_playerId: { weekId: input.week.id, playerId: input.player.id } },
    create: { leagueId: input.league.id, weekId: input.week.id, playerId: input.player.id, feeCents: fee, status: "PENDING", source: input.source, invoiceId: inv.id },
    update: { status: "PENDING", feeCents: fee, invoiceId: inv.id, failureReason: null },
  });
  try {
    const charge = await chargeInvoiceWithDefaultCard(inv.id, input.actorId);
    const entry = await prisma.leagueEntry.update({ where: { id: pending.id }, data: { status: "PAID", chargeId: charge.id, paidAt: new Date(), failureReason: null } });
    await refreshPot(input.week.id);
    return entry;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // Don't leave an open invoice on the member's account for a submission that didn't count.
    await writeOffInvoice(inv.id, { reason: "League entry declined — submission not saved", actorId: input.actorId }).catch(() => {});
    await prisma.leagueEntry.update({ where: { id: pending.id }, data: { status: "FAILED", failureReason: reason.slice(0, 500) } });
    void adminNotify({
      organizationId: input.league.organizationId,
      locationId: input.league.locationId,
      kind: "league.entry-unpaid",
      severity: "WARN",
      title: `League entry declined — ${input.league.name} week ${input.week.weekNumber}`,
      body: reason.slice(0, 300),
      link: `/admin/league/${input.league.id}?week=${input.week.id}`,
      data: { entryId: pending.id, invoiceId: inv.id },
    });
    throw new LeagueError(`Your card ending ${card.last4 ?? "····"} was declined for the $${(fee / 100).toFixed(0)} buy-in. ${ADD_CARD_HINT}`, 402, "PAYMENT_REQUIRED", { reason: "DECLINED", detail: reason.slice(0, 200) });
  }
}

async function refreshPot(weekId: string) {
  const prisma = getPrisma();
  const agg = await prisma.leagueEntry.aggregate({ where: { weekId, status: "PAID" }, _sum: { feeCents: true } });
  await prisma.leagueWeek.update({ where: { id: weekId }, data: { potCents: agg._sum.feeCents ?? 0 } });
}

/** Admin: waive an entry (comp). */
export async function waiveEntry(entryId: string, actorId: string) {
  const prisma = getPrisma();
  const entry = await prisma.leagueEntry.findUnique({ where: { id: entryId }, include: { league: { select: { organizationId: true } } } });
  if (!entry) throw new LeagueError("Entry not found", 404, "ENTRY_NOT_FOUND");
  const updated = await prisma.leagueEntry.update({ where: { id: entryId }, data: { status: "WAIVED", feeCents: 0, paidAt: new Date(), failureReason: null } });
  void audit({ organizationId: entry.league.organizationId, actorId, action: "league.entry-waive", entityType: "LeagueEntry", entityId: entryId, before: entry, after: updated });
  await refreshPot(entry.weekId);
  return updated;
}

/**
 * Admin: change how a player entered a week once the score is already in.
 *
 *  - to FREE: a buy-in that was charged is refunded to the card first, then
 *    the entry becomes FREE (no charge, not eligible for that week's winnings).
 *  - to MONEY: the buy-in is charged to the card on file now. If it can't be
 *    charged the entry is left exactly as it was.
 *
 * A week that has already closed is recomputed, because who is in the money
 * that week has changed.
 */
export async function setEntryPlay(entryId: string, play: PlayChoice, actorId: string) {
  const prisma = getPrisma();
  const entry = await prisma.leagueEntry.findUnique({ where: { id: entryId }, include: { week: true, player: { include: { member: { select: { firstName: true, lastName: true } } } } } });
  if (!entry) throw new LeagueError("Entry not found", 404, "ENTRY_NOT_FOUND");
  const league = await loadLeague(entry.leagueId);
  const name = playerName(entry.player);
  if (entry.player.isMinor) throw new LeagueError(`${name} is under ${league.minorAge} and always plays free`, 409, "MINOR");
  const before = entry.status;
  let refundedCents = 0;
  let chargedCents = 0;

  if (play === "FREE") {
    if (before === "FREE") return { ok: true as const, name, status: before, changed: false, refundedCents, chargedCents, paidOutChanged: [] };
    if (before === "PENDING") throw new LeagueError("This buy-in is being charged right now. Try again in a minute.", 409, "ENTRY_PENDING");
    // Claim the change first so two clicks can never refund the same buy-in twice.
    const claimed = await prisma.leagueEntry.updateMany({ where: { id: entry.id, status: before }, data: { status: "PENDING" } });
    if (claimed.count === 0) throw new LeagueError("This entry was just changed by someone else. Reload and try again.", 409, "CONFLICT");
    try {
      if (before === "PAID" && entry.feeCents > 0) {
        if (!entry.chargeId) throw new LeagueError("There is no card payment on record for this buy-in, so it can't be refunded from here. Refund it from the invoice, then change the entry.", 409, "NO_CHARGE");
        await refundCharge({ chargeId: entry.chargeId, amountCents: entry.feeCents, reason: `${league.name} week ${entry.week.weekNumber}: changed to play for free`, actorId });
        refundedCents = entry.feeCents;
      }
    } catch (err) {
      await prisma.leagueEntry.update({ where: { id: entry.id }, data: { status: before } });
      throw err instanceof LeagueError ? err : new LeagueError(`The buy-in could not be refunded, so nothing was changed: ${err instanceof Error ? err.message : String(err)}`, 409, "REFUND_FAILED");
    }
    // The invoice stays linked so the refund can be found from the entry.
    await prisma.leagueEntry.update({ where: { id: entry.id }, data: { status: "FREE", feeCents: 0, paidAt: null, failureReason: null } });
    await refreshPot(entry.weekId);
  } else {
    if (before === "PAID" || before === "WAIVED") return { ok: true as const, name, status: before, changed: false, refundedCents, chargedCents, paidOutChanged: [] };
    if (before === "PENDING") throw new LeagueError("This buy-in is being charged right now. Try again in a minute.", 409, "ENTRY_PENDING");
    try {
      const paid = await chargeEntry({ league, week: entry.week, player: { id: entry.playerId, memberId: entry.player.memberId, isMinor: entry.player.isMinor }, source: "ADMIN", play: "MONEY", actorId });
      chargedCents = paid.status === "PAID" ? paid.feeCents : 0;
    } catch (err) {
      // No card or a declined card: the entry goes back to what it was.
      await prisma.leagueEntry.update({ where: { id: entry.id }, data: { status: before, feeCents: entry.feeCents, failureReason: entry.failureReason, invoiceId: entry.invoiceId, chargeId: entry.chargeId, paidAt: entry.paidAt } });
      await refreshPot(entry.weekId);
      // chargeEntry words its errors for the player at the kiosk; staff need the plain version.
      if (err instanceof LeagueError && err.code === "PAYMENT_REQUIRED") {
        const why = err.extra?.reason === "NO_CARD" ? "they have no card on file" : `their card was declined${typeof err.extra?.detail === "string" && err.extra.detail ? ` (${err.extra.detail.replace(/[.\s]+$/, "")})` : ""}`;
        throw new LeagueError(`${name} could not be charged the buy-in, so nothing was changed: ${why}.`, 402, "PAYMENT_REQUIRED", err.extra);
      }
      throw err;
    }
  }
  const after = await prisma.leagueEntry.findUnique({ where: { id: entry.id } });
  void audit({ organizationId: league.organizationId, actorId, action: "league.entry-play", entityType: "LeagueEntry", entityId: entry.id, before: { status: before, feeCents: entry.feeCents }, after: { status: after?.status, feeCents: after?.feeCents }, metadata: { play, refundedCents, chargedCents } });
  const recomputed = entry.week.finalizedAt ? await computeWeek(entry.weekId, { recompute: true, actorId }) : null;
  return { ok: true as const, name, status: after?.status ?? play, changed: true, refundedCents, chargedCents, paidOutChanged: recomputed?.paidOutChanged ?? [] };
}

/* ───────────────────────────── scores ───────────────────────────── */

type SubmitCore = {
  league: LeagueRow;
  week: { id: string; weekNumber: number; opensAt: Date; deadlineAt: Date; finalizedAt: Date | null };
  player: { id: string; memberId: string; isMinor: boolean };
  holes: number[];
  source: "APP" | "KIOSK" | "ADMIN";
  /** Play for money (default) or for free. */
  play?: PlayChoice;
  submittedByMemberId?: string | null;
  image?: { mimeType: string; buffer: Buffer } | null;
  ocrText?: string[] | null;
  ocrSettings?: Record<string, unknown> | null;
  par?: number[] | null;
  actorId?: string;
  /** Admin override: accept after the deadline */
  allowLate?: boolean;
};

/**
 * Any week may be played ahead: scores are accepted from the moment the week
 * exists until its own Sunday deadline (and stay hidden until then).
 */
function assertWeekOpen(week: SubmitCore["week"], allowLate = false, now = new Date()) {
  if (week.finalizedAt) throw new LeagueError("This week is finalized", 409, "WEEK_FINALIZED");
  if (now > week.deadlineAt && !allowLate) throw new LeagueError(`The deadline for week ${week.weekNumber} has passed. There are no make-up rounds.`, 409, "WEEK_CLOSED");
}

function assertNotSubmitted(existing: { status: string } | null, weekNumber: number, source: SubmitCore["source"]) {
  if (existing && existing.status !== "REJECTED" && source !== "ADMIN") {
    throw new LeagueError(`A week ${weekNumber} score has already been submitted for this player. There are no re-dos; ask staff if it needs to be corrected.`, 409, "ALREADY_SUBMITTED");
  }
}

/**
 * Save a score. Order matters: the week must be open, the player must not
 * have a score yet, the entry must be settled (buy-in charged, waived, or the
 * player chose to play for free), and only then is the score written. Admin
 * entries bypass the charge failure (the entry is recorded FAILED and staff
 * sort it out).
 */
async function saveScore(core: SubmitCore) {
  const prisma = getPrisma();
  assertWeekOpen(core.week, core.allowLate);
  const existing = await prisma.leagueScore.findUnique({ where: { weekId_playerId: { weekId: core.week.id, playerId: core.player.id } } });
  assertNotSubmitted(existing, core.week.weekNumber, core.source);

  let entry;
  try {
    entry = await chargeEntry({ league: core.league, week: core.week, player: core.player, source: core.source, play: core.play, actorId: core.actorId });
  } catch (err) {
    if (core.source !== "ADMIN") throw err;
    entry = (await prisma.leagueEntry.findUnique({ where: { weekId_playerId: { weekId: core.week.id, playerId: core.player.id } } }))!;
  }

  const front9 = sum(core.holes.slice(0, 9));
  const back9 = sum(core.holes.slice(9));
  // A screenshot the kiosk kept for staff for this player and week (the score could not be read off it).
  const waiting = await prisma.leaguePendingCard.findFirst({ where: { weekId: core.week.id, playerId: core.player.id, status: "OPEN" }, orderBy: { createdAt: "desc" }, select: { id: true, imageId: true } });
  let imageId: string | null = existing?.imageId ?? null;
  if (core.image) imageId = await storeScorecardImage(core.image);
  else if (!imageId && waiting?.imageId) imageId = waiting.imageId; // the score staff typed in keeps the picture it was typed from
  const data = {
    holes: core.holes as Prisma.InputJsonValue,
    front9,
    back9,
    gross: front9 + back9,
    handicap: null as number | null,
    net: null as number | null,
    status: core.source === "ADMIN" ? "ACCEPTED" : "SUBMITTED",
    source: core.source,
    rejectReason: null as string | null,
    imageId,
    ocrText: core.ocrText ? (core.ocrText as Prisma.InputJsonValue) : undefined,
    ocrSettings: core.ocrSettings ? (core.ocrSettings as Prisma.InputJsonValue) : undefined,
    par: core.par && core.par.length === 18 ? (core.par as Prisma.InputJsonValue) : undefined,
    submittedByMemberId: core.submittedByMemberId ?? null,
    submittedAt: new Date(),
  };
  const score = existing
    ? await prisma.leagueScore.update({ where: { id: existing.id }, data })
    : await prisma.leagueScore.create({ data: { leagueId: core.league.id, weekId: core.week.id, playerId: core.player.id, ...data } });
  if (waiting) {
    await prisma.leaguePendingCard.updateMany({ where: { weekId: core.week.id, playerId: core.player.id, status: "OPEN" }, data: { status: "ENTERED", scoreId: score.id, resolvedAt: new Date(), resolvedById: core.actorId ?? null } });
  }
  void audit({ organizationId: core.league.organizationId, actorId: core.actorId, action: "league.score-submit", entityType: "LeagueScore", entityId: score.id, after: score, metadata: { source: core.source, entry: entry.status, fromPendingCard: waiting?.id ?? null } });
  return { score, entry };
}

/** Save a scorecard picture; returns its id. */
async function storeScorecardImage(image: { mimeType: string; buffer: Buffer }): Promise<string> {
  const b = image.buffer;
  const data = new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const img = await getPrisma().leagueScorecardImage.create({ data: { mimeType: image.mimeType, sizeBytes: b.length, data }, select: { id: true } });
  return img.id;
}

function parseDataUrl(dataUrl: string): { mimeType: string; buffer: Buffer } {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) {
    // bare base64 → assume jpeg
    const buf = Buffer.from(dataUrl.replace(/\s+/g, ""), "base64");
    if (!buf.length) throw new LeagueError("Image is empty", 400, "IMAGE_INVALID");
    if (buf.length > 10 * 1024 * 1024) throw new LeagueError("Image too large (10 MB max)", 413, "IMAGE_TOO_LARGE");
    return { mimeType: "image/jpeg", buffer: buf };
  }
  const buffer = Buffer.from(m[2]!.replace(/\s+/g, ""), "base64");
  if (!buffer.length) throw new LeagueError("Image is empty", 400, "IMAGE_INVALID");
  if (buffer.length > 10 * 1024 * 1024) throw new LeagueError("Image too large (10 MB max)", 413, "IMAGE_TOO_LARGE");
  return { mimeType: m[1]!.toLowerCase(), buffer };
}

/** Admin: enter / overwrite a score. */
export async function adminSetScore(input: { leagueId: string; weekId: string; playerId: string; holes: unknown; allowLate?: boolean; play?: PlayChoice; actorId: string }) {
  const prisma = getPrisma();
  const league = await loadLeague(input.leagueId);
  const [week, player] = await Promise.all([prisma.leagueWeek.findFirst({ where: { id: input.weekId, leagueId: league.id } }), prisma.leaguePlayer.findFirst({ where: { id: input.playerId, leagueId: league.id } })]);
  if (!week) throw new LeagueError("Week not found", 404, "WEEK_NOT_FOUND");
  if (!player) throw new LeagueError("Player not found", 404, "PLAYER_NOT_FOUND");
  const holes = cleanHoles(input.holes);
  return saveScore({ league, week, player, holes, source: "ADMIN", play: input.play, actorId: input.actorId, allowLate: input.allowLate ?? true });
}

export async function reviewScore(scoreId: string, input: { status: "ACCEPTED" | "REJECTED"; rejectReason?: string | null; holes?: unknown }, actorId: string) {
  const prisma = getPrisma();
  const before = await prisma.leagueScore.findUnique({ where: { id: scoreId }, include: { league: { select: { organizationId: true } }, week: { select: { finalizedAt: true } } } });
  if (!before) throw new LeagueError("Score not found", 404, "SCORE_NOT_FOUND");
  const data: Prisma.LeagueScoreUpdateInput = { status: input.status, rejectReason: input.status === "REJECTED" ? input.rejectReason?.trim().slice(0, 300) || "Rejected by league manager" : null };
  if (input.holes !== undefined) {
    const holes = cleanHoles(input.holes);
    data.holes = holes as Prisma.InputJsonValue;
    data.front9 = sum(holes.slice(0, 9));
    data.back9 = sum(holes.slice(9));
    data.gross = sum(holes);
  }
  const after = await prisma.leagueScore.update({ where: { id: scoreId }, data });
  void audit({ organizationId: before.league.organizationId, actorId, action: "league.score-review", entityType: "LeagueScore", entityId: scoreId, before, after });
  // Re-run the week if it was already finalized so standings reflect the edit.
  const recomputed = before.week.finalizedAt ? await computeWeek(before.weekId, { recompute: true, actorId }) : null;
  return Object.assign(after, { paidOutChanged: recomputed?.paidOutChanged ?? [] });
}

export async function getScorecardImage(imageId: string) {
  return getPrisma().leagueScorecardImage.findUnique({ where: { id: imageId } });
}

/* ───────────────────────────── kiosk ───────────────────────────── */

/** Public rules page for a league (used by the kiosk QR / link and the app). */
export function leagueRulesUrl(league: { id: string; rulesUrl: string | null }) {
  if (league.rulesUrl) return league.rulesUrl;
  // The public league site (league.tee24.golf) renders the same rules from this backend.
  const site = (process.env.LEAGUE_SITE_URL || "https://league.tee24.golf").replace(/\/$/, "");
  return `${site}/rules`;
}

/**
 * What the public site shows before a league exists: the rules and tutorial
 * rendered from the schema defaults. Keep in sync with prisma League @defaults.
 */
export function leaguePreseasonDefaults() {
  const settings = {
    gimmeDistanceFt: 10, mulligans: false, greenSpeed: "Normal", teeRules: defaultTeeRules(),
    openingWeeks: 2, handicapCap: 20, throwOutEvery: 3,
    pointsTop5: 3, pointsTop10: 2, pointsTop15: 1, pointsTeamWin: 2, pointsTeamTie: 1,
    firstPlacePct: 50, firstPlaceCapCents: 10000, secondPlacePct: 25, secondPlaceCapCents: 5000,
    minorAge: 18, weeklyFeeCents: 1000, championshipTopPct: 50,
  };
  return {
    name: "Tee24 Winter League",
    championshipAt: new Date("2027-03-06T12:00:00-05:00").toISOString(),
    settings,
    tutorialSteps: kioskTutorialSteps(settings),
    payoutBreakdown: payoutBreakdown(settings),
    mulliganRule: mulliganRule(settings),
    rulesUrl: `${(process.env.LEAGUE_SITE_URL || "https://league.tee24.golf").replace(/\/$/, "")}/rules`,
  };
}

/**
 * The mulligan rule in words. `mulligans: true` = allowed, for a misread only
 * (the simulator read the shot wrong); `false` = the round is played with
 * mulligans off. A card showing them on is not turned away (owner's rule,
 * 27 Dec 2026): it is saved with a note for staff.
 */
export function mulliganRule(league: { mulligans: boolean }): { allowed: boolean; value: string; note: string; full: string } {
  if (!league.mulligans) return { allowed: false, value: "OFF", note: "A card showing mulligans on is flagged for staff", full: "Mulligans must be off. A scorecard showing mulligans on is still saved, and is flagged for staff to review." };
  return {
    allowed: true,
    value: "Misread only",
    note: "Any other mulligan forfeits your winnings",
    full: "A mulligan may be taken for one thing only: a misread, when the simulator reads your shot wrong. Anyone who uses a mulligan on any other shot loses all of their winnings: winnings not yet paid are cancelled, winnings already paid are charged back to the card on file, and the money is added to the championship pot.",
  };
}

/**
 * Step-by-step kiosk tutorial, rendered on the kiosk and in the app.
 * `legacyKiosk`: a bay kiosk older than 1.5.9, which has no "play for free"
 * button, so its text must not tell players to pick one.
 */
export function kioskTutorialSteps(league: { gimmeDistanceFt: number; mulligans: boolean; greenSpeed: string; weeklyFeeCents: number }, opts: { legacyKiosk?: boolean; bayNote?: string | null; /** Weeks have a regular, a senior and a women's tee. */ groupTees?: boolean } = {}) {
  const fee = `$${(league.weeklyFeeCents / 100).toFixed(0)}`;
  const playTee = opts.groupTees ? "play your tee for the week's course (Regular, Senior or Women)" : "play the tee listed for the week's course";
  return [
    {
      title: "Set up the round",
      body: league.mulligans
        ? `Before you tee off, set Gimmes to ${league.gimmeDistanceFt} ft and Greens to ${league.greenSpeed}, and ${playTee}. Mulligans are for a misread only (the simulator read your shot wrong). A mulligan on any other shot forfeits all of your winnings.`
        : `Before you tee off, set Gimmes to ${league.gimmeDistanceFt} ft, Mulligans OFF and Greens to ${league.greenSpeed}. Open League Settings on this screen to double-check. A card showing other settings is still saved, and is flagged for staff to review.`,
    },
    { title: "Play all 18 on the week's course", body: `Every week has its own course and ${opts.groupTees ? "tees" : "tee"}, and you can play any week ahead of time — just finish before that week's Sunday deadline. Scores can't be turned in after a week closes. Everyone on the bay can play in the same round. Each player's name on the GSPro scorecard is what we match to your membership.` },
    { title: "Finish and open the scorecard", body: "After the 18th hole leave the GSPro scorecard on screen. Don't start a new round yet." },
    { title: "Tap League → Submit score", body: "Pick the week for the course you played, then enter your phone number and the name exactly as it shows on the scorecard. Add up to 5 players from the same card. The kiosk checks that the course on the card matches the week you picked." },
    opts.legacyKiosk
      ? { title: "Confirm", body: `Each player is charged ${fee} to the card on file (under 18 play free). All money collected is paid out to the winners — weekly prizes plus the season championship pot. To play for free instead (no charge, no winnings), ask staff to enter your score.` }
      : { title: "Play for money or for free", body: `Each player picks one: play for money (${fee} buy-in, charged to the card on file) or play for free (no charge, but no winnings that week). All money collected is paid out to the winners — weekly prizes plus the season championship pot — and winners are decided among the players who bought in.${opts.bayNote ? ` ${opts.bayNote}` : ""}` },
    { title: "We read the card", body: "The kiosk takes a screenshot of GSPro, reads every score and settings line, and saves one score per player. You'll see each player's gross so you can confirm it read correctly. If the kiosk can't read a score, the screenshot is saved and staff enter the score from it; nothing is charged until they do." },
    { title: "Scores reveal Sunday 11:59 PM", body: "Until then everyone shows as Submitted. Teams for next week are drawn right after the reveal. No make-up rounds — the deadline is hard." },
  ];
}

/**
 * The "who plays which tee" table players are shown. The league's own
 * tees-by-age table when it has one; otherwise, once any week has a senior or a
 * women's tee, the three groups (regular / senior / women).
 */
function shownTeeRules(league: { teeRules: unknown; seniorAge: number }, weeks: Parameters<typeof hasGroupTees>[0][]): unknown {
  if (Array.isArray(league.teeRules) && league.teeRules.length) return league.teeRules;
  return weeks.some(hasGroupTees) ? teeGroupRules(league.seniorAge) : league.teeRules;
}

/** The first bay kiosk version with the "Play for money / Play for free" buttons. */
export const FREE_PLAY_KIOSK_VERSION = "1.5.9";

/**
 * What to tell members (app, league site) while some bays are still on a kiosk
 * with no "Play for free" button: any bay kiosk that has checked in during the
 * last 30 days and is older than 1.5.9. Null once every bay has been updated,
 * so the sentence disappears on its own.
 */
export async function freePlayBayNote(now = new Date()): Promise<string | null> {
  const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const bays = await getPrisma().bayAppRegistration.findMany({ where: { lastSeenAt: { gte: since } }, select: { appVersion: true } });
  if (!bays.some((b) => !kioskVersionAtLeast(b.appVersion, FREE_PLAY_KIOSK_VERSION))) return null;
  return "Some bays haven't been updated yet and don't show the two buttons. A score submitted on one of those bays plays for money; to play for free there, ask staff to enter your score.";
}

/**
 * Can this week be submitted for right now? Any week may be played ahead until
 * its own deadline, as long as its course is announced. In a league that sets
 * a tee per week, a week further ahead also needs its tee announced (the week
 * that is running is never blocked for that).
 */
function weekSubmittable(w: { courseName: string | null; teeName: string | null; opensAt: Date; deadlineAt: Date; finalizedAt: Date | null }, usesWeekTees: boolean, now: Date): { ok: boolean; teeTba: boolean } {
  const isCurrent = w.opensAt <= now && w.deadlineAt >= now;
  const teeTba = usesWeekTees && !w.teeName?.trim();
  return { ok: !w.finalizedAt && w.deadlineAt >= now && !isPlaceholderCourse(w.courseName) && (!teeTba || isCurrent), teeTba };
}

/**
 * League(s) the kiosk can see (organization-wide) with the week that is open right now.
 * `legacyKiosk`: a kiosk older than 1.5.9. It only knows `courseName`, so the
 * week's tee is folded into that text for it.
 *
 * Tees by group (regular / senior / women): no kiosk released so far (up to
 * 1.5.9) can show more than one tee per week, and it prints "Everyone plays the
 * same tee" beside the one it is given. So once any week has a senior or a
 * women's tee, no week sends `teeName` / `teeLabel`; the week's tees ride on
 * the "Course by …" line (`kioskWeekCourse`) and `settings.teeRules` says who
 * plays which. `tees` / `teesLabel` carry the same thing for a later kiosk.
 */
export async function kioskLeagueInfo(locationId: string, now = new Date(), opts: { legacyKiosk?: boolean } = {}) {
  const prisma = getPrisma();
  const leagues = await prisma.league.findMany({
    where: { status: { in: ["OPEN", "ACTIVE"] }, ...(await leagueScopeForLocations([locationId])) },
    include: { location: { select: { timezone: true, name: true } }, weeks: { orderBy: { weekNumber: "asc" }, include: { _count: { select: { scores: { where: { status: { not: "REJECTED" } } } } } } }, _count: { select: { players: { where: { active: true } } } } },
  });
  return leagues.map((l) => {
    const current = currentWeekOf(l.weeks, now);
    const usesWeekTees = l.weeks.some((w) => !!w.teeName?.trim());
    const groupTees = l.weeks.some(hasGroupTees);
    const view = (w: (typeof l.weeks)[number]) => {
      const courseTba = isPlaceholderCourse(w.courseName);
      const sub = weekSubmittable(w, usesWeekTees, now);
      const folded = groupTees ? kioskWeekCourse(w) : null;
      return {
        id: w.id,
        weekNumber: w.weekNumber,
        courseName: courseTba ? null : opts.legacyKiosk ? courseLine(w, { teeTba: sub.teeTba }) : folded ? folded.courseName : w.courseName,
        courseDesigner: courseTba ? null : folded ? folded.courseDesigner : w.courseDesigner,
        teeName: folded ? null : w.teeName,
        teeYards: folded ? null : w.teeYards,
        /** "Yellow tees · 5,753 yds"; null in a league with tees by group (see above). */
        teeLabel: folded ? null : teeLabel(w),
        /** Every tee of the week: [{ group: "REGULAR" | "SENIOR" | "WOMEN", label, tee, yards }]. */
        tees: weekTees(w),
        /** "Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds", or the one-tee label. */
        teesLabel: teeLabel(w),
        /** The league sets a tee per week and this week's is not announced yet. */
        teeTba: sub.teeTba,
        opensAt: w.opensAt.toISOString(),
        deadlineAt: w.deadlineAt.toISOString(),
        deadlineLabel: fmtDeadline(w.deadlineAt, l.location.timezone),
        isOpen: !w.finalizedAt && w.deadlineAt >= now,
        potCents: w.potCents,
        submittedCount: w._count.scores,
        courseTba,
        submittable: sub.ok,
        isCurrent: w.opensAt <= now && w.deadlineAt >= now,
      };
    };
    // Default selection: this calendar week, else the first week still taking scores.
    const week = current && current.deadlineAt >= now ? current : l.weeks.find((w) => !w.finalizedAt && w.deadlineAt >= now) ?? null;
    return {
      id: l.id,
      name: l.name,
      locationName: l.location.name,
      timezone: l.location.timezone,
      weeklyFeeCents: l.weeklyFeeCents,
      playerCount: l._count.players,
      settings: { gimmeDistanceFt: l.gimmeDistanceFt, mulligans: l.mulligans, greenSpeed: l.greenSpeed, teeRules: shownTeeRules(l, l.weeks), minorAge: l.minorAge, seniorAge: l.seniorAge, openingWeeks: l.openingWeeks, handicapCap: l.handicapCap, throwOutEvery: l.throwOutEvery, pointsTop5: l.pointsTop5, pointsTop10: l.pointsTop10, pointsTop15: l.pointsTop15, pointsTeamWin: l.pointsTeamWin, pointsTeamTie: l.pointsTeamTie, firstPlacePct: l.firstPlacePct, firstPlaceCapCents: l.firstPlaceCapCents, secondPlacePct: l.secondPlacePct, secondPlaceCapCents: l.secondPlaceCapCents, championshipTopPct: l.championshipTopPct },
      rulesUrl: leagueRulesUrl(l),
      tutorialSteps: kioskTutorialSteps(l, { ...opts, groupTees }),
      /** Players may choose to play a week for free (no charge, no winnings). */
      freePlay: true,
      payoutBreakdown: payoutBreakdown(l),
      mulliganRule: mulliganRule(l),
      championshipAt: l.championshipAt?.toISOString() ?? null,
      championshipPotCents: l.championshipPotCents,
      week: week ? view(week) : null,
      weeks: l.weeks.map(view),
    };
  });
}

/** The week a kiosk submission is for: the one the players picked, else the default. */
function pickKioskWeek<T extends { id: string; opensAt: Date; deadlineAt: Date; weekNumber: number; finalizedAt: Date | null }>(weeks: T[], weekId: string | null | undefined, now = new Date()): T | null {
  if (weekId) return weeks.find((w) => w.id === weekId) ?? null;
  const cur = currentWeekOf(weeks, now);
  return cur && cur.deadlineAt >= now ? cur : [...weeks].sort((a, b) => a.weekNumber - b.weekNumber).find((w) => !w.finalizedAt && w.deadlineAt >= now) ?? null;
}

function courseLabel(week: { weekNumber: number; courseName: string | null }) {
  return `Week ${week.weekNumber}${isPlaceholderCourse(week.courseName) ? "" : ` – ${week.courseName}`}`;
}

/** Look a member up by phone for the kiosk flows. */
export async function kioskLookup(leagueId: string, phoneDigits: string, weekId?: string | null) {
  const prisma = getPrisma();
  const digits = phoneDigits.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) throw new LeagueError("Enter a 10-digit phone number.", 400, "PHONE_INVALID");
  const member = await findMemberByPhone(`+1${digits}`);
  if (!member) throw new LeagueError("We couldn't find a Tee24 member with that number. Members can join at the front desk or in the Tee24 app.", 404, "MEMBER_NOT_FOUND");
  const league = await loadLeague(leagueId);
  const [player, full, weeks] = await Promise.all([
    prisma.leaguePlayer.findUnique({ where: { leagueId_memberId: { leagueId, memberId: member.id } } }),
    prisma.member.findUnique({ where: { id: member.id }, select: { dob: true } }),
    prisma.leagueWeek.findMany({ where: { leagueId }, select: { id: true, weekNumber: true, opensAt: true, deadlineAt: true } }),
  ]);
  const card = await defaultCard(member.id);
  const isMinor = player?.isMinor ?? isMinorFor(full?.dob, league.minorAge);
  const week = weekId ? weeks.find((w) => w.id === weekId) ?? null : currentWeekOf(weeks);
  const existing = player && week ? await prisma.leagueScore.findUnique({ where: { weekId_playerId: { weekId: week.id, playerId: player.id } }, select: { status: true } }) : null;
  return {
    member: { id: member.id, firstName: member.firstName, lastName: member.lastName, lastInitial: member.lastName.slice(0, 1) },
    inLeague: !!player?.active,
    player: player ? { id: player.id, displayName: player.displayName, isMinor: player.isMinor, winningsEligible: player.winningsEligible } : null,
    isMinor,
    hasCard: !!card,
    card: card ? { last4: card.last4, brand: card.brand } : null,
    feeCents: isMinor ? 0 : league.weeklyFeeCents,
    /** Can this player play for money right now (card on file), or is the fee waived (minor / $0)? Playing for free needs no card. */
    canPay: isMinor || league.weeklyFeeCents <= 0 || !!card,
    alreadySubmitted: !!existing && existing.status !== "REJECTED",
    weekNumber: week?.weekNumber ?? null,
  };
}

export type KioskCheckResult = {
  isScorecard: boolean;
  cardNames: string[];
  settings: { mulligans: boolean | null; gimmeFt: number | null; greens: string | null };
  /** The chosen week's course vs. what the screen shows. */
  course: { expected: string | null; found: boolean };
  ok: boolean;
  hard: string[];
  soft: string[];
  warnings: string[];
};

/**
 * What a bay is told when the card is up but a score on it could not be read.
 * The card is not turned away: the screenshot goes to staff.
 */
const KEPT_FOR_STAFF_NOTE = "The kiosk couldn't read every score on this card. Submit anyway: the screenshot is saved and staff enter the score from it. Nothing is charged until they do.";
const KEPT_FOR_STAFF_MESSAGE = "Scorecard saved. We couldn't read your score off the card, so staff will enter it from the screenshot. Nothing is charged until then.";

/**
 * Who is on the card, as far as it could be read.
 *  - `up`: the card's table is on screen (a score was read, or the table was found).
 *  - `names`: what the kiosk shows as the names on the card: the rows that were
 *    read, then the rows that were not. A row whose name was not read is "?",
 *    whether or not its scores were (so is a card whose rows could not be
 *    counted at all); the kiosk matches any typed name to it and does not
 *    warn that the name is missing.
 *  - `forStaff`: some score on the card could not be read.
 */
function cardView(parsed: ReturnType<typeof parseScorecard>) {
  const unread = (parsed.rows ?? []).filter((r) => !r.read);
  const up = parsed.players.length > 0 || parsed.table;
  const nothingRead = up && parsed.players.length === 0 && unread.length === 0;
  return {
    up,
    names: [...parsed.players.map((p) => p.name || "?"), ...unread.map((r) => r.label || "?"), ...(nothingRead ? ["?"] : [])],
    unreadRows: unread.length,
    readRows: parsed.players.length,
    forStaff: up && (unread.length > 0 || nothingRead),
  };
}

/** Hard-failure reasons for the chosen week: closed, course not announced, or a different course on screen. */
function courseProblems(week: { weekNumber: number; courseName: string | null; teeName: string | null; opensAt: Date; deadlineAt: Date; finalizedAt: Date | null }, lines: OcrLine[] | string[], usesWeekTees: boolean, now = new Date()) {
  const hard: string[] = [];
  if (week.finalizedAt || week.deadlineAt < now) hard.push(`The deadline for week ${week.weekNumber} has passed. There are no make-up rounds.`);
  if (isPlaceholderCourse(week.courseName)) {
    hard.push(`The course for week ${week.weekNumber} hasn't been announced yet, so it can't be submitted.`);
    return { hard, found: false };
  }
  if (!weekSubmittable(week, usesWeekTees, now).ok && !week.finalizedAt && week.deadlineAt >= now) {
    hard.push(`The tees for week ${week.weekNumber} haven't been announced yet, so it can't be played ahead.`);
  }
  const found = courseOnCard(week.courseName!, lines);
  if (!found) hard.push(`This scorecard isn't for ${week.courseName}. ${courseLabel(week)} must be played on ${week.courseName} — pick the week that matches the course you played.`);
  return { hard, found };
}

/**
 * A card the kiosk was told it cannot submit, or one whose scores could not be
 * read (`kept`: it goes to staff with its screenshot): write what the kiosk
 * read to the server log. The reader can only be corrected against what a real
 * screen actually gave it.
 */
function logUnreadCard(step: "check" | "submit", weekNumber: number, reasons: string[], lines: unknown, kept = false) {
  const chunks = describeOcrLines(lines);
  const id = Math.random().toString(36).slice(2, 8);
  console.warn(`[league] ${step} ${kept ? "could not read a card, kept for staff" : "turned a card away"} (week ${weekNumber}, read ${id}, ${Array.isArray(lines) ? lines.length : 0} lines): ${reasons.join(" | ")}`);
  chunks.forEach((c, i) => console.warn(`[league] read ${id} ${i + 1}/${chunks.length}: ${c}`));
}

/**
 * Pre-flight: read the current screen (OCR lines only, no image) and tell
 * the kiosk whether a scorecard is up and which names are on it. Nothing is
 * saved or charged.
 *
 * The only things that stop a card are the week (closed, or its course not
 * announced) and a card for a different course. Gimmes and mulligans never do:
 * a setting that differs from the league's comes back as a note (`soft`). A
 * card whose scores could not be read is not stopped either; the kiosk is told
 * the screenshot will go to staff.
 */
export async function kioskCheck(locationId: string, leagueId: string, lines: OcrLine[], weekId?: string | null): Promise<KioskCheckResult> {
  const league = await loadLeague(leagueId);
  await assertLeagueVisibleAt(league, locationId);
  const weeks = await getPrisma().leagueWeek.findMany({ where: { leagueId: league.id } });
  const week = pickKioskWeek(weeks, weekId);
  if (!week) throw new LeagueError("No league week is taking scores right now", 409, "NO_OPEN_WEEK");
  const parsed = parseScorecard(lines ?? []);
  const check = checkSettings(parsed.settings, { mulligans: league.mulligans, gimmeDistanceFt: league.gimmeDistanceFt, greenSpeed: null });
  const course = courseProblems(week, lines ?? [], weeks.some((w) => !!w.teeName?.trim()));
  const view = cardView(parsed);
  const isScorecard = view.up;
  const hard = course.hard;
  if (!isScorecard || hard.length) logUnreadCard("check", week.weekNumber, isScorecard ? hard : ["No scorecard could be read on the screen.", ...hard], lines);
  else if (view.forStaff) logUnreadCard("check", week.weekNumber, [unreadReason(view)], lines, true);
  return {
    isScorecard,
    cardNames: view.names,
    settings: { mulligans: parsed.settings.mulligans, gimmeFt: parsed.settings.gimmeFt, greens: parsed.settings.greens },
    course: { expected: isPlaceholderCourse(week.courseName) ? null : week.courseName, found: course.found },
    ok: isScorecard && hard.length === 0,
    hard,
    soft: [...(isScorecard && !hard.length && view.forStaff ? [KEPT_FOR_STAFF_NOTE] : []), ...check.soft],
    warnings: parsed.warnings,
  };
}

/** Why a card went to staff when its scores were read and a name was not. */
const NAMELESS_ROW_REASON = "A row's scores were read but not its name, and the names typed in did not settle whose row it is.";

/**
 * A row whose scores were read and whose name was not can still be given to a
 * player, by elimination: it is the only such row, every row of the card was
 * read, every row that has a name is claimed by another player of this
 * submission, and this player is the only one left without a row. The row's
 * own arithmetic must hold too (its holes add up to the Out and In cells), as
 * nothing else vouches for it. Anything less goes to staff.
 */
function rowByElimination(parsed: ReturnType<typeof parseScorecard>, view: ReturnType<typeof cardView>, claims: (ParsedPlayerRow | null)[], index: number, usedRows: Set<ParsedPlayerRow>): ParsedPlayerRow | null {
  const nameless = parsed.players.filter((p) => !p.name);
  const row = nameless[0];
  if (nameless.length !== 1 || !row || usedRows.has(row)) return null;
  if (parsed.rows == null || view.unreadRows > 0) return null;
  if (!row.consistent || row.outCell == null || row.inCell == null) return null;
  if (claims[index] != null || claims.filter((c) => c == null).length !== 1) return null;
  const named = parsed.players.filter((p) => p.name);
  if (!named.every((r) => claims.filter((c) => c === r).length === 1)) return null;
  return row;
}

/** Why a card went to staff, for the log and for the staff who enter it. */
function unreadReason(view: ReturnType<typeof cardView>): string {
  if (view.unreadRows === 0) return view.readRows ? "This player's row was not among the rows that could be read." : "The card was on screen but no player's scores could be read.";
  return `${view.unreadRows} player row${view.unreadRows === 1 ? "" : "s"} on the card could not be read.`;
}

/**
 * Keep a player's submission for staff: the score could not be read off the
 * card, so the screenshot is saved and staff enter the score from it. No score
 * and no entry are written and nothing is charged. A second submission for the
 * same player and week replaces the screenshot of the first.
 */
async function keepCardForStaff(input: { leagueId: string; weekId: string; playerId: string; name: string; phone: string; play: PlayChoice; image: { mimeType: string; buffer: Buffer }; reason: string; lines: unknown; settings: Record<string, unknown>; locationId: string }) {
  const prisma = getPrisma();
  const imageId = await storeScorecardImage(input.image);
  const open = await prisma.leaguePendingCard.findFirst({ where: { weekId: input.weekId, playerId: input.playerId, status: "OPEN" }, select: { id: true, imageId: true } });
  const lines = Array.isArray(input.lines) ? input.lines.slice(0, 400) : [];
  const fields = {
    name: input.name.slice(0, 80),
    phone: input.phone.replace(/\D/g, "").slice(-10),
    play: input.play,
    imageId,
    reason: input.reason.slice(0, 300),
    ocrText: lines as Prisma.InputJsonValue,
    ocrSettings: input.settings as Prisma.InputJsonValue,
    locationId: input.locationId,
  };
  if (!open) return prisma.leaguePendingCard.create({ data: { leagueId: input.leagueId, weekId: input.weekId, playerId: input.playerId, ...fields } });
  const card = await prisma.leaguePendingCard.update({ where: { id: open.id }, data: { ...fields, heldNoticeAt: null } });
  if (open.imageId) await prisma.leagueScorecardImage.delete({ where: { id: open.imageId } }).catch(() => {});
  return card;
}

/**
 * Admin: close a card kept for staff without a score (it was a test, the wrong
 * screen, a player who is not on the card). Nothing was charged for it. The
 * screenshot is kept with the closed card.
 */
export async function dismissPendingCard(cardId: string, actorId: string) {
  const prisma = getPrisma();
  const before = await prisma.leaguePendingCard.findUnique({ where: { id: cardId }, include: { league: { select: { organizationId: true } } } });
  if (!before) throw new LeagueError("Scorecard not found", 404, "PENDING_CARD_NOT_FOUND");
  if (before.status !== "OPEN") throw new LeagueError("This scorecard has already been dealt with.", 409, "PENDING_CARD_CLOSED");
  const after = await prisma.leaguePendingCard.update({ where: { id: cardId }, data: { status: "DISMISSED", resolvedAt: new Date(), resolvedById: actorId } });
  void audit({ organizationId: before.league.organizationId, actorId, action: "league.pending-card-dismiss", entityType: "LeaguePendingCard", entityId: cardId, metadata: { weekId: before.weekId, playerId: before.playerId, name: before.name } });
  return after;
}

export async function kioskJoin(leagueId: string, phoneDigits: string, displayName?: string | null) {
  const lookup = await kioskLookup(leagueId, phoneDigits);
  const { player, created } = await joinLeague({ leagueId, memberId: lookup.member.id, displayName, via: "KIOSK" });
  return { ...lookup, inLeague: true, player: { id: player.id, displayName: player.displayName, isMinor: player.isMinor, winningsEligible: player.winningsEligible }, created };
}

export type KioskSubmitInput = {
  leagueId: string;
  weekId?: string | null;
  /** PNG/JPEG of the GSPro scorecard screen */
  imageBase64: string;
  imageMime?: string | null;
  ocr: { w: number; h: number; lines: OcrLine[] };
  /** `play` is sent by kiosk 1.5.9 and later; older kiosks only offer the buy-in, so a missing value means MONEY. */
  entries: { phone: string; name: string; play?: PlayChoice | null }[];
};

export type KioskSubmitResult = {
  ok: boolean;
  weekNumber: number;
  rejected: boolean;
  rejectReasons: string[];
  warnings: string[];
  cardNames: string[];
  results: {
    phone: string;
    name: string;
    /**
     * ACCEPTED: a score was saved, or (code SAVED_FOR_STAFF, no `gross`) the
     * screenshot was kept for staff to enter the score from.
     */
    status: "ACCEPTED" | "FAILED";
    /** FAILED detail so the kiosk can show the right fix */
    code?: string;
    message: string;
    gross?: number;
    front9?: number;
    back9?: number;
    entry?: string;
    feeCents?: number;
    joined?: boolean;
    isMinor?: boolean;
  }[];
};

/**
 * Kiosk scorecard submission: parse the screenshot, match each entered name to
 * a row on the card, settle the entry (charge the buy-in, or nothing for a
 * player who chose to play for free), then save the score with the screenshot.
 * A player whose buy-in can't be charged is rejected (nothing saved for them);
 * the other players on the card are unaffected.
 *
 * A card is turned away only when no scorecard is on screen, the week is
 * closed, or the card is for a different course. Never for gimmes or
 * mulligans: a setting that differs from the league's is a note saved with the
 * score. And never because a score could not be read: that player's
 * screenshot is kept for staff (keepCardForStaff), who enter the score.
 */
export async function kioskSubmit(locationId: string, input: KioskSubmitInput): Promise<KioskSubmitResult> {
  const prisma = getPrisma();
  const league = await loadLeague(input.leagueId);
  await assertLeagueVisibleAt(league, locationId);
  const weeks = await prisma.leagueWeek.findMany({ where: { leagueId: league.id } });
  const week = pickKioskWeek(weeks, input.weekId);
  if (!week) throw new LeagueError("No league week is taking scores right now", 409, "NO_OPEN_WEEK");
  assertWeekOpen(week);
  if (!Array.isArray(input.entries) || input.entries.length === 0) throw new LeagueError("Add at least one player", 400, "ENTRIES_REQUIRED");
  if (input.entries.length > 5) throw new LeagueError("Up to 5 players per scorecard", 400, "TOO_MANY_ENTRIES");

  const parsed = parseScorecard(input.ocr?.lines ?? []);
  const warnings = [...parsed.warnings];
  const rejectReasons: string[] = [];
  const view = cardView(parsed);
  if (!view.up) rejectReasons.push("We couldn't read a scorecard on the screen. Open the scorecard in GSPro (after the 18th hole) and try again.");
  rejectReasons.push(...courseProblems(week, input.ocr?.lines ?? [], weeks.some((w) => !!w.teeName?.trim())).hard);
  const check = checkSettings(parsed.settings, { mulligans: league.mulligans, gimmeDistanceFt: league.gimmeDistanceFt, greenSpeed: null });
  warnings.push(...check.soft);
  const cardNames = view.names;

  const image = parseDataUrl(input.imageBase64.startsWith("data:") ? input.imageBase64 : `data:${input.imageMime || "image/png"};base64,${input.imageBase64}`);
  const ocrSettings = { ...parsed.settings, check } as unknown as Record<string, unknown>;

  const results: KioskSubmitResult["results"] = [];
  if (rejectReasons.length) {
    logUnreadCard("submit", week.weekNumber, rejectReasons, input.ocr?.lines);
    for (const e of input.entries) results.push({ phone: e.phone, name: e.name, status: "FAILED", code: "CARD_REJECTED", message: rejectReasons[0]! });
    return { ok: false, weekNumber: week.weekNumber, rejected: true, rejectReasons, warnings, cardNames, results };
  }

  const usedRows = new Set<ParsedPlayerRow>();
  const kept: string[] = [];
  const keptWhy = new Set<string>();
  const seenPhones = new Set<string>();
  // Which named row each typed name points at, before anyone is matched: a row
  // with no name can only be given out once the others are spoken for.
  const namedRows = parsed.players.filter((p) => p.name);
  const claims = input.entries.map((e) => (e.name?.trim() ? (bestNameMatch(e.name.trim(), namedRows, (p) => [p.name])?.match ?? null) : null));
  for (const [index, e] of input.entries.entries()) {
    const digits = (e.phone ?? "").replace(/\D/g, "").slice(-10);
    if (seenPhones.has(digits)) {
      results.push({ phone: e.phone, name: e.name, status: "FAILED", code: "DUPLICATE_PHONE", message: "That phone number is already on this submission." });
      continue;
    }
    seenPhones.add(digits);
    try {
      const lookup = await kioskLookup(league.id, e.phone, week.id);
      if (lookup.alreadySubmitted) {
        results.push({ phone: e.phone, name: e.name, status: "FAILED", code: "ALREADY_SUBMITTED", message: `${lookup.member.firstName} already has a week ${week.weekNumber} score. One round per week — no re-dos.` });
        continue;
      }
      // Match the typed name (or the member's name) to a card row.
      const candidates = namedRows.filter((p) => !usedRows.has(p));
      const typed = e.name?.trim() || `${lookup.member.firstName} ${lookup.member.lastName}`;
      const match =
        bestNameMatch(typed, candidates, (p) => [p.name]) ??
        bestNameMatch(`${lookup.member.firstName} ${lookup.member.lastName}`, candidates, (p) => [p.name]) ??
        bestNameMatch(lookup.member.firstName, candidates, (p) => [p.name], 0.9);
      // No row for this player. When some row of the card could not be read
      // (or the rows could not be counted and every row that was read belongs
      // to someone else), that row may well be theirs: the screenshot goes to
      // staff. Only when every row was read is the name simply not on the card.
      // A row read without its name is given to the one player it can belong
      // to (rowByElimination); when that cannot be told, it goes to staff too.
      const unnamed = match ? null : rowByElimination(parsed, view, claims, index, usedRows);
      const spareUnnamed = parsed.players.some((p) => !p.name && !usedRows.has(p));
      const forStaff = !match && !unnamed && (view.forStaff || spareUnnamed || (parsed.rows == null && candidates.length === 0));
      if (!match && !unnamed && !forStaff) {
        results.push({ phone: e.phone, name: e.name, status: "FAILED", code: "NAME_NOT_ON_CARD", message: `"${typed}" isn't on this scorecard. Names on the card: ${cardNames.join(", ") || "none"}.` });
        continue;
      }
      const row = match?.match ?? unnamed;
      const rowName = row?.name || typed;
      const play: PlayChoice = e.play === "FREE" ? "FREE" : "MONEY";
      if (play === "MONEY" && !lookup.canPay) {
        // Fail fast before touching the roster: no card, nothing to charge.
        results.push({ phone: e.phone, name: rowName, status: "FAILED", code: "PAYMENT_REQUIRED", message: `No card on file for the $${(league.weeklyFeeCents / 100).toFixed(0)} buy-in. ${ADD_CARD_HINT}${e.play ? " Or submit again and choose Play for free." : ""}` });
        continue;
      }
      if (row) {
        usedRows.add(row);
        if (!row.consistent) warnings.push(`${rowName}: the hole-by-hole numbers didn't add up to the totals on the card; please check the saved scorecard.`);
        if (unnamed) warnings.push(`${typed}: the name on this row of the card could not be read. The score was taken from the one row the other players did not claim; please check it against the saved scorecard.`);
      }

      let joined = false;
      let playerId = lookup.player?.id ?? null;
      let isMinor = lookup.player?.isMinor ?? lookup.isMinor;
      if (!lookup.inLeague) {
        const j = await joinLeague({ leagueId: league.id, memberId: lookup.member.id, displayName: typed, via: "KIOSK" });
        joined = j.created;
        playerId = j.player.id;
        isMinor = j.player.isMinor;
      } else if (lookup.player && !lookup.player.displayName && normName(typed) !== normName(`${lookup.member.firstName} ${lookup.member.lastName}`)) {
        // Remember the scorecard name for next time.
        await prisma.leaguePlayer.update({ where: { id: lookup.player.id }, data: { displayName: typed } }).catch(() => {});
      }
      if (!row) {
        const reason = !view.forStaff && spareUnnamed ? NAMELESS_ROW_REASON : unreadReason(view);
        await keepCardForStaff({ leagueId: league.id, weekId: week.id, playerId: playerId!, name: typed, phone: e.phone, play, image, reason, lines: input.ocr?.lines, settings: ocrSettings, locationId });
        kept.push(typed);
        keptWhy.add(reason);
        results.push({ phone: e.phone, name: typed, status: "ACCEPTED", code: "SAVED_FOR_STAFF", message: KEPT_FOR_STAFF_MESSAGE, joined, isMinor });
        continue;
      }
      const { score, entry } = await saveScore({
        league,
        week,
        player: { id: playerId!, memberId: lookup.member.id, isMinor },
        holes: cleanHoles(row.holes),
        source: "KIOSK",
        play,
        submittedByMemberId: lookup.member.id,
        image,
        ocrText: parsed.text,
        ocrSettings,
        par: parsed.par,
      });
      results.push({
        phone: e.phone,
        name: rowName,
        status: "ACCEPTED",
        message:
          entry.status === "PAID"
            ? `Submitted · playing for money · $${(entry.feeCents / 100).toFixed(0)} charged to card ending ${lookup.card?.last4 ?? "····"}`
            : entry.status === "FREE"
              ? "Submitted · playing for free · no charge, not eligible for winnings"
              : isMinor
                ? "Submitted · no charge (under 18)"
                : "Submitted · no charge",
        gross: score.gross,
        front9: score.front9,
        back9: score.back9,
        entry: entry.status,
        feeCents: entry.feeCents,
        joined,
        isMinor,
      });
    } catch (err) {
      results.push({ phone: e.phone, name: e.name, status: "FAILED", code: err instanceof LeagueError ? err.code : "ERROR", message: err instanceof Error ? err.message : "Could not submit" });
    }
  }
  if (kept.length) {
    logUnreadCard("submit", week.weekNumber, [...keptWhy, `kept for ${kept.join(", ")}`], input.ocr?.lines, true);
    void adminNotify({
      organizationId: league.organizationId,
      locationId: league.locationId,
      kind: "league.scorecard-to-enter",
      severity: "WARN",
      title: `League scorecard to enter by hand — week ${week.weekNumber}: ${kept.join(", ")}`,
      body: [
        `The bay could not read ${kept.length === 1 ? "this player's score" : "these players' scores"} off the scorecard, so the screenshot was saved instead. Open League → Scores, look at the screenshot and enter the score. Nothing is charged until you do, and week ${week.weekNumber}'s results wait for it.`,
        ...keptWhy,
        ...warnings,
      ].join("\n").slice(0, 1500),
      link: `/admin/league/${league.id}?tab=scores`,
    });
  } else if (warnings.length || results.some((r) => r.status === "FAILED")) {
    void adminNotify({
      organizationId: league.organizationId,
      locationId: league.locationId,
      kind: "league.kiosk-submission",
      severity: results.every((r) => r.status === "FAILED") ? "WARN" : "INFO",
      title: `Kiosk league submission — week ${week.weekNumber}`,
      body: [...results.map((r) => `${r.name}: ${r.status.toLowerCase()} — ${r.message}`), ...warnings].join("\n").slice(0, 1500),
      link: `/admin/league/${league.id}?week=${week.id}`,
    });
  }
  return { ok: results.some((r) => r.status === "ACCEPTED"), weekNumber: week.weekNumber, rejected: false, rejectReasons, warnings, cardNames, results };
}

/* ───────────────────────────── finalize / compute ───────────────────────────── */

/**
 * Cron: finalize every week whose deadline has passed.
 *
 * A week with a scorecard still waiting for staff to enter (LeaguePendingCard,
 * OPEN) is held: a closed week cannot take a new score, so closing it would
 * throw that player's round away. Staff are told once per card. The weeks
 * after a held week wait too, so weeks always close in order. It closes on the
 * next run after the card is entered or dismissed (the cron runs every 15 min).
 */
export async function runLeagueDeadlines(now = new Date()) {
  const prisma = getPrisma();
  const due = await prisma.leagueWeek.findMany({ where: { deadlineAt: { lte: now }, finalizedAt: null, league: { status: { in: ["OPEN", "ACTIVE"] } } }, select: { id: true, leagueId: true, weekNumber: true, league: { select: { organizationId: true, locationId: true, name: true } } }, orderBy: [{ leagueId: "asc" }, { weekNumber: "asc" }] });
  const done: string[] = [];
  const held: string[] = [];
  const heldLeagues = new Set<string>();
  for (const w of due) {
    if (heldLeagues.has(w.leagueId)) {
      held.push(w.id);
      continue;
    }
    try {
      const waiting = await prisma.leaguePendingCard.findMany({ where: { weekId: w.id, status: "OPEN" }, select: { id: true, name: true, heldNoticeAt: true } });
      if (waiting.length) {
        held.push(w.id);
        heldLeagues.add(w.leagueId);
        const untold = waiting.filter((c) => !c.heldNoticeAt);
        if (untold.length) {
          await prisma.leaguePendingCard.updateMany({ where: { id: { in: untold.map((c) => c.id) } }, data: { heldNoticeAt: now } });
          void adminNotify({
            organizationId: w.league.organizationId,
            locationId: w.league.locationId,
            kind: "league.week-held",
            severity: "ERROR",
            title: `League week ${w.weekNumber} can't close: ${waiting.length} scorecard${waiting.length === 1 ? "" : "s"} waiting to be entered`,
            body: `Week ${w.weekNumber}'s deadline has passed, but ${waiting.map((c) => c.name).join(", ")} submitted a scorecard the bay could not read. Open League → Scores and enter the score from the screenshot, or dismiss it. Results, winnings and next week's teams wait until then.`,
            link: `/admin/league/${w.leagueId}?tab=scores`,
          });
        }
        continue;
      }
      await computeWeek(w.id, { recompute: false });
      done.push(w.id);
    } catch (e) {
      console.error(`[league] finalize week ${w.id} failed`, e);
    }
  }
  return { finalized: done.length, weekIds: done, held: held.length, heldWeekIds: held };
}

/**
 * Reveal + compute a week. Idempotent; `recompute` re-runs a finalized week
 * (after an admin edits a score) and reverses its previous payouts/pot moves.
 */
export async function computeWeek(weekId: string, opts: { recompute?: boolean; actorId?: string; /** internal: false while a recompute is already working through the later weeks */ cascade?: boolean } = {}) {
  const prisma = getPrisma();
  const week = await prisma.leagueWeek.findUnique({ where: { id: weekId }, include: { league: { include: { location: { select: { id: true, name: true, slug: true, timezone: true, organizationId: true } } } } } });
  if (!week) throw new LeagueError("Week not found", 404, "WEEK_NOT_FOUND");
  if (week.finalizedAt && !opts.recompute) return { weekId, skipped: true, paidOutChanged: [] };
  if (!week.finalizedAt) {
    // A closed week cannot take a new score: closing now would throw these players' rounds away.
    const waiting = await prisma.leaguePendingCard.count({ where: { weekId, status: "OPEN" } });
    if (waiting) throw new LeagueError(`${waiting} scorecard${waiting === 1 ? " is" : "s are"} waiting to be entered for week ${week.weekNumber}. Enter ${waiting === 1 ? "it" : "them"} from the screenshot on the Scores tab (or dismiss ${waiting === 1 ? "it" : "them"}) before closing the week.`, 409, "PENDING_CARDS");
  }
  const league = week.league;
  const hs = hcSettings(league);
  const ps = ptSettings(league);

  const [allWeeks, players, allScores, pastResults] = await Promise.all([
    prisma.leagueWeek.findMany({ where: { leagueId: league.id }, orderBy: { weekNumber: "asc" } }),
    prisma.leaguePlayer.findMany({ where: { leagueId: league.id }, include: { member: { select: { firstName: true, lastName: true } } } }),
    prisma.leagueScore.findMany({ where: { leagueId: league.id, status: { not: "REJECTED" } }, include: { week: { select: { weekNumber: true } } } }),
    prisma.leagueWeekResult.findMany({ where: { week: { leagueId: league.id } } }),
  ]);
  void pastResults;

  // Weeks that are closed = every week whose deadline has passed up to and including this one.
  const revealedWeeks = new Set(allWeeks.filter((w) => w.weekNumber <= week.weekNumber && (w.revealedAt || w.id === week.id)).map((w) => w.weekNumber));
  const scoresFlat = allScores.map((s) => ({ playerId: s.playerId, weekNumber: s.week.weekNumber, gross: s.gross, id: s.id, holes: s.holes as number[], weekId: s.weekId }));
  const lows = weekLows(scoresFlat);
  const byPlayer = new Map<string, typeof scoresFlat>();
  for (const s of scoresFlat) byPlayer.set(s.playerId, [...(byPlayer.get(s.playerId) ?? []), s]);

  /** Winnings already handed over that a recompute changed or took away (staff must sort the difference out by hand). */
  const paidOutChanged: { playerId: string; name: string; kind: string; weekNumber: number; wasCents: number; nowCents: number }[] = [];

  await prisma.$transaction(async (tx) => {
    // 1. Reveal + accept every submitted score of this week.
    await tx.leagueScore.updateMany({ where: { weekId: week.id, status: "SUBMITTED" }, data: { status: "ACCEPTED" } });

    // 2. Handicaps in force for this week (+ retroactively for opening weeks when the opening period just closed).
    const targetWeeks = week.weekNumber === league.openingWeeks ? allWeeks.filter((w) => w.weekNumber <= league.openingWeeks) : [week];
    const weekLow = lows.get(week.weekNumber);
    for (const tw of targetWeeks) {
      const twLow = lows.get(tw.weekNumber);
      for (const p of players) {
        const hc = handicapForWeek({ weekNumber: tw.weekNumber, playerScores: byPlayer.get(p.id) ?? [], lows, revealedWeeks, settings: hs });
        const mine = (byPlayer.get(p.id) ?? []).find((s) => s.weekNumber === tw.weekNumber);
        const sb = mine && twLow !== undefined ? strokesBack(mine.gross, twLow, hs.handicapCap) : null;
        if (hc || sb != null) {
          await tx.leagueHandicap.upsert({
            where: { weekId_playerId: { weekId: tw.id, playerId: p.id } },
            create: { weekId: tw.id, playerId: p.id, handicap: hc?.handicap ?? 0, strokesBack: sb, roundsUsed: hc?.roundsUsed ?? 0 },
            update: { handicap: hc?.handicap ?? 0, strokesBack: sb, roundsUsed: hc?.roundsUsed ?? 0, computedAt: new Date() },
          });
        }
        if (mine) await tx.leagueScore.update({ where: { id: mine.id }, data: { handicap: hc?.handicap ?? null, net: hc ? mine.gross - hc.handicap : null } });
      }
    }
    void weekLow;

    // 2b. When the opening period just closed, the earlier opening weeks now
    // have handicaps: fill in their handicapped ranks + points. Money for those
    // weeks was already settled when they closed and is left untouched.
    for (const tw of targetWeeks) {
      if (tw.id === week.id) continue;
      const twScores = scoresFlat.filter((s) => s.weekNumber === tw.weekNumber);
      const twHc = new Map<string, number | null>();
      for (const s of twScores) twHc.set(s.playerId, handicapForWeek({ weekNumber: tw.weekNumber, playerScores: byPlayer.get(s.playerId) ?? [], lows, revealedWeeks, settings: hs })?.handicap ?? null);
      const twNetRanks = rankByScore(twScores.filter((s) => twHc.get(s.playerId) != null), (s) => s.gross - (twHc.get(s.playerId) as number));
      const twResults = await tx.leagueWeekResult.findMany({ where: { weekId: tw.id } });
      for (const r of twResults) {
        const sc = twScores.find((x) => x.playerId === r.playerId);
        const netRank = sc ? twNetRanks.get(sc) ?? null : null;
        const netPoints = pointsForRank(netRank, ps);
        if (netRank !== r.netRank || netPoints !== r.netPoints) {
          await tx.leagueWeekResult.update({ where: { id: r.id }, data: { netRank, netPoints, totalPoints: r.grossPoints + netPoints + r.teamPoints } });
        }
      }
    }

    // 3. Ranks + individual points for this week.
    const thisWeek = scoresFlat.filter((s) => s.weekNumber === week.weekNumber);
    const hcMap = new Map<string, number | null>();
    for (const s of thisWeek) {
      const hc = handicapForWeek({ weekNumber: week.weekNumber, playerScores: byPlayer.get(s.playerId) ?? [], lows, revealedWeeks, settings: hs });
      hcMap.set(s.playerId, hc?.handicap ?? null);
    }
    const grossRanks = rankByScore(thisWeek, (s) => s.gross);
    const netRows = thisWeek.filter((s) => hcMap.get(s.playerId) != null);
    const netRanks = rankByScore(netRows, (s) => s.gross - (hcMap.get(s.playerId) as number));

    // 4. Team matches for this week (teams were drawn when the previous week closed; draw now if missing).
    let teams = await tx.leagueTeam.findMany({ where: { weekId: week.id } });
    let matches = await tx.leagueMatch.findMany({ where: { weekId: week.id } });
    if (teams.length === 0) {
      const active = players.filter((p) => p.active && (byPlayer.get(p.id) ?? []).some((s) => s.weekNumber <= week.weekNumber));
      const drawn = await drawTeamsForWeek(tx, league.id, week.id, active.map((p) => ({ playerId: p.id, handicap: hcMap.get(p.id) ?? null })), allWeeks.filter((w) => w.weekNumber < week.weekNumber).map((w) => w.id));
      teams = drawn.teams;
      matches = drawn.matches;
    }
    const cardOf = (pid: string | null): HoleCard => {
      if (!pid) return null;
      const s = thisWeek.find((x) => x.playerId === pid);
      return s && Array.isArray(s.holes) && s.holes.length === 18 ? s.holes : null;
    };
    const teamPoints = new Map<string, number>();
    const teamWinners: string[] = [];
    const teamMargins: TeamResult[] = [];
    const bestBallTotal = (cards: HoleCard[]) => {
      const bb = bestBall(cards);
      return bb.every((h) => h != null) ? sum(bb as number[]) : Number.POSITIVE_INFINITY;
    };
    for (const m of matches) {
      const t1 = teams.find((t) => t.id === m.team1Id)!;
      const t2 = m.team2Id ? teams.find((t) => t.id === m.team2Id) ?? null : null;
      const t1Cards = [cardOf(t1.player1Id), cardOf(t1.player2Id)];
      const t2Cards = t2 ? [cardOf(t2.player1Id), cardOf(t2.player2Id)] : null;
      const r = playMatch(t1Cards, t2Cards);
      const winnerTeamId = r.winner === 1 ? t1.id : r.winner === 2 ? t2?.id ?? null : null;
      await tx.leagueMatch.update({ where: { id: m.id }, data: { team1Holes: r.team1Holes, team2Holes: r.team2Holes, winnerTeamId, outcome: r.outcome, computedAt: new Date() } });
      const give = (t: typeof t1 | null, pts: number) => {
        if (!t) return;
        for (const pid of [t.player1Id, t.player2Id]) if (pid) teamPoints.set(pid, (teamPoints.get(pid) ?? 0) + pts);
      };
      if (r.outcome === "TIE") {
        give(t1, ps.pointsTeamTie);
        give(t2, ps.pointsTeamTie);
      } else if (winnerTeamId) {
        const wt = winnerTeamId === t1.id ? t1 : t2;
        give(wt, ps.pointsTeamWin);
        if (wt) {
          teamWinners.push(wt.id);
          if (r.outcome === "PLAYED") teamMargins.push({ teamId: wt.id, margin: Math.abs(r.team1Holes - r.team2Holes), bestBallTotal: bestBallTotal(wt.id === t1.id ? t1Cards : t2Cards!), players: [wt.player1Id, wt.player2Id].filter(Boolean) as string[] });
        }
      }
    }

    // 5. Results rows.
    await tx.leagueWeekResult.deleteMany({ where: { weekId: week.id } });
    const resultRows: Prisma.LeagueWeekResultCreateManyInput[] = [];
    const participants = new Set<string>([...thisWeek.map((s) => s.playerId), ...teamPoints.keys()]);
    for (const pid of participants) {
      const s = thisWeek.find((x) => x.playerId === pid);
      const grossRank = s ? grossRanks.get(s) ?? null : null;
      const netRank = s ? netRanks.get(s) ?? null : null;
      const grossPoints = pointsForRank(grossRank, ps);
      const netPoints = pointsForRank(netRank, ps);
      const tp = teamPoints.get(pid) ?? 0;
      resultRows.push({ weekId: week.id, playerId: pid, grossRank, netRank, grossPoints, netPoints, teamPoints: tp, totalPoints: grossPoints + netPoints + tp, payoutCents: 0 });
    }
    if (resultRows.length) await tx.leagueWeekResult.createMany({ data: resultRows });

    // 6. Money. Reverse this week's previous payouts / pot move when recomputing.
    const prevPayouts = await tx.leaguePayout.findMany({ where: { weekId: week.id } });
    // Players whose winnings for this week were forfeited stay forfeited after a recompute.
    const prevForfeits = new Map<string, { forfeitedAt: Date; forfeitReason: string | null; clawbackInvoiceId: string | null; cents: number }>();
    for (const p of prevPayouts) {
      if (!p.forfeitedAt || p.kind === "ADJUSTMENT") continue;
      const cur = prevForfeits.get(p.playerId);
      prevForfeits.set(p.playerId, { forfeitedAt: p.forfeitedAt, forfeitReason: p.forfeitReason, clawbackInvoiceId: p.clawbackInvoiceId ?? cur?.clawbackInvoiceId ?? null, cents: (cur?.cents ?? 0) + p.amountCents });
    }
    const prevForfeitCents = [...prevForfeits.values()].reduce((a, f) => a + f.cents, 0);
    // Winnings already ticked "paid out" stay ticked when the same player still wins the same amount.
    const prevPaid = new Map<string, { paidAt: Date; cents: number; playerId: string; kind: string }>();
    for (const p of prevPayouts) if (p.paidAt && !p.forfeitedAt && p.kind !== "ADJUSTMENT") prevPaid.set(`${p.playerId}|${p.kind}`, { paidAt: p.paidAt, cents: p.amountCents, playerId: p.playerId, kind: p.kind });
    if (prevPayouts.length || week.toChampionshipCents) {
      await tx.leaguePayout.deleteMany({ where: { weekId: week.id, kind: { not: "ADJUSTMENT" } } });
      await tx.league.update({ where: { id: league.id }, data: { championshipPotCents: { decrement: week.toChampionshipCents + prevForfeitCents } } });
    }
    const potAgg = await tx.leagueEntry.aggregate({ where: { weekId: week.id, status: "PAID" }, _sum: { feeCents: true } });
    const potCents = potAgg._sum.feeCents ?? 0;
    // In the money this week: bought in (or comped by staff), an adult, and not flagged. A FREE entry is not.
    const moneyEntries = new Set((await tx.leagueEntry.findMany({ where: { weekId: week.id, status: { in: [...MONEY_ENTRY_STATUSES] } }, select: { playerId: true } })).map((e) => e.playerId));
    const eligible = (pid: string) => {
      const p = players.find((x) => x.id === pid);
      return !!p && p.winningsEligible && !p.isMinor && moneyEntries.has(pid);
    };
    // Winners are decided among the players in the money only. Points and the
    // ranks shown on the leaderboard (above) still count everybody.
    const grossMoney = moneyPlaces(thisWeek, (s) => s.gross, eligible);
    const netMoney = moneyPlaces(netRows, (s) => s.gross - (hcMap.get(s.playerId) as number), eligible);
    const teamMoney = teamMoneyPlaces(teamMargins, eligible);
    const pay = weeklyPayouts({
      potCents,
      settings: { firstPlacePct: league.firstPlacePct, firstPlaceCapCents: league.firstPlaceCapCents, secondPlacePct: league.secondPlacePct, secondPlaceCapCents: league.secondPlaceCapCents },
      first: { gross: grossMoney.first, net: netMoney.first, team: teamMoney.first },
      second: { gross: grossMoney.second, net: netMoney.second, team: teamMoney.second },
      eligible,
    });
    let reForfeitCents = 0;
    if (pay.lines.length) {
      await tx.leaguePayout.createMany({
        data: pay.lines.map((l) => {
          const f = prevForfeits.get(l.playerId);
          const paid = prevPaid.get(`${l.playerId}|${l.kind}`);
          return { leagueId: league.id, weekId: week.id, playerId: l.playerId, amountCents: l.amountCents, kind: l.kind as PayoutKind, note: payoutNote(l.kind as PayoutKind, week.weekNumber), ...(!f && paid && paid.cents === l.amountCents ? { paidAt: paid.paidAt } : {}), ...(f ? { forfeitedAt: f.forfeitedAt, forfeitReason: f.forfeitReason, clawbackInvoiceId: f.clawbackInvoiceId } : {}) };
        }),
      });
      for (const l of pay.lines) {
        if (prevForfeits.has(l.playerId)) reForfeitCents += l.amountCents;
        else await tx.leagueWeekResult.updateMany({ where: { weekId: week.id, playerId: l.playerId }, data: { payoutCents: { increment: l.amountCents } } });
      }
    }
    for (const was of prevPaid.values()) {
      const now = pay.lines.find((l) => l.playerId === was.playerId && l.kind === was.kind && !prevForfeits.has(l.playerId));
      if (now?.amountCents === was.cents) continue;
      const pl = players.find((x) => x.id === was.playerId);
      paidOutChanged.push({ playerId: was.playerId, name: pl ? playerName(pl) : "A player", kind: was.kind, weekNumber: week.weekNumber, wasCents: was.cents, nowCents: now?.amountCents ?? 0 });
    }
    await tx.league.update({ where: { id: league.id }, data: { championshipPotCents: { increment: pay.toChampionshipCents + reForfeitCents }, status: league.status === "OPEN" ? "ACTIVE" : undefined } });
    await tx.leagueWeek.update({ where: { id: week.id }, data: { potCents, paidOutCents: pay.paidOutCents - reForfeitCents, toChampionshipCents: pay.toChampionshipCents, revealedAt: week.revealedAt ?? new Date(), finalizedAt: new Date() } });

    // 7. Next week: handicaps in force + teams.
    const next = allWeeks.find((w) => w.weekNumber === week.weekNumber + 1);
    if (next) {
      const revealedPlusThis = new Set([...revealedWeeks, week.weekNumber]);
      const nextHc = new Map<string, number | null>();
      for (const p of players) {
        const hc = handicapForWeek({ weekNumber: next.weekNumber, playerScores: byPlayer.get(p.id) ?? [], lows, revealedWeeks: revealedPlusThis, settings: hs });
        nextHc.set(p.id, hc?.handicap ?? null);
        if (hc) {
          await tx.leagueHandicap.upsert({
            where: { weekId_playerId: { weekId: next.id, playerId: p.id } },
            create: { weekId: next.id, playerId: p.id, handicap: hc.handicap, roundsUsed: hc.roundsUsed },
            update: { handicap: hc.handicap, roundsUsed: hc.roundsUsed, computedAt: new Date() },
          });
        }
      }
      // Teams for next week: every active player who has played at least once this season.
      // A recompute (a score corrected after the week closed) never redraws teams that
      // are already out: players have seen their partner, and the week may already
      // have been played. Redrawing them would throw away that week's matches.
      const nextHasTeams = (await tx.leagueTeam.count({ where: { weekId: next.id } })) > 0;
      if (!(opts.recompute && nextHasTeams)) {
        await tx.leagueMatch.deleteMany({ where: { weekId: next.id } });
        await tx.leagueTeam.deleteMany({ where: { weekId: next.id } });
        const active = players.filter((p) => p.active && (byPlayer.get(p.id) ?? []).length > 0);
        await drawTeamsForWeek(tx, league.id, next.id, active.map((p) => ({ playerId: p.id, handicap: nextHc.get(p.id) ?? null })), allWeeks.filter((w) => w.weekNumber <= week.weekNumber).map((w) => w.id));
      }
    }
  }, { timeout: 60_000, maxWait: 10_000 });

  void audit({ organizationId: league.organizationId, actorId: opts.actorId, action: "league.week-finalize", entityType: "LeagueWeek", entityId: week.id, metadata: { recompute: !!opts.recompute, ...(paidOutChanged.length ? { paidOutChanged } : {}) } });
  if (paidOutChanged.length) {
    void adminNotify({
      organizationId: league.organizationId,
      locationId: league.locationId,
      kind: "league.paid-winnings-changed",
      severity: "WARN",
      title: `League week ${week.weekNumber}: winnings already paid out have changed`,
      body: paidOutChanged.map((c) => `${c.name}: was paid $${(c.wasCents / 100).toFixed(2)}, now due $${(c.nowCents / 100).toFixed(2)}`).join("\n").slice(0, 1500),
      link: `/admin/league/${league.id}?tab=money`,
    });
  }
  // A handicap is built from every earlier round, so a change in a closed week
  // carries into the closed weeks after it. Work those out again too, in order,
  // so handicapped results, points and winnings all agree with the scores.
  if (opts.recompute && opts.cascade !== false) {
    const later = allWeeks.filter((w) => w.weekNumber > week.weekNumber && w.finalizedAt).sort((a, b) => a.weekNumber - b.weekNumber);
    for (const w of later) {
      const r = await computeWeek(w.id, { recompute: true, actorId: opts.actorId, cascade: false });
      paidOutChanged.push(...r.paidOutChanged);
    }
  }
  return { weekId, skipped: false, paidOutChanged };
}

function payoutNote(kind: PayoutKind, weekNumber: number) {
  const label: Record<PayoutKind, string> = { GROSS_1: "1st · straight", GROSS_2: "2nd · straight", NET_1: "1st · handicapped", NET_2: "2nd · handicapped", TEAM_1: "Team of the week", TEAM_2: "2nd team" };
  return `Week ${weekNumber} — ${label[kind]}`;
}

async function drawTeamsForWeek(tx: Prisma.TransactionClient, leagueId: string, weekId: string, pairable: { playerId: string; handicap: number | null }[], historyWeekIds: string[]) {
  void leagueId;
  const history = { partners: new Set<string>(), opponents: new Set<string>() };
  if (historyWeekIds.length) {
    const past = await tx.leagueTeam.findMany({ where: { weekId: { in: historyWeekIds } }, include: { homeMatches: { include: { team2: true } } } });
    for (const t of past) {
      if (t.player2Id) history.partners.add(pairKey(t.player1Id, t.player2Id));
      for (const m of t.homeMatches) {
        if (!m.team2) continue;
        for (const a of [t.player1Id, t.player2Id]) for (const b of [m.team2.player1Id, m.team2.player2Id]) if (a && b) history.opponents.add(pairKey(a, b));
      }
    }
  }
  const seed = [...weekId].reduce((s, c) => s + c.charCodeAt(0), 0);
  const drawn = drawTeams(pairable, history, seed);
  const teams = [];
  for (const t of drawn.teams) teams.push(await tx.leagueTeam.create({ data: { weekId, teamNumber: t.teamNumber, player1Id: t.player1Id, player2Id: t.player2Id } }));
  const matches = [];
  for (const m of drawn.matches) {
    const t1 = teams.find((t) => t.teamNumber === m.team1)!;
    const t2 = m.team2 ? teams.find((t) => t.teamNumber === m.team2) ?? null : null;
    matches.push(await tx.leagueMatch.create({ data: { weekId, team1Id: t1.id, team2Id: t2?.id ?? null, outcome: t2 ? "NOT_PLAYED" : "BYE" } }));
  }
  return { teams, matches };
}

/** Admin: redraw an upcoming (not finalized) week's teams. */
export async function regenerateTeams(weekId: string, actorId?: string) {
  const prisma = getPrisma();
  const week = await prisma.leagueWeek.findUnique({ where: { id: weekId }, include: { league: true } });
  if (!week) throw new LeagueError("Week not found", 404, "WEEK_NOT_FOUND");
  if (week.finalizedAt) throw new LeagueError("This week is finalized; edit scores instead.", 409, "WEEK_FINALIZED");
  const [players, hcs, weeks] = await Promise.all([
    prisma.leaguePlayer.findMany({ where: { leagueId: week.leagueId, active: true }, include: { _count: { select: { scores: { where: { status: { not: "REJECTED" } } } } } } }),
    prisma.leagueHandicap.findMany({ where: { weekId } }),
    prisma.leagueWeek.findMany({ where: { leagueId: week.leagueId, weekNumber: { lt: week.weekNumber } }, select: { id: true } }),
  ]);
  const hcMap = new Map(hcs.map((h) => [h.playerId, h.handicap]));
  const pairable = players.filter((p) => p._count.scores > 0 || week.weekNumber === 1).map((p) => ({ playerId: p.id, handicap: hcMap.get(p.id) ?? null }));
  await prisma.$transaction(async (tx) => {
    await tx.leagueMatch.deleteMany({ where: { weekId } });
    await tx.leagueTeam.deleteMany({ where: { weekId } });
    await drawTeamsForWeek(tx, week.leagueId, weekId, pairable, weeks.map((w) => w.id));
  });
  void audit({ organizationId: week.league.organizationId, actorId, action: "league.teams-redraw", entityType: "LeagueWeek", entityId: weekId });
  return { ok: true, teams: pairable.length };
}

/** Admin: championship payouts (100% of the pot given away) and close the league. */
export async function awardChampionship(leagueId: string, awards: { playerId: string; amountCents: number; note?: string | null }[], actorId: string) {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const total = awards.reduce((s, a) => s + Math.max(0, Math.round(a.amountCents)), 0);
  // The pot is paid only to players who can win money and bought in during the season.
  // Players who only played for free qualify for the championship but are not paid from it.
  const standings = await leagueStandings(leagueId);
  for (const a of awards) {
    if (!(a.amountCents > 0)) continue;
    const row = standings.find((r) => r.playerId === a.playerId);
    if (!row) throw new LeagueError("That player is not an active player in this league", 400, "PLAYER_NOT_FOUND");
    if (!row.winningsEligible) throw new LeagueError(`${row.name} is not eligible for winnings`, 400, "NOT_POT_ELIGIBLE");
    if (!row.championshipPotEligible) throw new LeagueError(`${row.name} only played for free this season. Free players can qualify for the championship but can't be paid from the pot.`, 400, "NOT_POT_ELIGIBLE");
  }
  if (total > league.championshipPotCents) throw new LeagueError(`Awards ($${(total / 100).toFixed(2)}) exceed the championship pot ($${(league.championshipPotCents / 100).toFixed(2)})`, 400, "POT_EXCEEDED");
  await prisma.$transaction(async (tx) => {
    if (awards.length) await tx.leaguePayout.createMany({ data: awards.filter((a) => a.amountCents > 0).map((a) => ({ leagueId, playerId: a.playerId, amountCents: Math.round(a.amountCents), kind: "CHAMPIONSHIP", note: a.note?.trim() || "League Championship" })) });
    await tx.league.update({ where: { id: leagueId }, data: { championshipPotCents: { decrement: total }, status: "COMPLETE" } });
  });
  void audit({ organizationId: league.organizationId, actorId, action: "league.championship-award", entityType: "League", entityId: leagueId, metadata: { total, awards: awards.length } });
  return { ok: true, total };
}

export async function markPayoutPaid(payoutId: string, paid: boolean, actorId: string) {
  const prisma = getPrisma();
  const before = await prisma.leaguePayout.findUnique({ where: { id: payoutId }, select: { forfeitedAt: true } });
  if (!before) throw new LeagueError("Payout not found", 404, "PAYOUT_NOT_FOUND");
  if (before.forfeitedAt) throw new LeagueError("These winnings were forfeited", 409, "PAYOUT_FORFEITED");
  const p = await prisma.leaguePayout.update({ where: { id: payoutId }, data: { paidAt: paid ? new Date() : null } });
  void audit({ actorId, action: "league.payout-paid", entityType: "LeaguePayout", entityId: payoutId, metadata: { paid } });
  return p;
}

export const DEFAULT_FORFEIT_REASON = "Mulligan on a shot that was not a misread";

export type ForfeitResult = {
  ok: true;
  name: string;
  /** Winnings that had not been paid out yet: cancelled. */
  cancelledCents: number;
  /** Winnings already paid out that were charged back to the card. */
  chargedCents: number;
  /** Winnings already paid out that could NOT be charged back; they are left as they were so this can be run again. */
  notChargedCents: number;
  charge: { status: "NONE" } | { status: "CHARGED"; last4: string | null; invoiceId: string } | { status: "FAILED"; reason: string };
  /** Added to the championship pot by this run. */
  toChampionshipCents: number;
  championshipPotCents: number;
};

/**
 * Admin: take back all of a player's winnings (league rule: a mulligan on a
 * shot that was not a misread).
 *
 *  - Winnings not yet paid out are cancelled.
 *  - Winnings already marked paid are charged to the member's card on file.
 *    If that charge fails (no card, declined) those winnings are left exactly
 *    as they were and nothing is owed on the member's account; fix the card
 *    and run this again.
 *  - Everything forfeited is added to the championship pot.
 *
 * Future weeks are not affected: use the player's "winnings eligible" flag for that.
 */
export async function forfeitWinnings(playerId: string, input: { reason?: string | null; actorId: string }): Promise<ForfeitResult> {
  const prisma = getPrisma();
  const player = await prisma.leaguePlayer.findUnique({ where: { id: playerId }, include: { member: { select: { firstName: true, lastName: true } } } });
  if (!player) throw new LeagueError("Player not found", 404, "PLAYER_NOT_FOUND");
  const league = await loadLeague(player.leagueId);
  const name = playerName(player);
  const reason = input.reason?.trim().slice(0, 300) || DEFAULT_FORFEIT_REASON;
  const rows = await prisma.leaguePayout.findMany({ where: { playerId, forfeitedAt: null, amountCents: { gt: 0 }, kind: { not: "ADJUSTMENT" } } });
  if (rows.length === 0) throw new LeagueError(`${name} has no winnings to forfeit`, 409, "NO_WINNINGS");
  const unpaid = rows.filter((r) => !r.paidAt);
  const paid = rows.filter((r) => !!r.paidAt);
  const total = (list: typeof rows) => list.reduce((a, r) => a + r.amountCents, 0);
  const at = new Date();

  /** Mark rows forfeited, take them off the weekly results and move the money to the championship pot. */
  const forfeit = (list: typeof rows) =>
    prisma.$transaction(async (tx) => {
      const claimed = await tx.leaguePayout.updateMany({ where: { id: { in: list.map((r) => r.id) }, forfeitedAt: null }, data: { forfeitedAt: at, forfeitReason: reason } });
      if (claimed.count !== list.length) throw new LeagueError("These winnings were just changed by someone else. Reload and try again.", 409, "CONFLICT");
      for (const r of list) if (r.weekId) await tx.leagueWeekResult.updateMany({ where: { weekId: r.weekId, playerId }, data: { payoutCents: { decrement: r.amountCents } } });
      await tx.league.update({ where: { id: league.id }, data: { championshipPotCents: { increment: total(list) } } });
    });
  const restore = (list: typeof rows) =>
    prisma.$transaction(async (tx) => {
      await tx.leaguePayout.updateMany({ where: { id: { in: list.map((r) => r.id) } }, data: { forfeitedAt: null, forfeitReason: null, clawbackInvoiceId: null } });
      for (const r of list) if (r.weekId) await tx.leagueWeekResult.updateMany({ where: { weekId: r.weekId, playerId }, data: { payoutCents: { increment: r.amountCents } } });
      await tx.league.update({ where: { id: league.id }, data: { championshipPotCents: { decrement: total(list) } } });
    });

  if (unpaid.length) await forfeit(unpaid);

  let charge: ForfeitResult["charge"] = { status: "NONE" };
  let chargedCents = 0;
  if (paid.length) {
    const cents = total(paid);
    const card = await defaultCard(player.memberId);
    if (!card) {
      charge = { status: "FAILED", reason: "No card on file" };
    } else {
      // Claim the rows first so a second click can never charge the same winnings twice;
      // put them back if the card is declined.
      await forfeit(paid);
      let invoiceId: string | null = null;
      try {
        const inv = await createInvoice(
          {
            organizationId: league.organizationId,
            locationId: league.locationId,
            memberId: player.memberId,
            description: `${league.name} — winnings forfeited`,
            dueDate: new Date(),
            lines: [{ description: `League winnings returned · ${reason}`, unitCents: cents }],
            adminNotes: "League winnings forfeited (paid out earlier, charged back)",
          },
          input.actorId,
        );
        invoiceId = inv.id;
        await chargeInvoiceWithDefaultCard(inv.id, input.actorId);
        charge = { status: "CHARGED", last4: card.last4, invoiceId: inv.id };
        chargedCents = cents;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        // Don't leave an open invoice on the member's account for a charge that didn't go through.
        if (invoiceId) await writeOffInvoice(invoiceId, { reason: "League winnings charge-back declined", actorId: input.actorId }).catch(() => {});
        await restore(paid);
        charge = { status: "FAILED", reason: why.slice(0, 300) };
      }
      // The card was charged: from here nothing may undo the forfeit. Linking the invoice is bookkeeping only.
      if (charge.status === "CHARGED" && invoiceId) {
        await prisma.leaguePayout.updateMany({ where: { id: { in: paid.map((r) => r.id) } }, data: { clawbackInvoiceId: invoiceId } }).catch((e) => console.error("[league] forfeit: could not link invoice", invoiceId, e));
      }
    }
  }

  const cancelledCents = total(unpaid);
  const after = await prisma.league.findUnique({ where: { id: league.id }, select: { championshipPotCents: true } });
  void audit({
    organizationId: league.organizationId,
    actorId: input.actorId,
    action: "league.winnings-forfeit",
    entityType: "LeaguePlayer",
    entityId: playerId,
    metadata: { reason, cancelledCents, chargedCents, charge: charge.status, payoutIds: [...unpaid, ...(chargedCents ? paid : [])].map((r) => r.id) },
  });
  return {
    ok: true,
    name,
    cancelledCents,
    chargedCents,
    notChargedCents: charge.status === "FAILED" ? total(paid) : 0,
    charge,
    toChampionshipCents: cancelledCents + chargedCents,
    championshipPotCents: after?.championshipPotCents ?? league.championshipPotCents,
  };
}

/* ───────────────────────────── read models ───────────────────────────── */

export type StandingRow = {
  playerId: string; name: string; memberId: string; points: number; grossPoints: number; netPoints: number; teamPoints: number; rounds: number; earningsCents: number; isMinor: boolean; winningsEligible: boolean; handicap: number | null; rank: number; championshipQualified: boolean;
  /** Weeks (closed ones only) this player bought in: entry PAID or WAIVED. */
  buyIns: number;
  /** Closed weeks played for free. */
  freeRounds: number;
  /** Can be paid from the championship pot: eligible for winnings and bought in at least once. Free-only players qualify on points but are not paid. */
  championshipPotEligible: boolean;
};

export async function leagueStandings(leagueId: string): Promise<StandingRow[]> {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const [players, results, payouts, latestHc, entries] = await Promise.all([
    prisma.leaguePlayer.findMany({ where: { leagueId, active: true }, include: { member: { select: { firstName: true, lastName: true } }, _count: { select: { scores: { where: { status: "ACCEPTED", week: { finalizedAt: { not: null } } } } } } } }),
    prisma.leagueWeekResult.findMany({ where: { week: { leagueId, finalizedAt: { not: null } } } }),
    // Forfeited winnings are no longer winnings.
    prisma.leaguePayout.findMany({ where: { leagueId, forfeitedAt: null } }),
    prisma.leagueHandicap.findMany({ where: { week: { leagueId }, player: { active: true } }, include: { week: { select: { weekNumber: true } } }, orderBy: { week: { weekNumber: "desc" } } }),
    // Closed weeks only: how someone entered a week that is still open stays private until it closes.
    prisma.leagueEntry.findMany({ where: { leagueId, week: { finalizedAt: { not: null } } }, select: { playerId: true, status: true } }),
  ]);
  const hcByPlayer = new Map<string, number>();
  for (const h of latestHc) if (h.roundsUsed > 0 && !hcByPlayer.has(h.playerId)) hcByPlayer.set(h.playerId, h.handicap);
  const rows: StandingRow[] = players.map((p) => {
    const mine = results.filter((r) => r.playerId === p.id);
    const earnings = payouts.filter((x) => x.playerId === p.id).reduce((s, x) => s + x.amountCents, 0);
    const myEntries = entries.filter((e) => e.playerId === p.id);
    const { buyIns, freeRounds } = entryCounts(myEntries, p.isMinor);
    return {
      playerId: p.id,
      memberId: p.memberId,
      name: playerName(p),
      points: mine.reduce((s, r) => s + r.totalPoints, 0),
      grossPoints: mine.reduce((s, r) => s + r.grossPoints, 0),
      netPoints: mine.reduce((s, r) => s + r.netPoints, 0),
      teamPoints: mine.reduce((s, r) => s + r.teamPoints, 0),
      rounds: p._count.scores,
      earningsCents: earnings,
      isMinor: p.isMinor,
      winningsEligible: p.winningsEligible,
      handicap: hcByPlayer.get(p.id) ?? null,
      rank: 0,
      championshipQualified: false,
      buyIns,
      freeRounds,
      championshipPotEligible: championshipPotEligible({ winningsEligible: p.winningsEligible, buyIns }),
    };
  });
  rows.sort((a, b) => b.points - a.points || b.grossPoints - a.grossPoints || b.rounds - a.rounds || a.name.localeCompare(b.name));
  let rank = 0;
  let prev: number | null = null;
  rows.forEach((r, i) => {
    if (prev === null || r.points !== prev) rank = i + 1;
    prev = r.points;
    r.rank = rank;
  });
  const cutoff = Math.max(1, Math.ceil((rows.filter((r) => r.rounds > 0).length * league.championshipTopPct) / 100));
  for (const r of rows) r.championshipQualified = r.rounds > 0 && r.rank <= cutoff;
  return rows;
}

export type WeekView = {
  id: string;
  weekNumber: number;
  courseName: string | null;
  /** Who built the GSPro course. */
  courseDesigner: string | null;
  /** The regular tee that week (everybody's, unless a senior / women's tee is set); null = not announced. */
  teeName: string | null;
  teeYards: number | null;
  /** Men of the league's senior age and over; null = the regular tee. */
  seniorTeeName: string | null;
  seniorTeeYards: number | null;
  /** All women; null = the regular tee. */
  womenTeeName: string | null;
  womenTeeYards: number | null;
  /** "Yellow tees · 5,753 yds", or "Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds" */
  teeLabel: string | null;
  /** Every tee of the week, regular first. */
  tees: ReturnType<typeof weekTees>;
  opensAt: string;
  deadlineAt: string;
  deadlineLabel: string;
  isChampionship: boolean;
  status: "UPCOMING" | "OPEN" | "CLOSED" | "FINAL";
  potCents: number;
  submittedCount: number;
  revealed: boolean;
  teams: { teamNumber: number; players: { playerId: string; name: string }[]; opponentTeamNumber: number | null; holesFor: number; holesAgainst: number; outcome: string; won: boolean | null }[];
  results: { playerId: string; name: string; gross: number | null; handicap: number | null; net: number | null; grossRank: number | null; netRank: number | null; points: number; payoutCents: number; }[] | null;
  payouts: { playerId: string; name: string; kind: string; amountCents: number }[];
  toChampionshipCents: number;
};

export async function leagueWeeks(leagueId: string, now = new Date()): Promise<WeekView[]> {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const weeks = await prisma.leagueWeek.findMany({
    where: { leagueId },
    orderBy: { weekNumber: "asc" },
    include: {
      _count: { select: { scores: { where: { status: { not: "REJECTED" } } } } },
      teams: { include: { player1: { include: { member: { select: { firstName: true, lastName: true } } } }, player2: { include: { member: { select: { firstName: true, lastName: true } } } }, homeMatches: true, awayMatches: true }, orderBy: { teamNumber: "asc" } },
      scores: { where: { status: "ACCEPTED" }, include: { player: { include: { member: { select: { firstName: true, lastName: true } } } } } },
      results: true,
      payouts: { where: { forfeitedAt: null }, include: { player: { include: { member: { select: { firstName: true, lastName: true } } } } } },
    },
  });
  return weeks.map((w) => {
    const revealed = !!w.revealedAt;
    const teamNumById = new Map(w.teams.map((t) => [t.id, t.teamNumber]));
    return {
      id: w.id,
      weekNumber: w.weekNumber,
      courseName: w.courseName,
      courseDesigner: w.courseDesigner,
      teeName: w.teeName,
      teeYards: w.teeYards,
      seniorTeeName: w.seniorTeeName,
      seniorTeeYards: w.seniorTeeYards,
      womenTeeName: w.womenTeeName,
      womenTeeYards: w.womenTeeYards,
      teeLabel: teeLabel(w),
      tees: weekTees(w),
      opensAt: w.opensAt.toISOString(),
      deadlineAt: w.deadlineAt.toISOString(),
      deadlineLabel: fmtDeadline(w.deadlineAt, league.location.timezone),
      isChampionship: w.isChampionship,
      status: w.finalizedAt ? "FINAL" : now < w.opensAt ? "UPCOMING" : now <= w.deadlineAt ? "OPEN" : "CLOSED",
      potCents: w.potCents,
      submittedCount: w._count.scores,
      revealed,
      teams: w.teams.map((t) => {
        const m = t.homeMatches[0] ?? t.awayMatches[0] ?? null;
        const isHome = !!t.homeMatches[0];
        const opp = m ? (isHome ? m.team2Id : m.team1Id) : null;
        const holesFor = m ? (isHome ? m.team1Holes : m.team2Holes) : 0;
        const holesAgainst = m ? (isHome ? m.team2Holes : m.team1Holes) : 0;
        return {
          teamNumber: t.teamNumber,
          players: [t.player1, t.player2].filter(Boolean).map((p) => ({ playerId: p!.id, name: playerName(p!) })),
          opponentTeamNumber: opp ? teamNumById.get(opp) ?? null : null,
          holesFor,
          holesAgainst,
          outcome: m?.outcome ?? "NOT_PLAYED",
          won: m?.computedAt ? (m.winnerTeamId ? m.winnerTeamId === t.id : null) : null,
        };
      }),
      results: revealed
        ? w.scores
            .map((s) => {
              const r = w.results.find((x) => x.playerId === s.playerId);
              return { playerId: s.playerId, name: playerName(s.player), gross: s.gross, handicap: s.handicap, net: s.net, grossRank: r?.grossRank ?? null, netRank: r?.netRank ?? null, points: r?.totalPoints ?? 0, payoutCents: r?.payoutCents ?? 0 };
            })
            .sort((a, b) => (a.grossRank ?? 999) - (b.grossRank ?? 999))
        : null,
      payouts: w.payouts.map((p) => ({ playerId: p.playerId, name: playerName(p.player), kind: p.kind, amountCents: p.amountCents })),
      toChampionshipCents: w.toChampionshipCents,
    };
  });
}

export async function playerProfile(leagueId: string, playerId: string, viewerMemberId?: string | null) {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const p = await prisma.leaguePlayer.findFirst({
    where: { id: playerId, leagueId },
    include: {
      member: { select: { id: true, firstName: true, lastName: true } },
      scores: { where: { status: { not: "REJECTED" } }, include: { week: true }, orderBy: { week: { weekNumber: "asc" } } },
      results: { include: { week: { select: { weekNumber: true } } } },
      payouts: { where: { forfeitedAt: null }, include: { week: { select: { weekNumber: true } } }, orderBy: { createdAt: "asc" } },
      handicaps: { include: { week: { select: { weekNumber: true } } }, orderBy: { week: { weekNumber: "asc" } } },
      teamsAs1: { include: { week: { select: { weekNumber: true } }, player2: { include: { member: { select: { firstName: true, lastName: true } } } }, homeMatches: true, awayMatches: true } },
      teamsAs2: { include: { week: { select: { weekNumber: true } }, player1: { include: { member: { select: { firstName: true, lastName: true } } } }, homeMatches: true, awayMatches: true } },
    },
  });
  if (!p) throw new LeagueError("Player not found", 404, "PLAYER_NOT_FOUND");
  const standings = await leagueStandings(leagueId);
  const me = standings.find((s) => s.playerId === playerId) ?? null;
  const isSelf = !!viewerMemberId && viewerMemberId === p.memberId;
  const revealedScores = p.scores.filter((s) => s.week.revealedAt);
  const grossList = revealedScores.map((s) => s.gross);
  const holesAll = revealedScores.flatMap((s) => (Array.isArray(s.holes) ? (s.holes as number[]) : []));
  const netList = revealedScores.filter((s) => s.net != null).map((s) => s.net as number);
  const sbList = p.handicaps.filter((h) => h.strokesBack != null).map((h) => h.strokesBack as number);
  // Hole results vs par, only for rounds where the card showed a par row.
  let birdiesOrBetter = 0;
  let pars = 0;
  let bogeys = 0;
  let doublePlus = 0;
  let holesWithPar = 0;
  for (const s of revealedScores) {
    const par = Array.isArray(s.par) ? (s.par as number[]) : null;
    const holes = Array.isArray(s.holes) ? (s.holes as number[]) : null;
    if (!par || !holes || par.length !== 18 || holes.length !== 18) continue;
    for (let i = 0; i < 18; i++) {
      const d = holes[i]! - par[i]!;
      holesWithPar++;
      if (d <= -1) birdiesOrBetter++;
      else if (d === 0) pars++;
      else if (d === 1) bogeys++;
      else doublePlus++;
    }
  }
  const stats = {
    rounds: revealedScores.length,
    avgGross: grossList.length ? Math.round((sum(grossList) / grossList.length) * 10) / 10 : null,
    bestGross: grossList.length ? Math.min(...grossList) : null,
    worstGross: grossList.length ? Math.max(...grossList) : null,
    avgNet: netList.length ? Math.round((sum(netList) / netList.length) * 10) / 10 : null,
    bestNet: netList.length ? Math.min(...netList) : null,
    avgStrokesBack: sbList.length ? Math.round((sum(sbList) / sbList.length) * 10) / 10 : null,
    avgFront9: revealedScores.length ? Math.round((sum(revealedScores.map((s) => s.front9)) / revealedScores.length) * 10) / 10 : null,
    avgBack9: revealedScores.length ? Math.round((sum(revealedScores.map((s) => s.back9)) / revealedScores.length) * 10) / 10 : null,
    holesWithPar,
    birdiesOrBetter,
    pars,
    bogeys,
    doublePlus,
    avgPerHole: holesAll.length ? Math.round((sum(holesAll) / holesAll.length) * 100) / 100 : null,
    teamWins: 0,
    teamLosses: 0,
    teamTies: 0,
  };
  const teams = [
    // The team plays as "home" or "away" in its match whichever slot this player has on the team.
    ...p.teamsAs1.map((t) => ({ weekNumber: t.week.weekNumber, partner: t.player2 ? playerName(t.player2) : null, match: t.homeMatches[0] ?? t.awayMatches[0] ?? null, mine: t.id })),
    ...p.teamsAs2.map((t) => ({ weekNumber: t.week.weekNumber, partner: playerName(t.player1), match: t.homeMatches[0] ?? t.awayMatches[0] ?? null, mine: t.id })),
  ].sort((a, b) => a.weekNumber - b.weekNumber);
  for (const t of teams) {
    if (!t.match?.computedAt) continue;
    if (t.match.outcome === "TIE") stats.teamTies++;
    else if (t.match.winnerTeamId === t.mine) stats.teamWins++;
    else if (t.match.winnerTeamId) stats.teamLosses++;
  }
  return {
    league: { id: league.id, name: league.name, timezone: league.location.timezone },
    player: { id: p.id, memberId: p.memberId, name: playerName(p), isMinor: p.isMinor, winningsEligible: p.winningsEligible, joinedAt: p.joinedAt.toISOString(), isSelf },
    standing: me,
    stats,
    earningsCents: p.payouts.reduce((s, x) => s + x.amountCents, 0),
    payouts: p.payouts.map((x) => ({ id: x.id, weekNumber: x.week?.weekNumber ?? null, kind: x.kind, amountCents: x.amountCents, note: x.note, paidAt: x.paidAt?.toISOString() ?? null })),
    // handicap is null for straight weeks (opening period / no prior rounds); strokesBack is still recorded.
    handicaps: p.handicaps.map((h) => ({ weekNumber: h.week.weekNumber, handicap: h.roundsUsed > 0 ? h.handicap : null, strokesBack: h.strokesBack, roundsUsed: h.roundsUsed })),
    rounds: p.scores.map((s) => {
      const r = p.results.find((x) => x.weekId === s.weekId);
      const hidden = !s.week.revealedAt;
      return {
        id: s.id,
        weekId: s.weekId,
        weekNumber: s.week.weekNumber,
        courseName: s.week.courseName,
        teeLabel: teeLabel(s.week),
        hidden,
        status: s.status,
        submittedAt: s.submittedAt.toISOString(),
        holes: hidden ? null : (s.holes as number[]),
        par: hidden || !Array.isArray(s.par) ? null : (s.par as number[]),
        front9: hidden ? null : s.front9,
        back9: hidden ? null : s.back9,
        gross: hidden ? null : s.gross,
        handicap: hidden ? null : s.handicap,
        net: hidden ? null : s.net,
        grossRank: r?.grossRank ?? null,
        netRank: r?.netRank ?? null,
        points: r?.totalPoints ?? 0,
        payoutCents: r?.payoutCents ?? 0,
        imageId: s.imageId,
        source: s.source,
      };
    }),
    teams: teams.map((t) => ({ weekNumber: t.weekNumber, partner: t.partner, outcome: t.match?.outcome ?? "NOT_PLAYED", won: t.match?.computedAt ? (t.match.winnerTeamId ? t.match.winnerTeamId === t.mine : null) : null })),
  };
}

/** Everything a member needs for the league hub in the app. */
export async function memberLeagueOverview(memberId: string, now = new Date()) {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, firstName: true, lastName: true, dob: true, locationId: true, homeLocationId: true, organizationId: true, paymentMethods: { where: { status: { not: "EXPIRED" }, squareCardId: { not: null } }, select: { last4: true, brand: true }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], take: 1 } } });
  if (!member) throw new LeagueError("Member not found", 404, "MEMBER_NOT_FOUND");
  const leagues = await prisma.league.findMany({
    where: { status: { in: ["OPEN", "ACTIVE", "COMPLETE"] }, ...(member.organizationId ? { OR: [{ organizationId: member.organizationId }, { locationId: member.locationId }] } : {}) },
    include: { location: { select: { id: true, name: true, slug: true, timezone: true } }, weeks: { orderBy: { weekNumber: "asc" }, include: { _count: { select: { scores: { where: { status: { not: "REJECTED" } } } } } } }, players: { where: { memberId }, include: { scores: { select: { weekId: true, status: true } }, entries: { select: { weekId: true, status: true } } } }, _count: { select: { players: { where: { active: true } } } } },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  const homeId = member.homeLocationId ?? member.locationId;
  const bayNote = leagues.length ? await freePlayBayNote(now) : null;
  const out = [];
  for (const l of leagues) {
    const me = l.players[0] ?? null;
    const standings = await leagueStandings(l.id);
    const myRow = me ? standings.find((s) => s.playerId === me.id) ?? null : null;
    const cur = currentWeekOf(l.weeks, now);
    const myHc = me ? await prisma.leagueHandicap.findFirst({ where: { playerId: me.id, roundsUsed: { gt: 0 } }, orderBy: { week: { weekNumber: "desc" } } }) : null;
    out.push({
      id: l.id,
      name: l.name,
      status: l.status,
      location: l.location,
      isHome: l.locationId === homeId,
      playerCount: l._count.players,
      weeklyFeeCents: l.weeklyFeeCents,
      championshipAt: l.championshipAt?.toISOString() ?? null,
      championshipNote: l.championshipNote,
      championshipPotCents: l.championshipPotCents,
      championshipTopPct: l.championshipTopPct,
      settings: { gimmeDistanceFt: l.gimmeDistanceFt, mulligans: l.mulligans, greenSpeed: l.greenSpeed, teeRules: shownTeeRules(l, l.weeks), seniorAge: l.seniorAge, openingWeeks: l.openingWeeks, handicapCap: l.handicapCap, throwOutEvery: l.throwOutEvery, pointsTop5: l.pointsTop5, pointsTop10: l.pointsTop10, pointsTop15: l.pointsTop15, pointsTeamWin: l.pointsTeamWin, pointsTeamTie: l.pointsTeamTie, firstPlacePct: l.firstPlacePct, firstPlaceCapCents: l.firstPlaceCapCents, secondPlacePct: l.secondPlacePct, secondPlaceCapCents: l.secondPlaceCapCents, minorAge: l.minorAge, weeklyFeeCents: l.weeklyFeeCents, championshipTopPct: l.championshipTopPct },
      rulesUrl: leagueRulesUrl(l),
      tutorialSteps: kioskTutorialSteps(l, { bayNote, groupTees: l.weeks.some(hasGroupTees) }),
      payoutBreakdown: payoutBreakdown(l),
      mulliganRule: mulliganRule(l),
      freePlayNote: bayNote,
      me: me && me.active ? { playerId: me.id, name: me.displayName || `${member.firstName} ${member.lastName}`, isMinor: me.isMinor, winningsEligible: me.winningsEligible, handicap: myHc?.handicap ?? null, standing: myRow } : null,
      wouldBeMinor: isMinorFor(member.dob, l.minorAge),
      hasCard: member.paymentMethods.length > 0,
      card: member.paymentMethods[0] ?? null,
      currentWeek: cur ? { id: cur.id, weekNumber: cur.weekNumber, courseName: cur.courseName, courseDesigner: cur.courseDesigner, teeName: cur.teeName, teeYards: cur.teeYards, teeLabel: teeLabel(cur), tees: weekTees(cur), deadlineAt: cur.deadlineAt.toISOString(), deadlineLabel: fmtDeadline(cur.deadlineAt, l.location.timezone), isOpen: cur.opensAt <= now && cur.deadlineAt >= now, potCents: cur.potCents, submittedCount: cur._count.scores, mySubmitted: !!me?.scores.find((s) => s.weekId === cur.id && s.status !== "REJECTED") } : null,
      leaders: standings.slice(0, 5),
      weeks: l.weeks.map((w) => ({ id: w.id, weekNumber: w.weekNumber, courseName: w.courseName, courseDesigner: w.courseDesigner, teeName: w.teeName, teeYards: w.teeYards, teeLabel: teeLabel(w), tees: weekTees(w), deadlineAt: w.deadlineAt.toISOString(), opensAt: w.opensAt.toISOString(), isChampionship: w.isChampionship, revealed: !!w.revealedAt, final: !!w.finalizedAt, potCents: w.potCents, submittedCount: w._count.scores, mySubmitted: !!me?.scores.find((s) => s.weekId === w.id && s.status !== "REJECTED"), myEntry: me?.entries.find((e) => e.weekId === w.id)?.status ?? null })),
    });
  }
  return { member: { id: member.id, firstName: member.firstName, lastName: member.lastName }, leagues: out };
}

/** Public hub for one league (web + app): standings, weeks with teams, settings. */
export async function leagueHub(leagueId: string, viewerMemberId?: string | null) {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const [standings, weeks] = await Promise.all([leagueStandings(leagueId), leagueWeeks(leagueId)]);
  const me = viewerMemberId ? await prisma.leaguePlayer.findUnique({ where: { leagueId_memberId: { leagueId, memberId: viewerMemberId } } }) : null;
  const bayNote = await freePlayBayNote();
  return {
    league: {
      id: league.id,
      name: league.name,
      status: league.status,
      description: league.description,
      location: league.location,
      weeklyFeeCents: league.weeklyFeeCents,
      championshipAt: league.championshipAt?.toISOString() ?? null,
      championshipNote: league.championshipNote,
      championshipPotCents: league.championshipPotCents,
      championshipTopPct: league.championshipTopPct,
      settings: { gimmeDistanceFt: league.gimmeDistanceFt, mulligans: league.mulligans, greenSpeed: league.greenSpeed, teeRules: shownTeeRules(league, weeks), seniorAge: league.seniorAge, openingWeeks: league.openingWeeks, handicapCap: league.handicapCap, throwOutEvery: league.throwOutEvery, pointsTop5: league.pointsTop5, pointsTop10: league.pointsTop10, pointsTop15: league.pointsTop15, pointsTeamWin: league.pointsTeamWin, pointsTeamTie: league.pointsTeamTie, firstPlacePct: league.firstPlacePct, firstPlaceCapCents: league.firstPlaceCapCents, secondPlacePct: league.secondPlacePct, secondPlaceCapCents: league.secondPlaceCapCents, minorAge: league.minorAge, weeklyFeeCents: league.weeklyFeeCents, championshipTopPct: league.championshipTopPct },
      rulesUrl: leagueRulesUrl(league),
      tutorialSteps: kioskTutorialSteps(league, { bayNote, groupTees: weeks.some(hasGroupTees) }),
      payoutBreakdown: payoutBreakdown(league),
      mulliganRule: mulliganRule(league),
      /** Shown while some bays are on a kiosk with no "Play for free" button; null once all are updated. */
      freePlayNote: bayNote,
    },
    myPlayerId: me?.active ? me.id : null,
    standings,
    weeks,
    currentWeek: currentWeekOf(weeks.map((w) => ({ ...w, opensAt: new Date(w.opensAt), deadlineAt: new Date(w.deadlineAt) })))?.id ?? null,
  };
}

/** Admin detail: everything plus unrevealed scores, entries and OCR diagnostics. */
export async function adminLeagueDetail(leagueId: string) {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const [hub, players, weeks, payouts, pendingCards] = await Promise.all([
    leagueHub(leagueId),
    prisma.leaguePlayer.findMany({ where: { leagueId }, include: { member: { select: { id: true, firstName: true, lastName: true, phone: true, email: true, dob: true } }, _count: { select: { scores: true } } }, orderBy: { joinedAt: "asc" } }),
    prisma.leagueWeek.findMany({
      where: { leagueId },
      orderBy: { weekNumber: "asc" },
      include: {
        scores: { include: { player: { include: { member: { select: { firstName: true, lastName: true } } } } }, orderBy: { submittedAt: "asc" } },
        entries: { include: { player: { include: { member: { select: { firstName: true, lastName: true } } } } } },
        handicaps: true,
        results: true,
      },
    }),
    prisma.leaguePayout.findMany({ where: { leagueId }, include: { week: { select: { weekNumber: true } }, player: { include: { member: { select: { firstName: true, lastName: true } } } } }, orderBy: [{ createdAt: "asc" }] }),
    prisma.leaguePendingCard.findMany({ where: { leagueId, status: "OPEN" }, include: { week: { select: { weekNumber: true, courseName: true, finalizedAt: true } }, player: { include: { member: { select: { firstName: true, lastName: true } } } } }, orderBy: { createdAt: "asc" } }),
  ]);
  // Season numbers per player. Staff see every round, including this week's hidden ones.
  const statsFor = (playerId: string, isMinor: boolean) => {
    const rounds = weeks.flatMap((w) => w.scores.filter((x) => x.playerId === playerId && x.status !== "REJECTED").map((x) => ({ weekNumber: w.weekNumber, gross: x.gross, front9: x.front9, back9: x.back9, net: x.net, holes: Array.isArray(x.holes) ? (x.holes as number[]) : null, par: Array.isArray(x.par) ? (x.par as number[]) : null })));
    const entries = weeks.flatMap((w) => w.entries.filter((e) => e.playerId === playerId));
    const mine = payouts.filter((x) => x.playerId === playerId && x.kind !== "ADJUSTMENT");
    const live = mine.filter((x) => !x.forfeitedAt);
    const st = roundStats(rounds);
    const standing = hub.standings.find((r) => r.playerId === playerId) ?? null;
    const { buyIns, freeRounds } = entryCounts(entries, isMinor);
    return {
      rank: standing?.rank ?? null,
      points: standing?.points ?? 0,
      grossPoints: standing?.grossPoints ?? 0,
      netPoints: standing?.netPoints ?? 0,
      teamPoints: standing?.teamPoints ?? 0,
      handicap: standing?.handicap ?? null,
      championshipQualified: standing?.championshipQualified ?? false,
      rounds: st.rounds,
      avgGross: st.avgGross,
      bestGross: st.bestGross,
      lastWeekPlayed: rounds.length ? Math.max(...rounds.map((r) => r.weekNumber)) : null,
      /** Every week so far, including the one still open (the public standings count closed weeks only). */
      buyIns,
      freeRounds,
      buyInCents: entries.filter((e) => e.status === "PAID").reduce((a, e) => a + e.feeCents, 0),
      wonCents: live.reduce((a, x) => a + x.amountCents, 0),
      paidOutCents: live.filter((x) => x.paidAt).reduce((a, x) => a + x.amountCents, 0),
      forfeitedCents: mine.filter((x) => x.forfeitedAt).reduce((a, x) => a + x.amountCents, 0),
    };
  };
  return {
    ...hub,
    league: { ...hub.league, ...pickLeagueSettings(league) },
    /** Kiosk scorecards the bay could not read: the screenshot is waiting for staff to enter the score from it. */
    pendingCards: pendingCards.map((c) => ({
      id: c.id, weekId: c.weekId, weekNumber: c.week.weekNumber, courseName: c.week.courseName, weekFinal: !!c.week.finalizedAt,
      playerId: c.playerId, name: playerName(c.player), cardName: c.name, isMinor: c.player.isMinor,
      play: c.play === "FREE" ? ("FREE" as const) : ("MONEY" as const), imageId: c.imageId, reason: c.reason, submittedAt: c.updatedAt.toISOString(),
    })),
    /** Every payout, including forfeited ones (which the public pages leave out). */
    payouts: payouts.map((p) => ({ id: p.id, playerId: p.playerId, name: playerName(p.player), weekNumber: p.week?.weekNumber ?? null, kind: p.kind, amountCents: p.amountCents, note: p.note, paidAt: p.paidAt?.toISOString() ?? null, forfeitedAt: p.forfeitedAt?.toISOString() ?? null, forfeitReason: p.forfeitReason, clawbackInvoiceId: p.clawbackInvoiceId })),
    players: players.map((p) => {
      const stats = statsFor(p.id, p.isMinor);
      return { id: p.id, memberId: p.memberId, name: playerName(p), displayName: p.displayName, aliases: p.aliases, member: p.member, isMinor: p.isMinor, winningsEligible: p.winningsEligible, active: p.active, joinedVia: p.joinedVia, joinedAt: p.joinedAt.toISOString(), notes: p.notes, scoreCount: p._count.scores, stats, championshipPotEligible: championshipPotEligible({ winningsEligible: p.winningsEligible, buyIns: stats.buyIns }) };
    }),
    adminWeeks: weeks.map((w) => ({
      id: w.id,
      weekNumber: w.weekNumber,
      scores: w.scores.map((s) => {
        const r = w.results.find((x) => x.playerId === s.playerId) ?? null;
        const e = w.entries.find((x) => x.playerId === s.playerId) ?? null;
        return {
          id: s.id, playerId: s.playerId, name: playerName(s.player), holes: s.holes as number[], par: Array.isArray(s.par) && (s.par as number[]).length === 18 ? (s.par as number[]) : null, front9: s.front9, back9: s.back9, gross: s.gross, handicap: s.handicap, net: s.net, status: s.status, source: s.source, rejectReason: s.rejectReason, imageId: s.imageId, ocrSettings: s.ocrSettings, submittedAt: s.submittedAt.toISOString(),
          weekId: w.id, weekNumber: w.weekNumber, isMinor: s.player.isMinor,
          entryId: e?.id ?? null, entryStatus: e?.status ?? null,
          grossRank: r?.grossRank ?? null, netRank: r?.netRank ?? null, grossPoints: r?.grossPoints ?? 0, netPoints: r?.netPoints ?? 0, teamPoints: r?.teamPoints ?? 0, points: r?.totalPoints ?? 0, payoutCents: r?.payoutCents ?? 0,
        };
      }),
      /** Points for the week, including players who earned team points without a score of their own. */
      results: w.results.map((r) => ({ playerId: r.playerId, grossRank: r.grossRank, netRank: r.netRank, grossPoints: r.grossPoints, netPoints: r.netPoints, teamPoints: r.teamPoints, points: r.totalPoints, payoutCents: r.payoutCents })),
      entries: w.entries.map((e) => ({ id: e.id, playerId: e.playerId, name: playerName(e.player), isMinor: e.player.isMinor, feeCents: e.feeCents, status: e.status, source: e.source, failureReason: e.failureReason, invoiceId: e.invoiceId, paidAt: e.paidAt?.toISOString() ?? null })),
      handicaps: w.handicaps.map((h) => ({ playerId: h.playerId, handicap: h.handicap, strokesBack: h.strokesBack, roundsUsed: h.roundsUsed })),
    })),
  };
}

/** Admin: one player, everything. Unlike the public profile this includes hidden and rejected rounds, entries and forfeited winnings. */
export async function adminPlayerDetail(leagueId: string, playerId: string) {
  const prisma = getPrisma();
  const league = await loadLeague(leagueId);
  const names = { include: { member: { select: { firstName: true, lastName: true } } } } as const;
  const p = await prisma.leaguePlayer.findFirst({
    where: { id: playerId, leagueId },
    include: {
      member: { select: { id: true, firstName: true, lastName: true, phone: true, email: true, dob: true, status: true, location: { select: { slug: true, name: true } }, paymentMethods: { where: { status: { not: "EXPIRED" }, squareCardId: { not: null } }, select: { last4: true, brand: true }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], take: 1 } } },
      scores: true,
      entries: true,
      results: true,
      handicaps: true,
      payouts: { include: { week: { select: { weekNumber: true } } }, orderBy: { createdAt: "asc" } },
      teamsAs1: { include: { player2: names, homeMatches: { include: { team2: { include: { player1: names, player2: names } } } }, awayMatches: { include: { team1: { include: { player1: names, player2: names } } } } } },
      teamsAs2: { include: { player1: names, homeMatches: { include: { team2: { include: { player1: names, player2: names } } } }, awayMatches: { include: { team1: { include: { player1: names, player2: names } } } } } },
    },
  });
  if (!p) throw new LeagueError("Player not found", 404, "PLAYER_NOT_FOUND");
  const [weeks, standings] = await Promise.all([prisma.leagueWeek.findMany({ where: { leagueId }, orderBy: { weekNumber: "asc" } }), leagueStandings(leagueId)]);
  const now = new Date();
  const standing = standings.find((r) => r.playerId === playerId) ?? null;
  const counted = p.scores.filter((x) => x.status !== "REJECTED");
  const stats = roundStats(counted.map((x) => ({ gross: x.gross, front9: x.front9, back9: x.back9, net: x.net, holes: Array.isArray(x.holes) ? (x.holes as number[]) : null, par: Array.isArray(x.par) ? (x.par as number[]) : null })));
  const sb = p.handicaps.filter((h) => h.strokesBack != null).map((h) => h.strokesBack as number);

  const teamFor = (weekId: string) => {
    const t1 = p.teamsAs1.find((t) => t.weekId === weekId);
    const t2 = p.teamsAs2.find((t) => t.weekId === weekId);
    const t = t1 ?? t2;
    if (!t) return null;
    const partner = t1 ? t1.player2 : t2!.player1;
    const home = t.homeMatches[0] ?? null;
    const away = t.awayMatches[0] ?? null;
    const m = home ?? away;
    const opp = home ? home.team2 : away ? away.team1 : null;
    return {
      teamNumber: t.teamNumber,
      partner: partner ? { playerId: partner.id, name: playerName(partner) } : null,
      opponents: opp ? [opp.player1, opp.player2].filter((x): x is NonNullable<typeof x> => !!x).map((x) => ({ playerId: x.id, name: playerName(x) })) : [],
      holesFor: m ? (home ? m.team1Holes : m.team2Holes) : 0,
      holesAgainst: m ? (home ? m.team2Holes : m.team1Holes) : 0,
      outcome: m?.outcome ?? "NOT_PLAYED",
      won: m?.computedAt ? (m.winnerTeamId ? m.winnerTeamId === t.id : null) : null,
    };
  };

  let teamWins = 0;
  let teamLosses = 0;
  let teamTies = 0;
  const weekRows = weeks.map((w) => {
    const score = p.scores.find((x) => x.weekId === w.id) ?? null;
    const entry = p.entries.find((x) => x.weekId === w.id) ?? null;
    const result = p.results.find((x) => x.weekId === w.id) ?? null;
    const hc = p.handicaps.find((x) => x.weekId === w.id) ?? null;
    const team = teamFor(w.id);
    if (team?.outcome === "TIE") teamTies++;
    else if (team?.won === true) teamWins++;
    else if (team?.won === false) teamLosses++;
    const chk = (score?.ocrSettings as { check?: { soft?: string[] } } | null)?.check;
    return {
      weekId: w.id,
      weekNumber: w.weekNumber,
      courseName: w.courseName,
      teeLabel: teeLabel(w),
      deadlineLabel: fmtDeadline(w.deadlineAt, league.location.timezone),
      status: (w.finalizedAt ? "FINAL" : now < w.opensAt ? "UPCOMING" : now <= w.deadlineAt ? "OPEN" : "CLOSED") as "UPCOMING" | "OPEN" | "CLOSED" | "FINAL",
      revealed: !!w.revealedAt,
      score: score
        ? { id: score.id, holes: score.holes as number[], par: Array.isArray(score.par) && (score.par as number[]).length === 18 ? (score.par as number[]) : null, front9: score.front9, back9: score.back9, gross: score.gross, handicap: score.handicap, net: score.net, status: score.status, source: score.source, rejectReason: score.rejectReason, imageId: score.imageId, submittedAt: score.submittedAt.toISOString(), warnings: chk?.soft ?? [] }
        : null,
      entry: entry ? { id: entry.id, status: entry.status, feeCents: entry.feeCents, source: entry.source, invoiceId: entry.invoiceId, failureReason: entry.failureReason, paidAt: entry.paidAt?.toISOString() ?? null } : null,
      result: result ? { grossRank: result.grossRank, netRank: result.netRank, grossPoints: result.grossPoints, netPoints: result.netPoints, teamPoints: result.teamPoints, points: result.totalPoints, payoutCents: result.payoutCents } : null,
      handicap: hc ? { handicap: hc.roundsUsed > 0 ? hc.handicap : null, strokesBack: hc.strokesBack, roundsUsed: hc.roundsUsed } : null,
      team,
    };
  });

  const winnings = p.payouts.filter((x) => x.kind !== "ADJUSTMENT");
  const live = winnings.filter((x) => !x.forfeitedAt);
  const { buyIns, freeRounds, failed: failedEntries } = entryCounts(p.entries, p.isMinor);
  const wonCents = live.reduce((a, x) => a + x.amountCents, 0);
  const paidOutCents = live.filter((x) => x.paidAt).reduce((a, x) => a + x.amountCents, 0);
  const buyInCents = p.entries.filter((e) => e.status === "PAID").reduce((a, e) => a + e.feeCents, 0);
  return {
    league: { id: league.id, name: league.name, status: league.status, weeklyFeeCents: league.weeklyFeeCents, minorAge: league.minorAge, championshipTopPct: league.championshipTopPct, locationSlug: league.location.slug, timezone: league.location.timezone },
    player: {
      id: p.id, memberId: p.memberId, name: playerName(p), displayName: p.displayName, aliases: Array.isArray(p.aliases) ? (p.aliases as string[]) : [],
      isMinor: p.isMinor, winningsEligible: p.winningsEligible, active: p.active, joinedVia: p.joinedVia, joinedAt: p.joinedAt.toISOString(), notes: p.notes,
    },
    member: {
      id: p.member.id, firstName: p.member.firstName, lastName: p.member.lastName, phone: p.member.phone, email: p.member.email, status: p.member.status,
      age: p.member.dob ? ageAt(p.member.dob, now) : null,
      locationSlug: p.member.location?.slug ?? league.location.slug, locationName: p.member.location?.name ?? null,
      card: p.member.paymentMethods[0] ?? null,
    },
    standing: standing ? { rank: standing.rank, of: standings.length, points: standing.points, grossPoints: standing.grossPoints, netPoints: standing.netPoints, teamPoints: standing.teamPoints, handicap: standing.handicap, championshipQualified: standing.championshipQualified } : null,
    stats: { ...stats, avgStrokesBack: sb.length ? Math.round((sum(sb) / sb.length) * 10) / 10 : null, teamWins, teamLosses, teamTies, weeksInSeason: weeks.length, weeksClosed: weeks.filter((w) => w.finalizedAt).length },
    money: {
      buyIns, freeRounds, failedEntries,
      buyInCents, wonCents, paidOutCents, owedCents: wonCents - paidOutCents, forfeitedCents: winnings.filter((x) => x.forfeitedAt).reduce((a, x) => a + x.amountCents, 0), netCents: wonCents - buyInCents,
      championshipPotEligible: championshipPotEligible({ winningsEligible: p.winningsEligible, buyIns }),
    },
    weeks: weekRows,
    payouts: p.payouts.map((x) => ({ id: x.id, weekNumber: x.week?.weekNumber ?? null, kind: x.kind, amountCents: x.amountCents, note: x.note, paidAt: x.paidAt?.toISOString() ?? null, forfeitedAt: x.forfeitedAt?.toISOString() ?? null, forfeitReason: x.forfeitReason, clawbackInvoiceId: x.clawbackInvoiceId })),
  };
}

function pickLeagueSettings(l: LeagueRow) {
  return {
    status: l.status,
    minorAge: l.minorAge,
    seniorAge: l.seniorAge,
    weeklyFeeCents: l.weeklyFeeCents,
    firstPlacePct: l.firstPlacePct,
    firstPlaceCapCents: l.firstPlaceCapCents,
    secondPlacePct: l.secondPlacePct,
    secondPlaceCapCents: l.secondPlaceCapCents,
    openingWeeks: l.openingWeeks,
    handicapCap: l.handicapCap,
    throwOutEvery: l.throwOutEvery,
    pointsTop5: l.pointsTop5,
    pointsTop10: l.pointsTop10,
    pointsTop15: l.pointsTop15,
    pointsTeamWin: l.pointsTeamWin,
    pointsTeamTie: l.pointsTeamTie,
    championshipTopPct: l.championshipTopPct,
    gimmeDistanceFt: l.gimmeDistanceFt,
    mulligans: l.mulligans,
    greenSpeed: l.greenSpeed,
    teeRules: l.teeRules,
    rulesUrl: l.rulesUrl,
    championshipAt: l.championshipAt?.toISOString() ?? null,
    championshipNote: l.championshipNote,
    description: l.description,
  };
}
