import { app, powerMonitor } from 'electron';
import { execFile } from 'child_process';
import log from 'electron-log';
import * as api from './api';
import { getStatus, cancelTimeout, ApiError, type StatusResponse, type Booking, type SessionInfo, type SessionEndReason, type SignInReady, type SignInResult } from './api';
import { getSettings, isRegistered, updateSettings, type KioskSettings } from './store';
import { getLauncherState, onLauncherChange, closeSession, type LauncherState } from './launcher';
import { rememberRemoteInfo, agentInstalled, readNodeId } from './remote';
import * as windows from './windows';
import * as screenWatch from './screen';
import * as players from './players';
import type { IdraTool } from './tools';
import { courseWipeDue, wipeCourses } from './maintenance';
import { availableUpdate, type AvailableUpdate } from './updater';

/**
 * Kiosk state machine.
 *
 * Reservation behaviour is driven entirely by the server (`/api/bay-app/status`),
 * and is completely inert unless the location has `bayAppEnabled` turned on in
 * the admin console. Countdowns use server time (serverNow offset) so a wrong
 * PC clock can never fire the wrong modal.
 *
 *  - currentBooking, not checked in  → the screen locks: "signin" modal (phone
 *    entry, reason "lock") until start + unlockMinutes; then dismissed (and the
 *    server is asked to apply its opt-in auto-cancel rule). A round already on
 *    screen stays open behind the modal.
 *  - nextBooking within warning window → "upcoming" modal until accepted.
 *  - nextReservation (any time in the next day) → the strip and the home
 *    screen count down to it. Nothing counts down to the end of the member's
 *    own reservation, and nothing happens when it ends: they stay signed in
 *    until they sign out, go idle, close GSPro, or the next reservation locks.
 *  - extension (1.5.7): with five minutes left on the reservation being
 *    played, and room after it, the "extend" modal asks whether they would
 *    like more time. The server works out what can be added; saying no
 *    changes nothing (they still play on until the next reservation).
 *  - help is user-initiated from the strip or the home screen; the schedule
 *    only from the home screen.
 *  - bay.disabled (1.5.8): the home screen says "Out of Order" instead of
 *    offering Play, until the bay is enabled again: from the admin console, or
 *    by an admin signing in under "Enable This Bay" on that screen. None of
 *    the reservation modals above are shown on a disabled bay.
 *
 * Sign-in (location switch `bayAppSignIn`): GSPro may only run with someone
 * signed in on this kiosk. Play starts GSPro straight away and the "signin"
 * modal (reason "play") covers it while it loads; if nobody signs in, GSPro is
 * closed again. The server owns who may sign in and what a session is; this
 * file only shows the modal, reports when the session ends (Sign Out, the
 * inactivity close, GSPro closing) and never blocks play when the server
 * cannot be reached.
 */

export type OverlayMode = 'none' | 'signin' | 'upcoming' | 'help' | 'schedule' | 'export' | 'league' | 'signout' | 'idle' | 'players' | 'restart' | 'extend';

/** Why the sign-in modal is up, and how far along it is. */
export interface SignInPrompt {
  /** play: GSPro was started and nobody is signed in. lock: a reservation has started on this bay. */
  reason: 'play' | 'lock';
  /**
   * phone: waiting for a phone number. summary: signed in; shows who they are and how many may play.
   * check: "Start playing" was pressed; the three questions about the bay (1.5.7).
   */
  stage: 'phone' | 'summary' | 'check';
  /** The server's answer, once signed in */
  result: SignInReady | null;
}

/** Set while the overlay mode is 'extend': the time that can be added, then (once added) the new end. */
export interface ExtendPrompt {
  bookingId: string;
  /** When the reservation ends now */
  end: string;
  options: { minutes: number; end: string }[];
  /** The reservation that limits it, when one does */
  next: Booking | null;
  /** Time was just added: the modal says until when, for a few seconds */
  extendedTo: string | null;
}

/** An admin opened an IDRA tool (GolfIn Launcher); home is hidden until they come back. */
export type Maintenance = { tool: IdraTool; exe: string; viaLauncher: boolean; startedAt: string } | null;

export interface KioskState {
  version: string;
  registered: boolean;
  online: boolean;
  lastError: string | null;
  lastPollAt: string | null;
  serverOffsetMs: number;
  status: StatusResponse | null;
  overlay: { mode: OverlayMode; booking: Booking | null; deadline: string | null };
  /** Set while the overlay mode is 'signin' */
  signin: SignInPrompt | null;
  /** Set while the overlay mode is 'extend' */
  extend: ExtendPrompt | null;
  /** Who is signed in on this kiosk (the server's answer, corrected by what just happened here) */
  session: SessionInfo | null;
  /** Countdown shown in the toolbar (ISO server time) */
  countdown: { label: string; until: string } | null;
  launcher: LauncherState;
  settings: KioskSettings;
  /** What GSPro is showing right now (OCR of the display while a session runs) */
  screen: screenWatch.GsproScreen;
  /** Too-many-players enforcement */
  players: players.PlayersState;
  /** Admin is in an IDRA tool (calibration / updates) with the home screen hidden */
  maintenance: Maintenance;
  /** Sign Out was pressed: home is up and GSPro / the launch monitor are being closed */
  signingOut: boolean;
  /** `signingOut` with nobody signed in (sign-in cancelled or timed out): home says "Closing GSPro", not "Signing out" */
  closingUnsigned: boolean;
  /** The player tucked the in-game strip away against the screen edge (resets every session) */
  toolbarCollapsed: boolean;
  /** A later kiosk version is out and not installed: the home screen offers it ("New Update Available"). */
  update: AvailableUpdate | null;
}

const POLL_IDLE_MS = 15_000;
const POLL_ACTIVE_MS = 5_000;

let state: KioskState = {
  version: app.getVersion(),
  registered: isRegistered(),
  online: false,
  lastError: null,
  lastPollAt: null,
  serverOffsetMs: 0,
  status: null,
  overlay: { mode: 'none', booking: null, deadline: null },
  signin: null,
  extend: null,
  session: null,
  countdown: null,
  launcher: getLauncherState(),
  settings: getSettings(),
  screen: screenWatch.getScreen(),
  players: players.getPlayersState(null),
  maintenance: null,
  signingOut: false,
  closingUnsigned: false,
  toolbarCollapsed: false,
  update: null,
};

const acceptedUpcoming = new Set<string>();
const dismissedUnlock = new Set<string>();
const cancelRequested = new Set<string>();
/** Reservations this kiosk has put the lock up for. Only those can time out as a no-show. */
const lockOffered = new Set<string>();
type UserMode = Exclude<OverlayMode, 'signin' | 'upcoming' | 'idle' | 'players' | 'restart' | 'extend'>;
let userMode: UserMode = 'none';

