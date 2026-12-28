import { app } from 'electron';
import os from 'os';
import { apiBaseUrl, getSettings } from './store';
import { blockedUpdateVersion } from './updater';

/**
 * Thin HTTP client for reservations.tee24.golf/api/bay-app/*.
 * All calls run in the main process so the renderer never holds tokens.
 */

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: unknown;
  constructor(status: number, message: string, code?: string, data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  token?: string | null,
  timeoutMs = 15000,
): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${apiBaseUrl()}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `Tee24BayKiosk/${app.getVersion()} (${os.hostname()})`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text };
    }
    if (!res.ok) {
      const d = (data ?? {}) as { error?: string; code?: string };
      throw new ApiError(res.status, d.error || `Request failed (${res.status})`, d.code, data);
    }
    return data as T;
  } finally {
    clearTimeout(t);
  }
}

// ---------- Types mirrored from the server ----------

export interface BookingPlayers {
  /** Member + guests allowed on this bay; null = not enforced (non-member booking) */
  allowedPlayers: number | null;
  includedGuests: number;
  bookedGuests: number;
  companions: { firstName: string; lastInitial: string; includedGuests: number }[];
  unauthorizedGuestFeeCents: number;
}

export interface Booking {
  id: string;
  firstName: string;
  lastInitial: string;
  start: string;
  end: string;
  checkedInAt?: string | null;
  players?: BookingPlayers | null;
}

export interface PlayerAllowance {
  bookingId: string;
  allowedPlayers: number | null;
  booker: { memberId: string | null; firstName: string; lastInitial: string; includedGuests: number; bookedGuests: number };
  companions: { memberId: string; firstName: string; lastInitial: string; includedGuests: number }[];
  unauthorizedGuestFeeCents: number;
  added?: { firstName: string; lastInitial: string; includedGuests: number };
}

// ---------- Sign-in at the bay (services/bay-session.service.ts on the server) ----------

/** MEMBER: an active member. PGA: a member on a plan with no guest limit. ADMIN: staff. GUEST: a reservation holder who is not a member. */
export type SessionKind = 'MEMBER' | 'PGA' | 'ADMIN' | 'GUEST';

/** Who is signed in on this kiosk. */
export interface SessionInfo {
  id: string;
  kind: SessionKind;
  firstName: string;
  lastInitial: string;
  /** Admins and PGA membership holders: the player count is never checked. */
  unlimitedGuests: boolean;
  /** The reservation they are playing on (null: an admin on a free bay). */
  bookingId: string | null;
  /**
   * What they are to that reservation (server of 27 Dec 2026 or later; absent before). Signing out
   * ends a running reservation for the person who made it at the kiosk (CREATED) or holds it (HOLDER),
   * never for staff or a member who was added to someone else's bay.
   */
  bookingRole?: 'CREATED' | 'HOLDER' | 'COMPANION' | 'STAFF' | null;
  startedAt: string;
  /** Sent by the status poll when that reservation is not the one running now (they played past its end). */
  players?: BookingPlayers | null;
  /** What adding a guest at the kiosk costs. */
  guestFeeCents?: number;
}

/** How many may play on the bay, as shown after sign-in and after adding a member or a guest. */
export interface SessionPlayers {
  /** null = no limit applies (admin, PGA, or a reservation with no member on it) */
  allowedPlayers: number | null;
  unlimited: boolean;
  includedGuests: number;
  bookedGuests: number;
  paidGuests: number;
  companions: { firstName: string; lastInitial: string; includedGuests: number }[];
  guestFeeCents: number;
  unauthorizedGuestFeeCents: number;
  /** The signed-in member can pay for another guest here */
  canAddGuest: boolean;
}

export type SessionEndReason = 'SIGN_OUT' | 'IDLE' | 'GSPRO_EXIT' | 'CANCELLED';

export interface SignInDuration {
  step: 'duration';
  member: { firstName: string; lastInitial: string };
  options: { minutes: number; end: string }[];
  next: Booking | null;
  serverNow: string;
  timezone: string;
}

export interface SignInReady {
  step: 'ready';
  session: SessionInfo;
  booking: Booking | null;
  players: SessionPlayers | null;
  /** The bay was reserved by this sign-in */
  created: boolean;
  /** Ask the three questions about the bay after "Start playing" (server on the Dec 2026 build or later; absent before) */
  bayCheck?: boolean;
  serverNow: string;
  timezone: string;
}

