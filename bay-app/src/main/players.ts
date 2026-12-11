import log from 'electron-log';
import { addCompanionMember, createGuestViolation, type Booking, type SessionPlayers } from './api';
import type { GsproScreen } from './screen';

/**
 * Too-many-players enforcement.
 *
 * The server tells us how many people may play on the bay (the signed-in
 * member + their guest allowance + any other members who identified themselves
 * at the kiosk + guests paid for at the kiosk). The screen watcher tells us how
 * many players GSPro shows. When players > allowed we raise an alert the
 * overlay renders as a blocking modal; the player can
 *   - enter another member's phone number (raises the allowance),
 *   - add a guest for the guest fee (raises the allowance by one),
 *   - press "Additional players are authorized", which lets them play on and
 *     records the event for a manual review in the admin console, or
 *   - go back and remove a player in GSPro.
 *
 * Admins and members on a plan with no guest limit are never checked: the
 * server sends no allowance for them.
 */

export interface PlayersAlert {
  screen: 'SETUP' | 'ROUND';
  playerCount: number;
  allowedPlayers: number;
  extraGuests: number;
  feeCents: number;
  bookingId: string;
}

/** What the last add-member / add-guest answer said about this bay (for the modal). */
export interface LocalAllowance {
  allowedPlayers: number | null;
  companions: { firstName: string; lastInitial: string }[];
}

export interface PlayersState {
  alert: PlayersAlert | null;
  /** Latest allowance learned at the kiosk, before the next status poll catches up */
  allowance: LocalAllowance | null;
  /** "Additional players are authorized" was just pressed: the modal says what happens next until dismissed */
  done: PlayersAlert | null;
}

const SNOOZE_MS = 30_000;
const DONE_VISIBLE_MS = 15_000;
/** Stands in for "no limit" when an added member lifts it (a PGA membership holder). */
const NO_LIMIT = 99;

let snoozedUntil = 0;
/** bookingId → highest player count already answered with "Additional players are authorized" */
const acknowledged = new Map<string, number>();
/** bookingId → allowance learned at the kiosk before the next status poll */
const localAllowed = new Map<string, number>();
let lastAllowance: LocalAllowance | null = null;
let done: { alert: PlayersAlert; until: number } | null = null;

export function getPlayersState(alert: PlayersAlert | null): PlayersState {
  if (done && Date.now() > done.until) done = null;
  return { alert, allowance: lastAllowance, done: done?.alert ?? null };
}

export function dismissDone() {
  done = null;
}

export function evaluatePlayers(booking: Pick<Booking, 'id' | 'players'> | null, screen: GsproScreen): PlayersAlert | null {
  if (!booking || !booking.players) return null;
  const serverAllowed = booking.players.allowedPlayers;
  if (serverAllowed == null) return null; // not enforced for this booking
  const allowed = Math.max(serverAllowed, localAllowed.get(booking.id) ?? 0);
  if (screen.kind !== 'setup' && screen.kind !== 'round') return null;
  if (screen.playerCount == null || screen.playerCount <= allowed) return null;
  if (Date.now() < snoozedUntil) return null;
  if ((acknowledged.get(booking.id) ?? 0) >= screen.playerCount) return null;

  const extraGuests = screen.playerCount - allowed;
  return {
    screen: screen.kind === 'setup' ? 'SETUP' : 'ROUND',
    playerCount: screen.playerCount,
    allowedPlayers: allowed,
    extraGuests,
    feeCents: extraGuests * booking.players.unauthorizedGuestFeeCents,
    bookingId: booking.id,
  };
}

/**
 * "Additional players are authorized": they play on, and the admin console gets
 * an alert to review. The same count is not asked about again on this booking.
 */
export async function authorize(alert: PlayersAlert) {
  const v = await createGuestViolation({
    bookingId: alert.bookingId,
    screen: alert.screen,
    action: 'AUTHORIZED',
    playerCount: alert.playerCount,
    allowedPlayers: alert.allowedPlayers,
  });
  acknowledged.set(alert.bookingId, Math.max(acknowledged.get(alert.bookingId) ?? 0, alert.playerCount));
  log.warn(`[players] flagged for review ${v.id}: ${alert.playerCount} players / ${alert.allowedPlayers} allowed (${alert.screen}); said the extra players are authorized`);
  done = { alert, until: Date.now() + DONE_VISIBLE_MS };
  return v;
}

/** The server's answer after a member or a guest was added through the signed-in session. */
export function noteAllowance(bookingId: string, p: SessionPlayers | null) {
  if (!p) return;
  lastAllowance = { allowedPlayers: p.allowedPlayers, companions: p.companions.map((c) => ({ firstName: c.firstName, lastInitial: c.lastInitial })) };
  localAllowed.set(bookingId, p.allowedPlayers ?? NO_LIMIT);
  log.info(`[players] allowance on ${bookingId} is now ${p.allowedPlayers ?? 'unlimited'}`);
}

/** Add a member by phone where nobody is signed in (sign-in at Play switched off). */
export async function addMemberWithoutSession(bookingId: string, phone: string) {
  const a = await addCompanionMember(bookingId, phone);
  lastAllowance = { allowedPlayers: a.allowedPlayers, companions: a.companions.map((c) => ({ firstName: c.firstName, lastInitial: c.lastInitial })) };
  localAllowed.set(bookingId, a.allowedPlayers ?? NO_LIMIT);
  log.info(`[players] companion added (${a.added?.firstName ?? '?'}); allowed now ${a.allowedPlayers ?? 'unlimited'}`);
  return { added: a.added ?? null, allowedPlayers: a.allowedPlayers };
}

/** "Remove a player": hide the modal briefly so they can act in GSPro. */
export function snooze(ms = SNOOZE_MS) {
  snoozedUntil = Date.now() + ms;
}

export function resetForSession() {
  snoozedUntil = 0;
  lastAllowance = null;
  done = null;
}