// ---------- Sign-in ----------

/** How long GSPro stays open waiting for a phone number after Play. Every attempt starts it again. */
const PLAY_SIGNIN_MS = 3 * 60_000;
/** How long the "you're signed in" summary stays up if nobody presses Start. Every action on it starts it again. */
const SUMMARY_MS = 2 * 60_000;

/**
 * What this kiosk knows about the session that the last status poll does not:
 * someone just signed in, or just signed out. Dropped by the first poll that
 * started after it was set.
 */
let sessionOverride: { value: SessionInfo | null; at: number } | null = null;
/** A sign-out the server has not confirmed yet. Sent again before every poll until it gets through. */
let pendingSignOut: SessionEndReason | null = null;
let signOutInFlight: Promise<void> | null = null;
/** Sign Out or the inactivity close already told the server; GSPro closing right after must not report again. */
let sessionEndReported = false;
/** When "GSPro is running and nobody is signed in" was first seen, and when GSPro closes because of it. */
let signInSince = 0;
let signInDeadline = 0;
/** The server could not be reached when they tried to sign in: this GSPro session runs without one. */
let signInWaived = false;
/** Signed in a moment ago; the summary is on screen. */
let summary: { reason: SignInPrompt['reason']; result: SignInReady; until: number } | null = null;
/** "Start playing" was pressed and the server asked for the three questions about the bay: the form is on screen. */
let bayCheck: { reason: SignInPrompt['reason']; result: SignInReady; until: number } | null = null;
/** How long the questions stay up if nobody answers them. They never keep anyone from playing. */
const BAY_CHECK_MS = 4 * 60_000;
/** Reservations unlocked on this kiosk, until the status poll shows them checked in. */
const unlockedHere = new Set<string>();

// ---------- More time ----------

/** Offers answered with "No thanks", as `bookingId|end`: not asked again until the reservation has a new end. */
const declinedExtension = new Set<string>();
/** Time was just added: the modal says until when, briefly. */
let extended: { bookingId: string; end: string; until: number } | null = null;
const EXTENDED_VISIBLE_MS = 8_000;
const extensionKey = (o: { bookingId: string; end: string }) => `${o.bookingId}|${o.end}`;
/**
 * A reservation lock opened while the server could not be reached. An outage
 * must not keep a member out of the bay they booked, so the lock opens on the
 * number entered and that number is checked as soon as the server answers
 * again (verifyProvisional). Held in memory only.
 */
let provisional: { bookingId: string; phone: string } | null = null;
let verifyingProvisional = false;
/**
 * When an admin enabled this bay on this kiosk ("Enable This Bay"). A status
 * answer that was asked for before then still says the bay is disabled, and
 * must not put "Out of Order" back for a poll.
 */
let bayEnabledHere = 0;

function currentSession(): SessionInfo | null {
  if (pendingSignOut) return null;
  if (sessionOverride) return sessionOverride.value;
  return state.status?.session ?? null;
}

function sessionsInUse(st: StatusResponse | null): boolean {
  return !!st && (!!st.location.bayAppSignIn || st.location.bayAppEnabled);
}

async function flushSignOut(): Promise<void> {
  if (signOutInFlight) return signOutInFlight;
  const reason = pendingSignOut;
  if (!reason) return;
  signOutInFlight = api
    .sessionSignOut(reason)
    .then((r) => {
      log.info(`[session] signed out on the server (${reason}): ${r.ended} session(s) ended, ${r.released} reservation(s) released`);
      if (pendingSignOut === reason) pendingSignOut = null;
    })
    .catch((e) => {
      // Kept for the next poll. Until it gets through the kiosk treats the bay as signed out.
      log.warn(`[session] sign-out (${reason}) did not reach the server; will retry:`, e instanceof Error ? e.message.slice(0, 200) : e);
    })
    .finally(() => {
      signOutInFlight = null;
    });
  return signOutInFlight;
}

/** The session on this kiosk is over: forget it here and tell the server. */
function endServerSession(reason: SessionEndReason) {
  summary = null;
  bayCheck = null;
  extended = null;
  if (!isRegistered() || !sessionsInUse(state.status)) return;
  sessionOverride = { value: null, at: Date.now() };
  pendingSignOut = reason;
  void flushSignOut().then(() => schedulePoll(250));
}

/** Is the sign-in modal owed right now? (GSPro running, sign-in switched on, nobody signed in.) */
function signInRequired(st: StatusResponse | null, launcher: LauncherState, session: SessionInfo | null): boolean {
  if (!st || !st.location.bayAppSignIn || st.bay.disabled) return false;
  if (!launcher.running || session || signInWaived || signingOut || idleClosing) return false;
  if (!state.online) {
    // Cannot reach the server, so nobody could sign in anyway. Never block play for that.
    signInWaived = true;
    log.warn('[session] offline while GSPro is starting; this session runs without sign-in');
    return false;
  }
  return true;
}

// ---------- Idle timeout ----------
//
// GSPro has no API that tells us whether anyone is playing, so "activity" is
// whichever happened last:
//  - system-wide mouse/keyboard/touch input (powerMonitor.getSystemIdleTime);
//  - play seen on GSPro's screen (screen.ts: the view changing as a shot is
//    played, or new numbers on the range). Input alone is not enough: a group
//    can play a whole round without touching the PC, and up to 1.4.4 the kiosk
//    closed GSPro on them every `idleCloseMinutes`;
//  - the session starting, or a reservation prompt going away.
// A countdown modal always appears before anything closes; any tap or click
// resets the idle clock and clears it.

/** Seconds of warning before the close; shorter limits get a shorter warning. */
function idleWarnSeconds(limitSec: number) {
  return Math.min(60, Math.max(10, Math.floor(limitSec / 2)));
}
let idleClosing = false;
/**
 * Last moment a reservation prompt (sign-in / upcoming / players) covered the
 * screen. Those prompts block GSPro, so the people at the bay cannot generate
 * input even if they want to keep playing; counting that time as "idle" would
 * close GSPro the instant the unlock window expires (both default to 10 min).
 * Idle is therefore measured from whichever is later: the last real input or
 * the moment the prompt went away.
 */
let promptBlockedAt = 0;
/**
 * When the kiosk first saw the current session. The idle clock never starts
 * before this: Windows may already have been idle for longer than the limit
 * when a session appears (GSPro started from the GolfIn Launcher, or the kiosk
 * restarting beside a running GSPro), and 1.4.4 then closed GSPro on the spot
 * with no warning at all (seen 7 Dec 2026).
 */
let sessionSince = 0;
let playKeptOpenLoggedAt = 0;