export type SignInResult = SignInDuration | SignInReady;

/**
 * More time on the reservation being played (lib/bay-extension.ts on the
 * server). Sent on the status poll from shortly before the question is due:
 * the kiosk asks at `promptAt`, five minutes before `end`.
 */
export interface ExtensionOffer {
  bookingId: string;
  end: string;
  promptAt: string;
  /** 15 minute steps: up to three hours more, or up to the next reservation */
  options: { minutes: number; end: string }[];
  /** The reservation that limits it, when one does */
  next: Booking | null;
}

/** The three questions asked after sign-in (lib/bay-check.ts on the server). */
export interface BayCheckAnswers {
  clean: boolean;
  /** TRASH | CANS | NICOTINE_POUCHES | BROKEN_TEES | DIRT | OTHER */
  dirtyItems: string[];
  leftBehind: boolean;
  /** CLUBS | CLOTHING | HEADPHONES | ELECTRONICS | OTHER */
  leftItems: string[];
  leftOther: string;
  workingOrder: boolean;
  /** PROJECTOR | SIMULATOR | MONITOR | HITTING_MAT | SCREEN */
  brokenItems: string[];
}

export interface StatusResponse {
  serverNow: string;
  remote: { provider: 'meshcentral'; serverUrl: string; agentUrl: string | null } | null;
  remoteNodeId: string | null;
  location: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    /** Front-desk / support number shown in Setup Help (location.phone); null until an admin sets it. */
    phone?: string | null;
    bayAppEnabled: boolean;
    bayAppUnlockMinutes: number;
    bayAppWarningMinutes: number;
    bayAppAutoCancelOnTimeout: boolean;
    /** Server-side switch; when false the status carries no player allowance and the kiosk never shows the players modal. */
    bayAppGuestEnforcement?: boolean;
    /** Server-side switch: GSPro may only run with someone signed in (Play asks for a phone number). */
    bayAppSignIn?: boolean;
    passAccessUrl: string | null;
  };
  /** Who is signed in on this kiosk, if anyone. Absent on servers older than kiosk 1.5. */
  session?: SessionInfo | null;
  /** Near the end of the signed-in session's reservation: the time that can be added to it. Null otherwise. */
  extension?: ExtensionOffer | null;
  bay: {
    id: string | null;
    number: number;
    name: string | null;
    launchMonitor: string;
    setupNotes: string | null;
    disabled: boolean;
  };
  currentBooking: Booking | null;
  /** Starts within the warning window: the heads-up modal. */
  nextBooking: Booking | null;
  /** The next reservation on this bay within a day, other than the signed-in member's own: the strip counts down to it. Absent on older servers. */
  nextReservation?: Booking | null;
}

export interface AdminLocation {
  id: string;
  name: string;
  slug: string;
  bayAppEnabled: boolean;
  bays: { id: string; number: number; name: string | null; launchMonitor: string; setupNotes: string | null }[];
  bayAppRegistrations: { bayNumber: number; deviceId: string; hostname: string | null; lastSeenAt: string | null }[];
}

export interface AdminSession {
  ok: true;
  token: string;
  admin: { id: string; name: string | null; role: string };
  locations: AdminLocation[];
}

// ---------- Public (device) endpoints ----------

export function getStatus(opts: { nodeId?: string | null; playing?: boolean } = {}) {
  const s = getSettings();
  // `playing` keeps the signed-in session alive on the server while GSPro is up.
  // `ub`: the update this kiosk has downloaded but Windows will not let it install ('' = none),
  // so the admin's bay list can show it.
  const q = new URLSearchParams({ deviceId: s.deviceId, v: app.getVersion(), playing: opts.playing ? '1' : '0', ub: blockedUpdateVersion() ?? '' });
  if (opts.nodeId) q.set('nodeId', opts.nodeId);
  return request<StatusResponse>('GET', `/api/bay-app/status?${q}`, undefined, null, 12000);
}

export function getSchedule(dateISO?: string) {
  const s = getSettings();
  const q = new URLSearchParams({ deviceId: s.deviceId });
  if (dateISO) q.set('date', dateISO);
  return request<unknown>('GET', `/api/bay-app/schedule?${q}`);
}

