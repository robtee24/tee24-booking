import log from 'electron-log';
import { addCompanionMember, createGuestViolation, type Booking, type SessionPlayers } from './api';
import * as screenWatch from './screen';
import type { GsproScreen } from './screen';
import { RoundOwner } from './player-count';

/**
 * Too-many-players enforcement.
 *
 * The server tells us how many people may play on the bay (the signed-in
 * member + their guest allowance + any other members who identified themselves
 * at the kiosk + guests paid for at the kiosk). The screen watcher tells us how
 * many players the round has: the player list in the top-left corner of
 * GSPro's screen, and nothing else (see player-count.ts). When players >
 * allowed we raise an alert the overlay renders as a blocking modal; the
 * player can
 *   - enter another member's phone number (raises the allowance),
 *   - add a guest for the guest fee (raises the allowance by one), or
 *   - press "This is a mistake, all players are authorized", which lets them
 *     play on and sends the alert, with the screenshot the count was read
 *     from, to the admin console for a manual review.
 *
 * Only a round is checked (not the Round Settings screen, from 1.5.6), and
 * only a round that began under the reservation being played: the round the
 * previous group left on the screen is not held against the next member.
 *
 * Admins and members on a plan with no guest limit are never checked: the
 * server sends no allowance for them.
 */

export interface PlayersAlert {
  /** Always a round from 1.5.6: the Round Settings screen is no longer checked */
  screen: 'ROUND';
  playerCount: number;
  allowedPlayers: number;
  extraGuests: number;
  feeCents: number;
  bookingId: string;
  /** The round the players were counted in (screen.ts); the alert's screenshot is kept under it */
  roundId: number;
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
  /** "This is a mistake, all players are authorized" was just pressed: the modal says what happens next until dismissed */
  done: PlayersAlert | null;
}

const SNOOZE_MS = 30_000;
const DONE_VISIBLE_MS = 15_000;
/** Stands in for "no limit" when an added member lifts it (a PGA membership holder). */
const NO_LIMIT = 99;

let snoozedUntil = 0;
/** bookingId → highest player count already answered with "This is a mistake, all players are authorized" */
const acknowledged = new Map<string, number>();
/** bookingId → allowance learned at the kiosk before the next status poll */
const localAllowed = new Map<string, number>();
let lastAllowance: LocalAllowance | null = null;
let done: { alert: PlayersAlert; until: number } | null = null;
const roundOwner = new RoundOwner();

export function getPlayersState(alert: PlayersAlert | null): PlayersState {
  if (done && Date.now() > done.until) done = null;
  return { alert, allowance: lastAllowance, done: done?.alert ?? null };
}

export function dismissDone() {
  done = null;
}

export function evaluatePlayers(booking: Pick<Booking, 'id' | 'players'> | null, screen: GsproScreen): PlayersAlert | null {
  // Asked on every evaluation, whoever is playing, so a round is always tied to
  // the reservation it began under.
  const ownRound = roundOwner.owns(booking?.id ?? null, screen.roundId);
  if (!booking || !booking.players) return null;
  const serverAllowed = booking.players.allowedPlayers;
  if (serverAllowed == null) return null; // not enforced for this booking
  const allowed = Math.max(serverAllowed, localAllowed.get(booking.id) ?? 0);
  // Only the player list of a round, and only a round this reservation started.
  if (screen.kind !== 'round' || !ownRound) return null;
  if (screen.playerCount == null || screen.playerCount <= allowed) return null;
  if (Date.now() < snoozedUntil) return null;
  if ((acknowledged.get(booking.id) ?? 0) >= screen.playerCount) return null;
  // The modal waits for the screenshot the alert is sent with: once it is up it
  // covers GSPro. screen.ts tells its listeners when the picture is in (or could
  // not be taken), which brings us back here.
  if (!screenWatch.getEvidence(screen.roundId)) {
    screenWatch.requestEvidence();
    return null;
  }

  const extraGuests = screen.playerCount - allowed;
  return {
    screen: 'ROUND',
    playerCount: screen.playerCount,
    allowedPlayers: allowed,
    extraGuests,
    feeCents: extraGuests * booking.players.unauthorizedGuestFeeCents,
    bookingId: booking.id,
    roundId: screen.roundId,
  };
}

/**
 * "This is a mistake, all players are authorized": they play on, and the admin
 * console gets an alert to review, with the screenshot the players were counted
 * in. The same count is not asked about again on this booking.
 */
export async function authorize(alert: PlayersAlert) {
  const shot = screenWatch.getEvidence(alert.roundId);
  const report = { bookingId: alert.bookingId, screen: alert.screen, action: 'AUTHORIZED' as const, playerCount: alert.playerCount, allowedPlayers: alert.allowedPlayers };
  const evidence = shot ? { at: shot.at, w: shot.w, h: shot.h, playerCount: shot.playerCount, rows: shot.rows, image: shot.image, error: shot.error } : undefined;
  let v: Awaited<ReturnType<typeof createGuestViolation>>;
  try {
    v = await createGuestViolation({ ...report, evidence });
  } catch (e) {
    if (!evidence?.image) throw e;
    // The alert matters more than its picture: send it again without one.
    log.warn(`[players] alert with its screenshot was not accepted (${(e as Error).message}); sending it without`);
    v = await createGuestViolation({ ...report, evidence: { ...evidence, image: null, error: `screenshot not sent: ${(e as Error).message}`.slice(0, 200) } });
  }
  acknowledged.set(alert.bookingId, Math.max(acknowledged.get(alert.bookingId) ?? 0, alert.playerCount));
  log.warn(`[players] flagged for review ${v.id}: ${alert.playerCount} players / ${alert.allowedPlayers} allowed (${alert.screen}); said it is a mistake and all players are authorized; screenshot ${shot?.image ? 'sent' : 'none'}`);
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