/** Returns an 'idle' overlay if the session is about to be closed for inactivity, else null. */
function evaluateIdle(promptShowing: boolean): KioskState['overlay'] | null {
  const { idleCloseMinutes } = getSettings();
  const launcher = getLauncherState();
  if (!launcher.running || !launcher.gsproPid) {
    // Session is over (or never started); arm the idle close for the next one.
    idleClosing = false;
    sessionSince = 0;
    return null;
  }
  const now = Date.now();
  if (!sessionSince) sessionSince = now;
  if (promptShowing) {
    promptBlockedAt = now;
    return null;
  }
  if (!idleCloseMinutes || idleCloseMinutes <= 0 || idleClosing) return null;

  const limit = idleCloseMinutes * 60;
  const secondsSince = (t: number) => (t ? Math.floor((now - t) / 1000) : Number.POSITIVE_INFINITY);
  const inputIdle = powerMonitor.getSystemIdleTime();
  const playIdle = secondsSince(screenWatch.getLastPlayAt());
  const idle = Math.min(inputIdle, playIdle, secondsSince(promptBlockedAt), secondsSince(sessionSince));
  if (idle >= limit) {
    // Stays set until the watcher reports the session gone, so a slow force-kill
    // doesn't trigger a second close.
    idleClosing = true;
    log.info(
      `[idle] nothing for ${idle}s (limit ${limit}s; last input ${inputIdle}s ago, last play on screen ${Number.isFinite(playIdle) ? `${playIdle}s ago` : 'never'}, screen ${screenWatch.getScreen().kind}); closing the session`,
    );
    // Whoever was signed in has left: sign them out so they can use another bay
    // and this one is free for the next member.
    sessionEndReported = true;
    endServerSession('IDLE');
    void closeSession(`idle ${idleCloseMinutes} min`).then(() => afterIdleClose());
    return null;
  }
  const warn = idleWarnSeconds(limit);
  if (idle >= limit - warn) {
    const deadline = new Date(Math.round((now + (limit - idle) * 1000) / 1000) * 1000).toISOString();
    return { mode: 'idle', booking: null, deadline };
  }
  // Nobody has touched the PC for a full idle period, yet people are playing:
  // exactly the case that used to end their round. Leave a trace of it.
  if (inputIdle >= limit && playIdle < limit && now - playKeptOpenLoggedAt >= 10 * 60_000) {
    playKeptOpenLoggedAt = now;
    log.info(`[idle] no input for ${inputIdle}s, but play was seen on screen ${playIdle}s ago; keeping the session open`);
  }
  return null;
}

// ---------- Maintenance restart ----------

const RESTART_COUNTDOWN_S = 30;
/** How long past the deadline we tolerate still being alive before assuming the restart failed. */
const RESTART_GRACE_MS = 90_000;
let restartAt: string | null = null;

/**
 * Every Nth inactivity close restarts Windows (GSPro, IDRA and the GolfIn
 * launcher all leak over a day of sessions). Idle means nobody is at the bay,
 * so this is the least disruptive moment. The kiosk comes back through its
 * logon task, which needs Windows auto sign-in on the bay PC.
 */
function afterIdleClose() {
  const s = getSettings();
  const count = (s.idleCloseCount ?? 0) + 1;
  const every = s.restartEveryIdleCloses ?? 0;
  if (courseWipeDue()) {
    // First inactivity close of the week: clear downloaded courses (GSPro is
    // closed at this point) and restart regardless of the Nth-close counter.
    const r = wipeCourses('first idle close after Monday 00:01');
    updateSettings({ idleCloseCount: 0 });
    scheduleRestart(`weekly course cleanup, ${r.removed.length} removed`);
  } else if (every > 0 && count >= every) {
    updateSettings({ idleCloseCount: 0 });
    scheduleRestart(`${count} inactivity closes`);
  } else {
    updateSettings({ idleCloseCount: count });
    log.info(`[idle] close ${count}${every > 0 ? ` of ${every} before a maintenance restart` : ''}`);
    // Nobody is at the bay: a good moment to apply a held update (the restart
    // branch skips this, the fresh boot runs its own check).
    idleCloseHook?.();
  }
  publish();
}

let idleCloseHook: (() => void) | null = null;
/** Called after an inactivity close that did not schedule a restart. */
export function setIdleCloseHook(fn: (() => void) | null) {
  idleCloseHook = fn;
}

function scheduleRestart(reason: string) {
  if (restartAt) return;
  restartAt = new Date(Date.now() + RESTART_COUNTDOWN_S * 1000).toISOString();
  log.warn(`[restart] restarting Windows in ${RESTART_COUNTDOWN_S}s (${reason})`);
  // Hand the restart to Windows now so it happens even if the kiosk dies first.
  execFile('shutdown.exe', ['/r', '/f', '/t', String(RESTART_COUNTDOWN_S), '/c', 'Tee24 bay maintenance restart'], { windowsHide: true }, (err, _stdout, stderr) => {
    if (err) {
      log.error('[restart] shutdown.exe failed', err.message, String(stderr || '').trim());
      restartAt = null;
      publish();
    }
  });
  evaluate();
  publish();
}

/** Staff pressed "Cancel" on the restart notice. */
export function cancelRestart() {
  if (!restartAt) return;
  execFile('shutdown.exe', ['/a'], { windowsHide: true }, () => {});
  log.info('[restart] cancelled by staff');
  restartAt = null;
  evaluate();
  publish();
}

let pollTimer: NodeJS.Timeout | null = null;
let tickTimer: NodeJS.Timeout | null = null;
let polling = false;

export function serverNow(): number {
  return Date.now() + state.serverOffsetMs;
}

export function getState(): KioskState {
  return state;
}

function publish() {
  const launcher = getLauncherState();
  // A GSPro session (the admin clicked GolfIn's IDRA tile, or a player pressed Play)
  // takes over from maintenance; the normal in-session windows apply from here.
  if (maintenance && launcher.running && launcher.gsproPid) {
    log.info('[tools] GSPro started; leaving maintenance mode');
    maintenance = null;
  }
  // The strip opens expanded for every new group; collapsing it is one player's choice.
  if (!launcher.running || !launcher.gsproPid) toolbarCollapsed = false;
  state = { ...state, registered: isRegistered(), settings: getSettings(), launcher, screen: screenWatch.getScreen(), maintenance, signingOut, closingUnsigned: signingOut && closingUnsigned, toolbarCollapsed, update: availableUpdate() };
  windows.broadcast('kiosk:state', state);
  applyWindows();
}

let overlayWasUp = false;