export function getHelp() {
  const s = getSettings();
  const q = new URLSearchParams();
  if (s.locationId) q.set('deviceId', s.deviceId);
  return request<unknown>('GET', `/api/bay-app/help?${q}`);
}

export function cancelTimeout(bookingId: string) {
  const s = getSettings();
  return request<{ ok: boolean; canceled?: boolean }>('POST', '/api/bay-app/cancel-timeout', {
    deviceId: s.deviceId,
    bookingId,
  });
}

// ---------- Sign-in at the bay ----------

/**
 * Sign in with a phone number. Without `minutes` on a free bay the server
 * answers with the durations to offer; with `minutes` it reserves the bay from
 * now. A refusal is an ApiError with a `code` (MEMBER_NOT_FOUND,
 * MEMBERSHIP_INACTIVE, RESERVED, ALREADY_SIGNED_IN, ...).
 */
export function sessionSignIn(phone: string, minutes?: number | null) {
  const s = getSettings();
  return request<SignInResult>('POST', '/api/bay-app/session', { action: 'sign-in', deviceId: s.deviceId, phone, minutes: minutes ?? null }, null, 12000);
}

export function sessionSignOut(reason: SessionEndReason) {
  const s = getSettings();
  return request<{ ok: boolean; ended: number; released: number }>('POST', '/api/bay-app/session', { action: 'sign-out', deviceId: s.deviceId, reason }, null, 10000);
}

/** Another member's phone number adds their own allowance to this bay. */
export function sessionAddMember(phone: string) {
  const s = getSettings();
  return request<{ added: { firstName: string; lastInitial: string; includedGuests: number }; players: SessionPlayers | null }>('POST', '/api/bay-app/session', { action: 'add-member', deviceId: s.deviceId, phone });
}

/** `count` more playing guests, billed to the signed-in member at the guest fee each. Charges a card, so it gets a long timeout. */
export function sessionAddGuest(count = 1) {
  const s = getSettings();
  return request<{ invoiceId: string; feeCents: number; count?: number; charged: boolean; players: SessionPlayers | null }>('POST', '/api/bay-app/session', { action: 'add-guest', deviceId: s.deviceId, count }, null, 40_000);
}

/** Add time to the reservation being played. Refused with EXTENSION_UNAVAILABLE (and the options still open) when that much room has gone. */
export function sessionExtend(minutes: number) {
  const s = getSettings();
  return request<{ ok: boolean; addedMinutes: number; booking: Booking; serverNow: string; timezone: string }>('POST', '/api/bay-app/session', { action: 'extend', deviceId: s.deviceId, minutes }, null, 12000);
}

/** The answers to the three questions about the bay. */
export function sessionBayCheck(answers: BayCheckAnswers) {
  const s = getSettings();
  return request<{ ok: boolean; id: string; duplicate: boolean }>('POST', '/api/bay-app/session', { action: 'bay-check', deviceId: s.deviceId, answers }, null, 12000);
}

// ---------- Players / unauthorized guests ----------

/** Used only where nobody is signed in (player count checked, sign-in at Play switched off). */
export function addCompanionMember(bookingId: string, phone: string) {
  const s = getSettings();
  return request<PlayerAllowance>('POST', '/api/bay-app/players', { deviceId: s.deviceId, bookingId, action: 'add-member', phone });
}

/**
 * Too-many-players event → admin alert. `action` is what the player chose:
 * AUTHORIZED ("System Mistake" (all players are authorized): flagged for
 * manual review). `evidence` is the screenshot the players were counted in and
 * the rows of the player list that were counted (kiosk 1.5.6+).
 */
export function createGuestViolation(body: {
  bookingId: string | null;
  screen: 'SETUP' | 'ROUND';
  action: 'AUTHORIZED';
  playerCount: number;
  allowedPlayers: number;
  evidence?: {
    at: string;
    w: number;
    h: number;
    playerCount: number | null;
    rows: { text: string; x: number; y: number; w: number; h: number }[];
    image: { mime: 'image/jpeg' | 'image/png'; base64: string } | null;
    error?: string;
  };
}) {
  const s = getSettings();
  // The screenshot makes this a few hundred KB; give a slow bay connection time to send it.
  return request<{ id: string; extraGuests: number; feeCents: number; acknowledgedAt: string }>('POST', '/api/bay-app/guest-violation', { deviceId: s.deviceId, ...body }, null, body.evidence?.image ? 45000 : 15000);
}