function applyWindows() {
  const { overlay, launcher } = state;
  const overlayUp = overlay.mode !== 'none';
  // The idle and restart countdowns must not take the keyboard: doing so can
  // count as input and reset the idle clock they are counting down. The same
  // goes for the offer of more time: it is answered with a tap, and on a bay
  // everyone has left it must not put off the inactivity close.
  if (overlayUp) windows.showOverlay(overlay.mode !== 'idle' && overlay.mode !== 'restart' && overlay.mode !== 'extend');
  else windows.hideOverlay();
  // A modal just closed. Windows leaves the keyboard with our hidden window
  // rather than giving it back to GSPro, so do that explicitly below.
  const modalClosed = overlayWasUp && !overlayUp;
  overlayWasUp = overlayUp;

  // Read GSPro's screen only while it is actually up. Scans pause while one of
  // our own modals covers the screen (we would OCR ourselves).
  if (launcher.running && !!launcher.gsproPid) {
    screenWatch.startWatching(
      () => state.overlay.mode !== 'none',
      // Relax mid-round when the player count is fine (or not enforced).
      () => !state.players.alert && !state.players.done,
    );
  } else {
    screenWatch.stopWatching();
    players.resetForSession();
  }

  // Floating Help/Schedule strip only while GSPro is running (home has its own buttons).
  // Wait for a real GSPro process (gsproPid) before stepping aside, otherwise the
  // Windows desktop shows for the seconds between Play and GSPro's first window.
  const inSession = launcher.running && !!launcher.gsproPid && !homeForced;
  // Admin is in an IDRA tool: get the fullscreen home out of the way so the
  // GolfIn Launcher is usable, and widen the strip into a "Back to kiosk" card.
  const inMaintenance = !!maintenance && !inSession && !homeForced;
  windows.setToolbarWide(inMaintenance);
  windows.setToolbarCollapsed(inSession && toolbarCollapsed);
  windows.setToolbarCountdown(inSession && !!state.countdown);
  if (inSession) {
    // Home stays visible *under* GSPro (see windows.parkHomeBehind), so GSPro
    // closing reveals the kiosk, never the desktop. Parking also hands GSPro
    // the keyboard, which is why it runs again whenever a modal closes. While
    // a modal is up the keyboard stays with the modal (the sign-in modal is up
    // when GSPro's window first appears).
    windows.parkHomeBehind(launcher.gsproPid!, !wasInSession || modalClosed, sessionStillWanted, !overlayUp);
    windows.showToolbar();
  } else if (inMaintenance) {
    windows.hideHome();
    windows.showToolbar();
  } else {
    windows.hideToolbar();
    windows.showHome(!launcher.lmNeedsAttention);
  }
  wasInSession = inSession;
}
let wasInSession = false;

function sessionStillWanted(): boolean {
  const l = getLauncherState();
  return l.running && !!l.gsproPid && !homeForced;
}

// ---------- In-game strip: collapse / expand ----------

let toolbarCollapsed = false;

/** The collapse handle on the strip, or the tab it collapses to. */
export function setToolbarCollapsed(collapsed: boolean) {
  toolbarCollapsed = !!collapsed;
  publish();
  return { ok: true as const, collapsed: toolbarCollapsed };
}

/** Staff shortcut (Ctrl+Shift+T) brings the home screen over GSPro; Play parks it again. */
let homeForced = false;
export function setHomeForced(v: boolean) {
  homeForced = v;
  if (v) maintenance = null; // the shortcut also ends an IDRA tools session
  publish();
}

// ---------- Sign out (toolbar) ----------

let signingOut = false;
let closingUnsigned = false;

/**
 * Bring the kiosk home screen up straight away, then close GSPro, the
 * launch-monitor software and the GolfIn Launcher behind it: the same close the
 * inactivity timeout does. Home shows "Signing out…" (Play disabled) until
 * GSPro is really gone, so a quick second tap cannot attach to the session that
 * is being closed.
 */
async function closeToHome(why: string): Promise<void> {
  userMode = 'none';
  if (signingOut) return;
  if (!getLauncherState().running) {
    evaluate();
    publish();
    return;
  }
  signingOut = true;
  closingUnsigned = why !== 'player signed out';
  homeForced = true; // home over GSPro now, the same way Ctrl+Shift+T does it
  maintenance = null;
  log.info(`[signout] ${why}; closing the session`);
  evaluate();
  publish();
  try {
    await closeSession(why);
    // The watcher needs a couple of polls to confirm GSPro is gone. Dropping
    // homeForced before that would park home behind a window that is closing.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && getLauncherState().running) await new Promise((r) => setTimeout(r, 500));
    if (getLauncherState().running) log.warn('[signout] GSPro still reported running 15 s after closing it');
  } finally {
    signingOut = false;
    homeForced = false;
    evaluate();
    publish();
  }
}

/**
 * "Yes, sign me out" on the confirmation that the Sign Out buttons open (the
 * game strip, and the home screen while someone is still signed in), and
 * "Not you? Sign out" on the welcome modal right after signing in, which does
 * not ask (owner, 27 Dec 2026): sign the member out on the server, which frees them
 * to use another bay and cancels what is left of the time they reserved here,
 * and close everything back to the home screen, the same close the inactivity
 * timeout does (closeSession: GSPro, the launch monitor, the GolfIn Launcher).
 */
export async function signOut(): Promise<{ ok: true }> {
  if (signingOut) return { ok: true };
  // GSPro closing a moment from now must not report a second sign-out.
  if (getLauncherState().running) sessionEndReported = true;
  endServerSession('SIGN_OUT');
  await closeToHome('player signed out');
  return { ok: true };
}

// ---------- Sign-in actions (overlay) ----------

/** A failed sign-in that is the server's or the network's fault, not the player's. */
function signInUnavailable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true; // no answer at all (offline, timed out)
  if (e.code === 'SIGN_IN_OFF') return true; // switched off since the last poll
  if (e.status >= 500) return true;
  return !e.code && (e.status === 404 || e.status === 405); // a server that predates sign-in
}

/** No answer at all (offline, timed out), or the server itself failing. */
function serverDown(e: unknown): boolean {
  return !(e instanceof ApiError) || e.status >= 500;
}

/**
 * The server answers again: check the number that opened a lock during the
 * outage. The right number becomes a normal sign-in. A wrong one puts the lock
 * back (or, past the unlock window, asks whoever is playing to sign in).
 */
async function verifyProvisional() {
  const p = provisional;
  if (!p || verifyingProvisional) return;
  const cur = state.status?.currentBooking;
  if (cur?.id !== p.bookingId) {
    // The reservation is over or was cancelled: nothing to check.
    provisional = null;
    return;
  }
  verifyingProvisional = true;
  try {
    const r = await api.sessionSignIn(p.phone, null);
    if (provisional !== p) return;
    if (r.step !== 'ready') throw new ApiError(409, 'That number is not on this reservation.', 'RESERVED');
    provisional = null;
    log.info(`[session] ${r.session.firstName} ${r.session.lastInitial}. signed in (${r.session.kind}; number entered during the outage, now confirmed)`);
    sessionOverride = { value: { ...r.session, guestFeeCents: r.players?.guestFeeCents }, at: Date.now() };
    pendingSignOut = null;
    sessionEndReported = false;
    if (r.booking) unlockedHere.add(r.booking.id);
    schedulePoll(500);
  } catch (e) {
    if (provisional !== p || serverDown(e)) return; // still down: the next poll tries again
    provisional = null;
    unlockedHere.delete(p.bookingId);
    signInWaived = false;
    log.warn(`[session] the number entered during the outage was refused for reservation ${p.bookingId}; asking again:`, e instanceof Error ? e.message.slice(0, 200) : e);
  } finally {
    verifyingProvisional = false;
    evaluate();
    publish();
  }
}

/**
 * Phone number entered on the sign-in modal. With no `minutes` on a free bay
 * the server answers with the durations to offer (`step: 'duration'`).
 * `step: 'waived'` means the server could not be reached and play goes ahead.
 */
export async function sessionSignIn(phone: string, minutes?: number | null): Promise<SignInResult | { step: 'waived' }> {
  const reason = state.signin?.reason ?? 'play';
  // They are at the keypad: give them the full time again.
  if (signInSince) signInDeadline = Date.now() + PLAY_SIGNIN_MS;
  // A sign-out still on its way has to land first, or it would end the session this creates.
  await flushSignOut();
  let r: SignInResult;
  try {
    r = await api.sessionSignIn(phone, minutes ?? null);
  } catch (e) {
    if (reason === 'play' && signInUnavailable(e)) {
      signInWaived = true;
      log.warn('[session] sign-in is unavailable; letting this session play without one:', e instanceof Error ? e.message.slice(0, 200) : e);
      evaluate();
      publish();
      return { step: 'waived' };
    }
    const locked = state.overlay.mode === 'signin' ? state.overlay.booking : null;
    if (reason === 'lock' && locked && serverDown(e)) {
      provisional = { bookingId: locked.id, phone };
      unlockedHere.add(locked.id);
      signInWaived = true;
      log.warn(`[session] the server cannot be reached; reservation ${locked.id} is unlocked for now and the number will be checked when it answers:`, e instanceof Error ? e.message.slice(0, 200) : e);
      evaluate();
      publish();
      return { step: 'waived' };
    }
    if (signInSince) signInDeadline = Date.now() + PLAY_SIGNIN_MS;
    throw e;
  }
  if (signInSince) signInDeadline = Date.now() + PLAY_SIGNIN_MS;
  if (r.step !== 'ready') return r;

  log.info(`[session] ${r.session.firstName} ${r.session.lastInitial}. signed in (${r.session.kind}${r.created ? ', bay reserved from now' : ''}${r.booking ? `, reservation ${r.booking.id}` : ''})`);
  sessionOverride = { value: { ...r.session, guestFeeCents: r.players?.guestFeeCents }, at: Date.now() };
  pendingSignOut = null;
  sessionEndReported = false;
  if (r.booking) unlockedHere.add(r.booking.id);
  players.resetForSession();
  summary = { reason, result: r, until: Date.now() + SUMMARY_MS };
  evaluate();
  publish();
  schedulePoll(500); // schedule, countdown and the allowance now come from the server
  return r;
}

/** "Cancel" on the Play sign-in: nobody signed in, so GSPro closes again. */
export async function sessionCancel(): Promise<{ ok: true }> {
  if (state.signin?.reason !== 'play' || state.signin.stage !== 'phone') return { ok: true };
  await closeToHome('sign-in cancelled');
  return { ok: true };
}

/**
 * "Start playing" on the summary shown after sign-in. Where the server asked
 * for them, the three questions about the bay come next; GSPro (started by the
 * caller when it is not running) loads behind them.
 */
export function sessionDone(): { ok: true } {
  if (summary?.result.bayCheck) bayCheck = { reason: summary.reason, result: summary.result, until: Date.now() + BAY_CHECK_MS };
  summary = null;
  evaluate();
  publish();
  return { ok: true };
}

/**
 * The three questions were answered. The modal closes straight away: sending
 * the answers never keeps anyone from playing, and is tried again a few times
 * if the server does not answer.
 */
export function bayCheckSubmit(answers: api.BayCheckAnswers): { ok: true } {
  const sessionId = bayCheck?.result.session.id ?? currentSession()?.id ?? null;
  bayCheck = null;
  evaluate();
  publish();
  const problems = [!answers.clean && 'not clean', answers.leftBehind && 'something left behind', !answers.workingOrder && 'not working'].filter(Boolean);
  log.info(`[bay-check] answered: ${problems.length ? problems.join(', ') : 'all good'}`);
  void sendBayCheck(answers, sessionId, 1);
  return { ok: true };
}

const BAY_CHECK_TRIES = 4;
async function sendBayCheck(answers: api.BayCheckAnswers, sessionId: string | null, attempt: number): Promise<void> {
  try {
    const r = await api.sessionBayCheck(answers);
    log.info(`[bay-check] sent (report ${r.id}${r.duplicate ? ', already answered for this reservation' : ''})`);
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 200) : String(e);
    // Refused (nobody signed in any more, a server that predates the questions): trying again cannot help.
    const again = serverDown(e) && attempt < BAY_CHECK_TRIES && !!sessionId && currentSession()?.id === sessionId;
    log.warn(`[bay-check] answers not sent (attempt ${attempt}${again ? ', will retry' : ''}): ${msg}`);
    if (again) setTimeout(() => void sendBayCheck(answers, sessionId, attempt + 1), 20_000);
  }
}

// ---------- More time actions (overlay) ----------

/** "Extend" on the five-minutes-left modal. The server decides again what can be added. */
export async function extendReservation(minutes: number) {
  const offer = state.extend;
  if (!offer) throw new Error('There is no reservation to extend right now.');
  try {
    const r = await api.sessionExtend(Math.floor(Number(minutes)));
    log.info(`[extend] reservation ${r.booking.id}: ${r.addedMinutes} min added, now ends ${r.booking.end}`);
    // The offer on screen is for the old end; the poll brings the new one.
    declinedExtension.add(extensionKey(offer));
    extended = { bookingId: r.booking.id, end: r.booking.end, until: Date.now() + EXTENDED_VISIBLE_MS };
    evaluate();
    publish();
    schedulePoll(250);
    return r;
  } catch (e) {
    log.warn('[extend] not extended:', e instanceof Error ? e.message.slice(0, 200) : e);
    // What can be added may have changed (someone reserved the bay): fetch the offer again.
    schedulePoll(250);
    throw e;
  }
}

/**
 * "No thanks", or closing the "you're extended" note.
 *
 * Only "No thanks" declines anything. The note carries the reservation's NEW
 * end, and up to 1.5.11 closing it ("Back to the game") marked that end as
 * declined too, so nobody who pressed it was asked again five minutes before
 * their added time ran out (27 Dec 2026: 188 extensions in 14 days, not one
 * reservation extended twice).
 */