// ---------- League ----------

export interface LeagueSettings {
  gimmeDistanceFt: number;
  mulligans: boolean;
  greenSpeed: string;
  teeRules: unknown;
  minorAge: number;
  openingWeeks: number;
  handicapCap: number;
  throwOutEvery: number;
  pointsTop5: number;
  pointsTop10: number;
  pointsTop15: number;
  pointsTeamWin: number;
  pointsTeamTie: number;
  firstPlacePct: number;
  firstPlaceCapCents: number;
  secondPlacePct: number;
  secondPlaceCapCents: number;
  championshipTopPct: number;
}

export interface LeagueInfo {
  id: string;
  name: string;
  locationName: string;
  timezone: string;
  weeklyFeeCents: number;
  playerCount: number;
  settings: LeagueSettings;
  rulesUrl: string;
  tutorialSteps: { title: string; body: string }[];
  championshipAt: string | null;
  championshipPotCents: number;
  week: LeagueWeekInfo | null;
  /** Every week of the season; players may submit for any week before its deadline (play ahead). */
  weeks?: LeagueWeekInfo[];
  /** Players choose per score: play for money (the weekly buy-in) or play for free (no charge, no winnings). */
  freePlay?: boolean;
  /** "How winnings are paid", in the league's own numbers. */
  payoutBreakdown?: LeaguePayoutBreakdown;
  /** How mulligans are treated this season. */
  mulliganRule?: LeagueMulliganRule;
}

export interface LeaguePayoutBreakdown {
  title: string;
  intro: string;
  rows: { label: string; value: string; detail: string }[];
  example: string;
  notes: string[];
}

export interface LeagueMulliganRule {
  allowed: boolean;
  value: string;
  note: string;
  full: string;
}

/** A player's choice for one score. */
export type LeaguePlay = 'MONEY' | 'FREE';

export interface LeagueWeekInfo {
  id: string;
  weekNumber: number;
  courseName: string | null;
  opensAt: string;
  deadlineAt: string;
  deadlineLabel: string;
  isOpen: boolean;
  potCents: number;
  submittedCount: number;
  /** Course not announced yet: shown, but can't be submitted for. */
  courseTba?: boolean;
  /** Before its deadline, not finalized, course announced. */
  submittable?: boolean;
  /** The week that runs this calendar week. */
  isCurrent?: boolean;
  /** Who built the course in GSPro (several courses share a name). */
  courseDesigner?: string | null;
  teeName?: string | null;
  teeYards?: number | null;
  /** "Yellow tees · 5,753 yds", or null when the tee isn't set. */
  teeLabel?: string | null;
  /** Tee not announced yet: a later week like this can't be played ahead. */
  teeTba?: boolean;
}

export interface LeagueLookup {
  member: { id: string; firstName: string; lastName: string; lastInitial: string };
  inLeague: boolean;
  player: { id: string; displayName: string | null; isMinor: boolean; winningsEligible: boolean } | null;
  isMinor: boolean;
  hasCard: boolean;
  card: { last4: string | null; brand: string | null } | null;
  feeCents: number;
  /** Free (minor / $0 fee) or has a card on file — i.e. the submission won't be rejected for payment. */
  canPay: boolean;
  /** Already has a non-rejected score for the week that was looked up. */
  alreadySubmitted: boolean;
  weekNumber: number | null;
}

/** Pre-flight read of the screen: is a scorecard up, who is on it, do the settings pass. */
export interface LeagueCheckResult {
  isScorecard: boolean;
  cardNames: string[];
  settings: { mulligans: boolean | null; gimmeFt: number | null; greens: string | null };
  /** Course of the chosen week vs. the course name read off the screen. */
  course?: { expected: string | null; found: boolean };
  ok: boolean;
  hard: string[];
  soft: string[];
  warnings: string[];
}

export type LeagueResultCode =
  | 'CARD_REJECTED'
  | 'DUPLICATE_PHONE'
  | 'ALREADY_SUBMITTED'
  | 'NAME_NOT_ON_CARD'
  | 'PAYMENT_REQUIRED'
  | 'MEMBER_NOT_FOUND'
  | 'WEEK_CLOSED'
  | string;