export function extendDismiss(): { ok: true } {
  if (state.extend && !state.extend.extendedTo) declinedExtension.add(extensionKey(state.extend));
  extended = null;
  evaluate();
  publish();
  return { ok: true };
}

function applyPlayers(p: api.SessionPlayers | null) {
  const bookingId = currentSession()?.bookingId ?? null;
  if (bookingId) players.noteAllowance(bookingId, p);
  if (summary) summary = { ...summary, result: { ...summary.result, players: p ?? summary.result.players }, until: Date.now() + SUMMARY_MS };
  evaluate();
  publish();
  schedulePoll(500);
}

/** Another member's phone number: their own allowance is added to this bay. */
export async function sessionAddMember(phone: string) {
  if (summary) summary.until = Date.now() + SUMMARY_MS;
  const r = await api.sessionAddMember(phone);
  log.info(`[session] added member ${r.added.firstName} ${r.added.lastInitial}.; allowed now ${r.players?.allowedPlayers ?? 'unlimited'}`);
  applyPlayers(r.players);
  return r;
}

/** `count` more guests, billed to the signed-in member at the guest fee each. */
export async function sessionAddGuest(count = 1) {
  if (summary) summary.until = Date.now() + SUMMARY_MS;
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const r = await api.sessionAddGuest(n);
  log.info(`[session] ${n} guest(s) added for $${(r.feeCents / 100).toFixed(2)} (invoice ${r.invoiceId}, ${r.charged ? 'card charged' : 'left on the account'}); allowed now ${r.players?.allowedPlayers ?? 'unlimited'}`);
  applyPlayers(r.players);
  return r;
}

// ---------- IDRA tools (maintenance mode) ----------

let maintenance: Maintenance = null;

export function getMaintenance() {
  return maintenance;
}

/** Admin opened calibration / updates: hide home until they return. */
export function beginMaintenance(m: NonNullable<Maintenance>) {
  maintenance = m;
  homeForced = false;
  log.info(`[tools] maintenance: ${m.tool} via ${m.exe}`);
  publish();
}

export function endMaintenance() {
  if (!maintenance) return;
  log.info(`[tools] maintenance over (${maintenance.tool})`);
  maintenance = null;
  publish();
}

let launcherWasRunning = false;
/** A GSPro process was seen during the current session (Play can also fail before one ever appears). */
let gsproWasUp = false;

/** GSPro starting or going away is what opens and closes a signed-in session. */
function onLauncher() {
  const l = getLauncherState();
  if (l.running && !launcherWasRunning) {
    sessionEndReported = false;
    signInWaived = false;
    signInSince = 0;
    gsproWasUp = false;
  }
  if (l.running && l.gsproPid) gsproWasUp = true;
  if (!l.running && launcherWasRunning) {
    // GSPro was closed from inside the game, or crashed: that is the end of the
    // visit. A Play that never produced a GSPro leaves the member signed in.
    if (gsproWasUp && !sessionEndReported) {
      log.info('[session] GSPro closed; signing out');
      endServerSession('GSPRO_EXIT');
    }
    sessionEndReported = false;
    signInWaived = false;
    signInSince = 0;
    // They have left: do not sign them in later on a number entered during an outage.
    if (gsproWasUp) provisional = null;
    gsproWasUp = false;
  }
  launcherWasRunning = l.running;
  evaluate();
  publish();
}

export function start() {
  launcherWasRunning = getLauncherState().running;
  onLauncherChange(onLauncher);
  screenWatch.onScreenChange(() => {
    evaluate();
    publish();
  });
  if (!tickTimer) tickTimer = setInterval(evaluate, 1000);
  schedulePoll(0);
}

export function stop() {
  if (pollTimer) clearTimeout(pollTimer);
  if (tickTimer) clearInterval(tickTimer);
  pollTimer = tickTimer = null;
}

function schedulePoll(ms: number) {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(pollNow, ms);
}

let nodeIdProbeDone = false;