export interface LeagueSubmitResult {
  ok: boolean;
  weekNumber: number;
  rejected: boolean;
  rejectReasons: string[];
  warnings: string[];
  cardNames: string[];
  results: {
    phone: string;
    name: string;
    status: 'ACCEPTED' | 'FAILED';
    code?: LeagueResultCode;
    message: string;
    gross?: number;
    front9?: number;
    back9?: number;
    entry?: string;
    feeCents?: number;
    joined?: boolean;
    isMinor?: boolean;
  }[];
}

export type OcrPayload = { w: number; h: number; lines: { text: string; x: number; y: number; w: number; h: number }[] };

export function getLeagues() {
  const s = getSettings();
  return request<{ leagues: LeagueInfo[] }>('GET', `/api/bay-app/league?deviceId=${encodeURIComponent(s.deviceId)}`);
}

export function leagueLookup(leagueId: string, phone: string, weekId?: string | null) {
  const s = getSettings();
  return request<LeagueLookup>('POST', '/api/bay-app/league', { deviceId: s.deviceId, action: 'lookup', leagueId, phone, weekId: weekId ?? null });
}

export function leagueCheck(leagueId: string, weekId: string | null, ocr: OcrPayload) {
  const s = getSettings();
  return request<LeagueCheckResult>('POST', '/api/bay-app/league', { deviceId: s.deviceId, action: 'check', leagueId, weekId, ocr }, null, 30_000);
}

export function leagueJoin(leagueId: string, phone: string, displayName?: string | null) {
  const s = getSettings();
  return request<LeagueLookup & { created: boolean }>('POST', '/api/bay-app/league', { deviceId: s.deviceId, action: 'join', leagueId, phone, displayName: displayName ?? null });
}

export function leagueSubmit(body: {
  leagueId: string;
  weekId: string | null;
  imageBase64: string;
  imageMime: string;
  ocr: OcrPayload;
  entries: { phone: string; name: string; play?: LeaguePlay }[];
}) {
  const s = getSettings();
  // Up to 5 Square charges + OCR parsing: allow a generous timeout.
  return request<LeagueSubmitResult>('POST', '/api/bay-app/league', { deviceId: s.deviceId, action: 'submit', ...body }, null, 60_000);
}

// ---------- Admin endpoints ----------

/** Phone-number sign-in (no text code). Only numbers on the admin list get a token. */
export function adminSignIn(phone: string) {
  return request<AdminSession>('POST', '/api/bay-app/auth', { action: 'sign-in', phone });
}

export function adminRefresh(token: string) {
  return request<AdminSession>('GET', '/api/bay-app/auth', undefined, token);
}

export function adminRegister(
  token: string,
  body: { locationId: string; bayNumber: number; force?: boolean },
) {
  const s = getSettings();
  return request<{
    ok: boolean;
    registration: { deviceId: string; bayNumber: number };
    location: { id: string; name: string; slug: string };
    bay: { id: string; number: number; name: string | null; launchMonitor: string } | null;
  }>('POST', '/api/bay-app/register', {
    ...body,
    deviceId: s.deviceId,
    hostname: os.hostname(),
    appVersion: app.getVersion(),
  }, token);
}

export function adminUnregister(token: string) {
  const s = getSettings();
  return request<{ ok: boolean }>('DELETE', `/api/bay-app/unregister?deviceId=${encodeURIComponent(s.deviceId)}`, undefined, token);
}

export function adminGetBaySettings(token: string) {
  const s = getSettings();
  return request<unknown>('GET', `/api/bay-app/bay-settings?deviceId=${encodeURIComponent(s.deviceId)}`, undefined, token);
}

/** "Enable This Bay" on the Out of Order screen: puts a disabled bay back in service (server from the Dec 2026 build on). */
export function adminEnableBay(token: string) {
  const s = getSettings();
  return request<{ ok: boolean; bay: { id: string; number: number; disabled: boolean } }>('PATCH', '/api/bay-app/bay-settings', { deviceId: s.deviceId, disabled: false }, token);
}

export function adminPatchBaySettings(
  token: string,
  patch: { name?: string | null; launchMonitor?: string; setupNotes?: string | null },
) {
  const s = getSettings();
  return request<{ ok: boolean; bay: { id: string; number: number; name: string | null; launchMonitor: string; setupNotes: string | null } }>(
    'PATCH',
    '/api/bay-app/bay-settings',
    { deviceId: s.deviceId, ...patch },
    token,
  );
}