export async function pollNow() {
  if (polling) return;
  polling = true;
  try {
    if (!isRegistered()) {
      state = { ...state, status: null, overlay: { mode: userMode, booking: null, deadline: null }, signin: null, extend: null, session: null, countdown: null };
      publish();
      return;
    }
    let s = getSettings();
    // Agent installed outside the kiosk (setup script, IT) — pick up its node id so the
    // heartbeat reports it and the admin Troubleshoot page can deep-link to this PC.
    if (!s.remoteNodeId && agentInstalled() && !nodeIdProbeDone) {
      nodeIdProbeDone = true;
      const id = await readNodeId();
      if (id) {
        updateSettings({ remoteNodeId: id });
        s = getSettings();
      }
    }
    // A sign-out that did not get through goes first, so this poll already reflects it.
    if (pendingSignOut) await flushSignOut();
    const pollStartedAt = Date.now();
    const res = await getStatus({ nodeId: s.remoteNodeId, playing: getLauncherState().running });
    const offset = new Date(res.serverNow).getTime() - Date.now();
    rememberRemoteInfo(res.remote);
    // This answer is newer than what the kiosk remembered about its own sign-in / sign-out.
    if (sessionOverride && sessionOverride.at < pollStartedAt) sessionOverride = null;
    if (bayEnabledHere) {
      if (bayEnabledHere < pollStartedAt) bayEnabledHere = 0;
      else res.bay.disabled = false;
    }
    for (const id of unlockedHere) {
      const b = res.currentBooking?.id === id ? res.currentBooking : res.nextBooking?.id === id ? res.nextBooking : null;
      if (!b || b.checkedInAt) unlockedHere.delete(id);
    }
    if (provisional) setTimeout(() => void verifyProvisional(), 0);

    // Keep the local copy of bay details fresh (admin may rename the bay from the web).
    const patch: Partial<KioskSettings> = {};
    if (res.bay.id && res.bay.id !== s.bayId) patch.bayId = res.bay.id;
    if (res.bay.name !== s.bayName) patch.bayName = res.bay.name;
    if (res.bay.launchMonitor !== s.launchMonitor) patch.launchMonitor = res.bay.launchMonitor;
    if (res.location.name !== s.locationName) patch.locationName = res.location.name;
    if (res.location.slug !== s.locationSlug) patch.locationSlug = res.location.slug;
    if (Object.keys(patch).length) updateSettings(patch);

    const cameOnline = !state.online || !!state.lastError;
    // The home screen is a different screen on a disabled bay ("Out of Order").
    const bayToggled = !!state.status && state.status.bay.disabled !== res.bay.disabled;
    if (bayToggled) log.info(`[poller] this bay is now ${res.bay.disabled ? 'disabled: the home screen says Out of Order' : 'enabled'}`);
    state = { ...state, online: true, lastError: null, lastPollAt: new Date().toISOString(), serverOffsetMs: offset, status: res };
    evaluate();
    // evaluate() only publishes when the overlay/countdown changed; on a quiet bay
    // the first successful poll changes neither, which left "Offline" on screen.
    if (cameOnline || bayToggled) publish();
  } catch (e) {
    const err = e as { status?: number; message?: string };
    if (err.status === 404) {
      // Registration was removed server-side (admin reassigned the bay). Fall back to setup.
      log.warn('[poller] device no longer registered');
      updateSettings({ locationId: null, bayNumber: null, bayId: null, setupCompletedAt: null });
      sessionOverride = null;
      pendingSignOut = null;
      summary = null;
      bayCheck = null;
      extended = null;
      state = { ...state, status: null, overlay: { mode: 'none', booking: null, deadline: null }, signin: null, extend: null, session: null, countdown: null, lastError: 'This computer is no longer assigned to a bay.' };
      publish();
    } else {
      state = { ...state, online: false, lastError: err.message ?? 'Network error' };
      publish();
    }
  } finally {
    polling = false;
    const active = state.overlay.mode === 'signin' || state.overlay.mode === 'upcoming';
    schedulePoll(active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
  }
}

/** Re-derive overlay + countdown from status and server time. Runs every second. */
function evaluate() {
  const st = state.status;
  const launcher = getLauncherState();
  const session = currentSession();
  let overlay: KioskState['overlay'] = { mode: userMode, booking: null, deadline: null };
  let countdown: KioskState['countdown'] = null;
  let signin: SignInPrompt | null = null;
  let extend: ExtendPrompt | null = null;

  // Just signed in: who they are and how many may play, until they press Start.
  if (summary && (Date.now() >= summary.until || session?.id !== summary.result.session.id)) summary = null;
  // Then the questions about the bay, until they are answered (or nobody answers them).
  if (bayCheck && (Date.now() >= bayCheck.until || session?.id !== bayCheck.result.session.id)) bayCheck = null;
  if (extended && (Date.now() >= extended.until || session?.bookingId !== extended.bookingId)) extended = null;

  if (st && st.location.bayAppEnabled && !st.bay.disabled) {
    const now = serverNow();
    const cur = st.currentBooking;
    const next = st.nextBooking;
    const unlocked = (b: Booking) => !!b.checkedInAt || unlockedHere.has(b.id);

    if (cur && !unlocked(cur)) {
      const deadline = new Date(cur.start).getTime() + st.location.bayAppUnlockMinutes * 60_000;
      if (now >= deadline) {
        if (!dismissedUnlock.has(cur.id)) {
          dismissedUnlock.add(cur.id);
          log.info(`[poller] unlock window passed for ${cur.id}${lockOffered.has(cur.id) ? '' : ' (the lock was never shown for it, so it is left alone)'}`);
        }
        // A no-show is a reservation the lock was shown for and nobody signed in to. One that was
        // already past its window when this kiosk started (an update or a restart part-way through),
        // or when the locks were switched on, may have its holder playing: it is never cancelled.
        if (lockOffered.has(cur.id) && !cancelRequested.has(cur.id)) {
          cancelRequested.add(cur.id);
          // Server enforces every rule (opt-in flag, timing, device match). This is a request, not a command.
          cancelTimeout(cur.id)
            .then((r) => log.info(`[poller] cancel-timeout ${cur.id} → ${JSON.stringify(r)}`))
            .catch((err) => log.warn('[poller] cancel-timeout failed', err?.message));
        }
      } else if (!dismissedUnlock.has(cur.id)) {
        // The reservation has started: the screen locks until its holder signs
        // in. A round on screen stays open behind the lock.
        lockOffered.add(cur.id);
        overlay = { mode: 'signin', booking: cur, deadline: new Date(deadline).toISOString() };
        signin = { reason: 'lock', stage: 'phone', result: null };
        countdown = { label: 'Sign in by', until: new Date(deadline).toISOString() };
      }
    }

    // The heads-up is for whoever is on the bay now, not for the member whose
    // reservation it is (they may have signed in a few minutes early).
    if (overlay.mode !== 'signin' && next && !unlocked(next) && next.id !== session?.bookingId) {
      if (!acceptedUpcoming.has(next.id)) {
        overlay = { mode: 'upcoming', booking: next, deadline: next.start };
      }
    }
  }

  // The strip and the home screen count down to the next reservation on this
  // bay. There is no timer on the member's own reservation: when it ends and
  // nobody is booked behind them they stay signed in and play on, and the next
  // reservation's heads-up and lock are what end their time.
  if (!countdown && st && !st.bay.disabled) {
    // A server older than kiosk 1.5 only reports the next reservation inside the warning window.
    const upcoming = st.nextReservation !== undefined ? st.nextReservation : st.nextBooking;
    if (upcoming && upcoming.id !== session?.bookingId) countdown = { label: 'Next reservation', until: upcoming.start };
  }

  if (summary && overlay.mode !== 'signin') {
    signInSince = 0;
    overlay = { mode: 'signin', booking: summary.result.booking, deadline: null };
    signin = { reason: summary.reason, stage: 'summary', result: summary.result };
  } else if (bayCheck && overlay.mode !== 'signin') {
    signInSince = 0;
    overlay = { mode: 'signin', booking: bayCheck.result.booking, deadline: null };
    signin = { reason: bayCheck.reason, stage: 'check', result: bayCheck.result };
  } else if (overlay.mode !== 'signin' && signInRequired(st, launcher, session)) {
    // GSPro is up (or starting) and nobody is signed in. It closes again if nobody does.
    if (!signInSince) {
      signInSince = Date.now();
      signInDeadline = signInSince + PLAY_SIGNIN_MS;
      log.info('[session] GSPro is running with nobody signed in; asking for a phone number');
    }
    if (Date.now() >= signInDeadline) {
      signInSince = 0;
      // closeToHome() re-evaluates and publishes before it returns here.
      void closeToHome('nobody signed in');
      if (overlay.mode !== 'upcoming') overlay = { mode: 'none', booking: null, deadline: null };
    } else {
      overlay = { mode: 'signin', booking: null, deadline: new Date(Math.round((signInDeadline + state.serverOffsetMs) / 1000) * 1000).toISOString() };
      signin = { reason: 'play', stage: 'phone', result: null };
    }
  } else {
    signInSince = 0;
  }

  // Five minutes left on the reservation being played, and room after it:
  // would they like more time? Below the sign-in and next-reservation modals,
  // above help/schedule. Only while GSPro is up: nobody is asked on the home screen.
  const offer = st?.extension ?? null;
  if (overlay.mode !== 'signin' && overlay.mode !== 'upcoming' && session?.bookingId) {
    const now = serverNow();
    if (extended) {
      // Just added: say until when.
      extend = { bookingId: extended.bookingId, end: extended.end, options: [], next: null, extendedTo: extended.end };
    } else if (
      offer &&
      offer.options.length > 0 &&
      offer.bookingId === session.bookingId &&
      launcher.running &&
      now >= new Date(offer.promptAt).getTime() &&
      now < new Date(offer.end).getTime() &&
      !declinedExtension.has(extensionKey(offer))
    ) {
      extend = { bookingId: offer.bookingId, end: offer.end, options: offer.options, next: offer.next, extendedTo: null };
    }
    if (extend) overlay = { mode: 'extend', booking: null, deadline: extend.end };
  }

  // Too many players in GSPro for the reservation being played: blocks until
  // resolved. Sits above help/schedule/export but below the sign-in modal.
  // Admins and members on a plan with no guest limit are never counted.
  let counted: Pick<Booking, 'id' | 'players'> | null = st?.currentBooking ?? null;
  if (session?.unlimitedGuests) counted = null;
  else if (session?.bookingId && session.bookingId !== counted?.id) counted = session.players ? { id: session.bookingId, players: session.players } : null;
  const alert = overlay.mode === 'signin' ? null : players.evaluatePlayers(counted, screenWatch.getScreen());
  const playersState = players.getPlayersState(alert);
  if (alert || (playersState.done && overlay.mode !== 'signin')) overlay = { mode: 'players', booking: st?.currentBooking ?? null, deadline: null };

  // Inactivity warning wins over everything: it is the last thing the player
  // can still react to before GSPro is closed. It never counts down while a
  // reservation prompt is covering GSPro (see promptBlockedAt): the sign-in
  // modals close GSPro on their own clocks.
  const idle = evaluateIdle(overlay.mode === 'signin' || overlay.mode === 'upcoming' || overlay.mode === 'players');
  if (idle) overlay = idle;

  // Maintenance restart countdown beats everything (the PC is going down).
  if (restartAt) {
    // Windows should have taken us down by the deadline. If we are still here
    // well past it, the restart was aborted (shutdown /a from outside, or
    // blocked by a policy) — drop the notice rather than leave it stuck.
    if (Date.now() > new Date(restartAt).getTime() + RESTART_GRACE_MS) {
      log.error(`[restart] still running ${RESTART_GRACE_MS / 1000}s after the deadline — restart was aborted or blocked; clearing the notice`);
      restartAt = null;
    } else {
      overlay = { mode: 'restart', booking: null, deadline: restartAt };
    }
  }

  if (overlay.mode !== 'signin') signin = null;
  if (overlay.mode !== 'extend') extend = null;

  const changed =
    overlay.mode !== state.overlay.mode ||
    overlay.booking?.id !== state.overlay.booking?.id ||
    overlay.deadline !== state.overlay.deadline ||
    countdown?.until !== state.countdown?.until ||
    countdown?.label !== state.countdown?.label ||
    JSON.stringify(signin) !== JSON.stringify(state.signin) ||
    JSON.stringify(extend) !== JSON.stringify(state.extend) ||
    JSON.stringify(session) !== JSON.stringify(state.session) ||
    JSON.stringify(playersState) !== JSON.stringify(state.players);

  // Only on a real change. This used to publish every second until the first
  // successful server poll (`|| !state.lastPollAt`), i.e. for as long as a bay
  // was offline; each publish re-applies the windows, which made it the fastest
  // way the in-game strip got walked across the screen (see windows.toolbarTarget).
  if (changed || !evaluatedOnce) {
    evaluatedOnce = true;
    state = { ...state, overlay, signin, extend, session, countdown, players: playersState };
    publish();
  }
}
let evaluatedOnce = false;

// ---------- Too-many-players actions ----------

/** "System Mistake" (all players are authorized): play goes on and the admin console gets an alert, with its screenshot, to review. */
export async function playersAuthorize() {
  const alert = state.players.alert;
  if (!alert) throw new Error('Nothing to authorize');
  const r = await players.authorize(alert);
  evaluate();
  publish();
  return r;
}

/** Another member's phone number, from the too-many-players modal. */
export async function playersAddMember(phone: string): Promise<{ added: { firstName: string; lastInitial: string } | null; allowedPlayers: number | null }> {
  if (currentSession()?.bookingId) {
    const r = await sessionAddMember(phone);
    return { added: r.added, allowedPlayers: r.players?.allowedPlayers ?? null };
  }
  // Nobody is signed in (sign-in at Play is switched off): add them to the reservation directly.
  const bookingId = state.players.alert?.bookingId ?? state.status?.currentBooking?.id;
  if (!bookingId) throw new Error('No reservation on this bay');
  const r = await players.addMemberWithoutSession(bookingId, phone);
  evaluate();
  publish();
  schedulePoll(500); // pick up the server-side allowance too
  return r;
}

/**
 * "Add N additional guests", from the too-many-players modal: every player who
 * is not covered, at the guest fee each. The count is the one on screen now,
 * never more than the modal showed a price for.
 */
export async function playersAddGuest(count = 1) {
  const shown = state.players.alert?.extraGuests ?? 1;
  const n = Math.max(1, Math.min(Math.floor(Number(count) || 1), shown));
  const r = await sessionAddGuest(n);
  return { feeCents: r.feeCents, count: n, charged: r.charged, allowedPlayers: r.players?.allowedPlayers ?? null };
}

export function playersSnooze() {
  players.snooze();
  evaluate();
  publish();
}

export function playersDismiss() {
  players.dismissDone();
  evaluate();
  publish();
}

// ---------- Actions from renderer ----------

export function acceptUpcoming(bookingId: string) {
  acceptedUpcoming.add(bookingId);
  evaluate();
  publish();
}

export function dismissUnlock(bookingId: string) {
  // Staff-only escape hatch (not exposed to players); the server still owns cancellation.
  dismissedUnlock.add(bookingId);
  evaluate();
  publish();
}

export function setUserMode(mode: UserMode) {
  userMode = mode;
  evaluate();
  publish();
}

export function forcePublish() {
  publish();
}

/** An admin just enabled this bay from its Out of Order screen: the home screen is back before the next poll says so. */
export function bayEnabled() {
  bayEnabledHere = Date.now();
  if (state.status?.bay.disabled) state = { ...state, status: { ...state.status, bay: { ...state.status.bay, disabled: false } } };
  log.info('[poller] this bay was enabled on this kiosk');
  evaluate();
  publish();
  schedulePoll(250);
}

/**
 * Play was just pressed. The launcher does not announce a session it is still
 * starting, so pick it up here: the sign-in modal appears with the tap rather
 * than on the next one-second tick.
 */
export function refresh() {
  onLauncher();
}
