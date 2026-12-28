import { app, nativeImage } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import log from 'electron-log';
import { classify, RoundTracker, type OcrLine, type ScreenKind } from './player-count';

export { classify };
export type { OcrLine, ScreenKind };

/**
 * Reads GSPro's screen.
 *
 * GSPro (Unity) exposes no API for "which screen is showing" or "how many
 * players are in this round", so the kiosk OCRs the display with the Windows
 * built-in OCR engine (resources/screen-ocr.ps1, a persistent PowerShell worker)
 * and pattern-matches the text GSPro 3.x draws:
 *
 *   setup  "ROUND SETTINGS" header; each occupied player slot has a
 *          "Change/Select Team / Color" row, an unfilled one reads "Empty Slot".
 *   round  hole card top-right ("PAR 3"), player list top-left with one
 *          "<n> yds" row per player (current player large, the rest compact).
 *   range  "DRIVING RANGE DISTANCE" + the data tiles ("SIDE SPIN", "BACK SPIN").
 *
 * What is on screen, and how many players a round has, is worked out in
 * player-count.ts (no Electron in it, so it is unit-tested). This file runs the
 * OCR worker, paces the scans, and keeps the screenshot an alert is sent with.
 *
 * A scan takes ~200-400 ms on a laptop. Scans are skipped while the kiosk's own
 * overlay is up (it would read our modal, not GSPro).
 */

export interface GsproScreen {
  kind: ScreenKind;
  /**
   * Round: the players in the top-left list, null until the round's count has
   * settled (see player-count.ts). Setup: filled player slots, for the Settings
   * test only. Null everywhere else.
   */
  playerCount: number | null;
  /** A number for the round being played (0 for none); every new round gets a new one. It is kept while the HUD is briefly off screen. */
  roundId: number;
  at: string | null;
  /** The OCR worker could not be started (missing OCR language pack, policy, …). */
  unavailable: boolean;
}

/**
 * The picture the player count of an alert was read from: taken the moment the
 * kiosk decides a round has too many players, before the modal covers GSPro,
 * and sent to the admin console with the alert.
 */
export interface ScreenEvidence {
  roundId: number;
  /** When the picture was taken (ISO) */
  at: string;
  /** Screen size in pixels; `rows` are in these units */
  w: number;
  h: number;
  /** Players read in this very picture (null: the list was not readable in it) */
  playerCount: number | null;
  /** The rows of the player list that were counted */
  rows: OcrLine[];
  image: { mime: 'image/jpeg' | 'image/png'; base64: string } | null;
  /** Why there is no picture, when there is none */
  error?: string;
}
interface ScanResult {
  ok: boolean;
  w?: number;
  h?: number;
  ms?: number;
  lines?: OcrLine[];
  /** base64 of the screen shrunk to THUMB_W x THUMB_H, raw 24-bit BGR rows (scan / look) */
  thumb?: string;
  /** base64 PNG, only for the `capture` and `card` commands */
  png?: string;
  /** `card` only: what the second read of the scorecard's rows found */
  rows?: CardRows;
  error?: string;
}
/**
 * The worker's second read of GSPro's scorecard table (screen-ocr.ps1, "Scorecard rows").
 * `plain` is how many lines the ordinary full-screen read gave; `rows` has one entry per
 * table row it went over again (how many numbers the row shows, how many it settled, in
 * how many tries, and `cells`: how many scores it had to read again from the middle of
 * their cell, which is where a score with a circle or a box round it is); a row whose name
 * was not read is "?"; `skipped` says why it did not run.
 */
export interface CardRows {
  plain?: number;
  skipped?: string;
  rows?: { row: string; numbers: number; read: number; tries: number; cells?: number }[];
}

const SCAN_INTERVAL_MS = 2500;
/** Mid-round and within the allowance: nothing to catch until they leave the round. */
const SCAN_INTERVAL_RELAXED_MS = 30_000;
/** While OCR is relaxed the screen is still glanced at this often (no OCR) to notice shots. */
const LOOK_INTERVAL_MS = 5000;
const SCAN_TIMEOUT_MS = 8000;
/** capture = scan + PNG encode + a few MB of base64 over stdout */
const CAPTURE_TIMEOUT_MS = 20_000;
/** A reading must repeat this many times before it is published (dropdowns, transitions). */
const STABLE_SCANS = 2;

/** Tries at a picture that shows the count the alert is about. */
const EVIDENCE_TRIES = 3;
const EVIDENCE_RETRY_MS = 1200;
/** The picture is shrunk to this width and sent as a JPEG (a full-size PNG of a 3D scene is several MB). */
const EVIDENCE_WIDTH = 1280;
const EVIDENCE_JPEG_QUALITY = 72;
/** A PNG is sent as it is only when the JPEG could not be made and it is no bigger than this (base64 chars). */
const EVIDENCE_PNG_MAX = 1_200_000;

let current: GsproScreen = { kind: 'unknown', playerCount: null, roundId: 0, at: null, unavailable: false };
const round = new RoundTracker();
let evidence: ScreenEvidence | null = null;
let evidenceInFlight = false;
const listeners = new Set<(s: GsproScreen) => void>();

let worker: ChildProcessWithoutNullStreams | null = null;
let workerReady = false;
let pending: { resolve: (r: ScanResult) => void; timer: NodeJS.Timeout } | null = null;
let timer: NodeJS.Timeout | null = null;
let active = false;
let shouldSkip: () => boolean = () => false;
let isRelaxed: () => boolean = () => false;
let candidate: { kind: ScreenKind; playerCount: number | null; seen: number } | null = null;
let failures = 0;

export function getScreen(): GsproScreen {
  return current;
}

export function onScreenChange(cb: (s: GsproScreen) => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function scriptPath(): string {
  const packaged = path.join(process.resourcesPath, 'screen-ocr.ps1');
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  const dev = path.join(__dirname, '..', '..', 'resources', 'screen-ocr.ps1');
  return fs.existsSync(dev) ? dev : packaged;
}

function startWorker(): Promise<boolean> {
  if (worker) return Promise.resolve(workerReady);
  return new Promise((resolve) => {
    const script = scriptPath();
    if (!fs.existsSync(script)) {
      log.error(`[screen] OCR worker script missing: ${script}`);
      markUnavailable();
      return resolve(false);
    }
    let settled = false;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    worker = child;
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      let msg: ScanResult & { ready?: boolean };
      try {
        msg = JSON.parse(line);
      } catch {
        // Windows PowerShell's ConvertTo-Json leaves raw control characters in
        // strings; strip them and try once more before giving up on the line.
        try {
          // eslint-disable-next-line no-control-regex
          msg = JSON.parse(line.replace(/[\x00-\x1f\x7f]/g, ''));
        } catch {
          log.warn(`[screen] unparsable worker line (${line.length} chars)`);
          if (pending) {
            clearTimeout(pending.timer);
            const p = pending;
            pending = null;
            p.resolve({ ok: false, error: 'bad worker output' });
          }
          return;
        }
      }
      if (msg.ready) {
        workerReady = true;
        if (!settled) {
          settled = true;
          resolve(true);
        }
        return;
      }
      if (pending) {
        clearTimeout(pending.timer);
        const p = pending;
        pending = null;
        p.resolve(msg);
      }
    });
    child.stderr.on('data', (d) => log.warn(`[screen] worker: ${String(d).trim().slice(0, 300)}`));
    child.on('exit', (code) => {
      log.warn(`[screen] OCR worker exited (${code})`);
      worker = null;
      workerReady = false;
      if (pending) {
        clearTimeout(pending.timer);
        const p = pending;
        pending = null;
        p.resolve({ ok: false, error: 'worker exited' });
      }
      if (!settled) {
        settled = true;
        if (code !== 0) markUnavailable();
        resolve(false);
      }
    });
    child.on('error', (err) => {
      log.error('[screen] cannot start OCR worker', err.message);
      worker = null;
      if (!settled) {
        settled = true;
        markUnavailable();
        resolve(false);
      }
    });
  });
}

function stopWorker() {
  const w = worker;
  worker = null;
  workerReady = false;
  if (!w) return;
  try {
    w.stdin.write('quit\n');
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      if (w.exitCode === null) w.kill();
    } catch {
      /* ignore */
    }
  }, 1500);
}

function markUnavailable() {
  if (!current.unavailable) {
    current = { ...current, unavailable: true };
    emit();
  }
}

function emit() {
  for (const cb of listeners) {
    try {
      cb(current);
    } catch (e) {
      log.warn('[screen] listener failed', (e as Error).message);
    }
  }
}

function scan(): Promise<ScanResult> {
  return command('scan', SCAN_TIMEOUT_MS);
}

function command(cmd: 'scan' | 'capture' | 'look' | 'card', timeoutMs: number): Promise<ScanResult> {
  if (!worker || !workerReady) return Promise.resolve({ ok: false, error: 'worker not ready' });
  if (pending) return Promise.resolve({ ok: false, error: 'scan in progress' });
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      if (pending) {
        pending = null;
        resolve({ ok: false, error: 'timeout' });
        // A hung worker is useless; restart it on the next tick.
        stopWorker();
      }
    }, timeoutMs);
    pending = { resolve, timer: t };
    try {
      worker!.stdin.write(`${cmd}\n`);
    } catch (e) {
      clearTimeout(t);
      pending = null;
      resolve({ ok: false, error: (e as Error).message });
    }
  });
}

// ---------- Play detection ----------
//
// The inactivity close used to look at mouse/keyboard input only. A group can
// play for a long time without touching either (the launch monitor delivers
// every shot), and the kiosk then closed GSPro on people in the middle of a
// round, again and again.
//
// So the screen itself is watched for play, two ways:
//
//  1. View change. Consecutive thumbnails (a few seconds apart) are compared
//     cell by cell. Sitting on a tee or the range the picture is almost
//     perfectly still (measured 7 Dec 2026, GSPro 3.1.6.20: under 0.1 % of
//     cells move, from swaying leaves); a shot swings the camera after the
//     ball and then to the next lie, changing most of the picture.
//  2. Numbers on the range. The range camera does not move, but every shot
//     rewrites the data tiles, so a change in the digits GSPro shows counts.
//
// Both count only while GSPro is in a round or on the range. The main menu
// plays a course flyover forever and must never look like someone playing.

const THUMB_W = 96;
const THUMB_H = 54;
/** The kiosk's own strip (and its ticking countdown) lives in the right-hand tenth; ignore it. */
const THUMB_COLS = Math.floor(THUMB_W * 0.9);
/** A cell "moved" when its brightness changed by more than this (0-255). */
const CELL_DELTA = 12;
/** Play = at least this share of the cells moved between two looks. Idle scenes measure < 0.001, shots > 0.5. */
const PLAY_FRACTION = 0.02;
/** Looks further apart than this are not compared (a modal was up in between, the worker restarted, ...). */
const THUMB_MAX_GAP_MS = 20_000;
/** A round/range reading stays good this long after the HUD was last recognised (ball in flight hides it). */
const PLAY_CONTEXT_MS = 90_000;

let prevThumb: { gray: Uint8Array; at: number } | null = null;
let lastPlayAt = 0;
let playContextAt = 0;
/** Digits on the range: the last reading seen twice running, and the one waiting for its second sighting. */
let digitsConfirmed: string | null = null;
let digitsCandidate: string | null = null;
let playSignals = 0;
let playLoggedAt = 0;

/** When play was last seen on GSPro's screen (ms since epoch), 0 if never this session. */
export function getLastPlayAt(): number {
  return lastPlayAt;
}

function resetPlayBaseline() {
  prevThumb = null;
  digitsConfirmed = null;
  digitsCandidate = null;
}

function inPlayContext(now: number): boolean {
  return current.kind === 'round' || current.kind === 'range' || now - playContextAt < PLAY_CONTEXT_MS;
}

function notePlay(now: number, what: string) {
  lastPlayAt = now;
  playSignals++;
  // One line every few minutes is enough to show, after the fact, why a bay stayed open.
  if (now - playLoggedAt >= 5 * 60_000) {
    log.info(`[play] play seen on screen (${what}; ${playSignals} signal${playSignals === 1 ? '' : 's'} since the last note)`);
    playLoggedAt = now;
    playSignals = 0;
  }
}

function decodeThumb(b64: string | undefined): Uint8Array | null {
  if (!b64) return null;
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== THUMB_W * THUMB_H * 3) return null;
  const gray = new Uint8Array(THUMB_W * THUMB_H);
  for (let i = 0, p = 0; i < gray.length; i++, p += 3) gray[i] = (raw[p] * 29 + raw[p + 1] * 150 + raw[p + 2] * 77) >> 8; // B, G, R
  return gray;
}

/** Share of (unmasked) cells whose brightness moved by more than CELL_DELTA. */
export function thumbChange(a: Uint8Array, b: Uint8Array): number {
  let moved = 0;
  for (let y = 0; y < THUMB_H; y++) {
    const row = y * THUMB_W;
    for (let x = 0; x < THUMB_COLS; x++) if (Math.abs(a[row + x] - b[row + x]) > CELL_DELTA) moved++;
  }
  return moved / (THUMB_COLS * THUMB_H);
}

function lookForViewChange(r: ScanResult, now: number) {
  const gray = decodeThumb(r.thumb);
  if (!gray) {
    prevThumb = null;
    return;
  }
  const prev = prevThumb;
  prevThumb = { gray, at: now };
  if (!prev || now - prev.at > THUMB_MAX_GAP_MS || !inPlayContext(now)) return;
  const change = thumbChange(prev.gray, gray);
  if (change >= PLAY_FRACTION) notePlay(now, `view changed ${Math.round(change * 100)}%`);
}

/** The digits GSPro is showing, left of the kiosk strip, as one order-independent string. */
export function digitSignature(lines: OcrLine[], w: number): string {
  return lines
    .filter((l) => l.x + l.w < w * 0.9)
    .map((l) => l.text.replace(/\D+/g, ' ').trim())
    .filter((t) => t.replace(/\s/g, '').length >= 2)
    .sort()
    .join('|');
}

/**
 * Range only. A reading must be seen twice running before it counts, and it is
 * compared with the previous such reading, so one misread scan (A, B, A) is
 * not mistaken for a shot.
 */
function lookForNewNumbers(kind: ScreenKind, lines: OcrLine[], w: number, now: number) {
  if (kind !== 'range') {
    digitsConfirmed = null;
    digitsCandidate = null;
    return;
  }
  const sig = digitSignature(lines, w);
  if (sig !== digitsCandidate) {
    digitsCandidate = sig;
    return;
  }
  if (digitsConfirmed !== null && sig !== digitsConfirmed) notePlay(now, 'range numbers changed');
  digitsConfirmed = sig;
}

// ---------- Loop ----------

let lastOcrAt = 0;

/**
 * Round under way and nothing for the host to enforce: OCR backs off, glances
 * continue. Not while the round's player count is still settling, and not once
 * a scan has shown another screen (the next one, 2.5 s later, confirms it: at
 * the relaxed pace a whole Round Settings screen could pass between two scans).
 */
function relaxedNow(): boolean {
  if (current.kind !== 'round' || !isRelaxed()) return false;
  if (round.settling(Date.now())) return false;
  return !candidate || candidate.kind === 'round';
}

async function tick() {
  if (!active) return;
  try {
    // The alert's screenshot is being taken; it uses the same worker.
    if (evidenceInFlight) return;
    if (shouldSkip()) {
      // One of our own modals covers GSPro; whatever is captured next must not
      // be compared with the picture from before it.
      resetPlayBaseline();
      return;
    }
    if (!worker) {
      const ok = await startWorker();
      if (!ok) {
        failures++;
        return;
      }
    }
    const ocrDue = !relaxedNow() || Date.now() - lastOcrAt >= SCAN_INTERVAL_RELAXED_MS;
    const r = ocrDue ? await scan() : await command('look', SCAN_TIMEOUT_MS);
    if (!r.ok || !r.w || !r.h || (ocrDue && !r.lines)) {
      failures++;
      prevThumb = null;
      if (failures === 3) log.warn(`[screen] scans failing: ${r.error ?? 'unknown'}`);
      return;
    }
    failures = 0;
    // The modal may have come up while the capture was in flight.
    if (shouldSkip()) {
      resetPlayBaseline();
      return;
    }
    const now = Date.now();
    if (ocrDue && r.lines) {
      lastOcrAt = now;
      const c = classify(r.lines, r.w, r.h);
      if (c.kind === 'round' || c.kind === 'range') playContextAt = now;
      // The round's own bookkeeping. One look at the menu or the Round Settings
      // screen ends a round (their headings are not read by mistake); a reading
      // of the player list goes to the round on screen, starting one if need be.
      if (c.kind === 'setup' || c.kind === 'menu') round.end();
      else if (c.kind === 'round') round.note(c.playerCount, now);
      // A round's readings differ from scan to scan while it settles; only the kind has to repeat.
      const same = !!candidate && candidate.kind === c.kind && (c.kind === 'round' || candidate.playerCount === c.playerCount);
      if (same && candidate) candidate.seen++;
      else candidate = { kind: c.kind, playerCount: c.playerCount, seen: 1 };
      if (candidate.seen >= STABLE_SCANS) {
        if (c.kind === 'range') round.end();
        const playerCount = c.kind === 'round' ? round.count : c.playerCount;
        // The round stays the same round while the HUD is off screen (a ball in flight reads as 'unknown').
        const roundId = round.roundId;
        if (current.kind !== c.kind || current.playerCount !== playerCount || current.roundId !== roundId) {
          current = { kind: c.kind, playerCount, roundId, at: new Date().toISOString(), unavailable: false };
          log.info(`[screen] ${c.kind}${playerCount != null ? ` players=${playerCount}` : c.kind === 'round' ? ' (player count settling)' : ''} (${r.ms} ms)`);
          emit();
        }
      }
      lookForNewNumbers(c.kind, r.lines, r.w, now);
    }
    lookForViewChange(r, now);
  } catch (e) {
    log.warn('[screen] tick failed', (e as Error).message);
  } finally {
    if (active) timer = setTimeout(tick, nextInterval());
  }
}

/**
 * Scan pace. Fast while the player is choosing/setting up (menu, round
 * settings, range, unknown) so a change is caught within seconds. Once a round
 * is under way and the host says it is fine (within the allowance, or not
 * enforced) there is nothing to read until they leave the round, so OCR backs
 * off to every 30 s; in between the screen is only glanced at (no OCR) to
 * notice shots. The next scan that shows the menu/setup screen speeds things
 * up again.
 */
function nextInterval(): number {
  return relaxedNow() ? LOOK_INTERVAL_MS : SCAN_INTERVAL_MS;
}

/**
 * Start watching while a GSPro session runs. `skip` returns true when a scan
 * would be pointless (our own overlay is covering the screen); `relaxed`
 * returns true when the current round needs no close attention.
 */
export function startWatching(skip: () => boolean, relaxed: () => boolean = () => false) {
  shouldSkip = skip;
  isRelaxed = relaxed;
  if (active) return;
  if (process.platform !== 'win32') return;
  active = true;
  failures = 0;
  candidate = null;
  resetPlaySession();
  log.info('[screen] watching GSPro screen');
  void tick();
}

function resetPlaySession() {
  resetPlayBaseline();
  lastPlayAt = 0;
  playContextAt = 0;
  playSignals = 0;
  playLoggedAt = 0;
  lastOcrAt = 0;
}

export function stopWatching() {
  if (!active) return;
  active = false;
  if (timer) clearTimeout(timer);
  timer = null;
  stopWorker();
  candidate = null;
  round.end();
  evidence = null;
  resetPlaySession();
  if (current.kind !== 'unknown' || current.playerCount !== null || current.roundId !== 0) {
    current = { kind: 'unknown', playerCount: null, roundId: 0, at: null, unavailable: current.unavailable };
    emit();
  }
}

// ---------- The screenshot an alert is sent with ----------

/** The picture taken for this round's alert, if one has been taken (or tried). */
export function getEvidence(roundId: number): ScreenEvidence | null {
  return evidence && evidence.roundId === roundId && roundId !== 0 ? evidence : null;
}

/** PNG (base64) to a smaller JPEG. Null when Electron cannot read the PNG. */
function shrinkToJpeg(pngBase64: string, width = EVIDENCE_WIDTH, quality = EVIDENCE_JPEG_QUALITY): string | null {
  try {
    let img = nativeImage.createFromBuffer(Buffer.from(pngBase64, 'base64'));
    if (img.isEmpty()) return null;
    if (img.getSize().width > width) img = img.resize({ width, quality: 'good' });
    const jpeg = img.toJPEG(quality);
    return jpeg.length > 0 ? jpeg.toString('base64') : null;
  } catch (e) {
    log.warn('[screen] could not make a JPEG of the screenshot', (e as Error).message);
    return null;
  }
}

/**
 * The league scorecard screenshot as a JPEG, at the size the worker took it (up to 1600 px
 * wide) and a quality that keeps the numbers sharp: staff read scores off this picture. A PNG
 * of a GSPro screen can be several MB and the server refuses a request over 4.5 MB; the JPEG
 * is a fraction of that. Null when it cannot be made (the caller then sends the PNG).
 */
export function scorecardJpeg(pngBase64: string): string | null {
  return shrinkToJpeg(pngBase64, 1600, 88);
}

/**
 * Take the picture for an alert on the round on screen. The host calls this
 * when the round's count is over the limit and holds its modal back until the
 * answer is in (getEvidence), so the picture shows GSPro and not the modal.
 * Listeners are told when it is done, with or without a picture: an alert is
 * never lost because the screenshot failed.
 */
export function requestEvidence() {
  const roundId = current.roundId;
  if (evidenceInFlight || roundId === 0 || getEvidence(roundId)) return;
  const expected = current.playerCount;
  evidenceInFlight = true;
  void (async () => {
    let best: ScreenEvidence = { roundId, at: new Date().toISOString(), w: 0, h: 0, playerCount: null, rows: [], image: null, error: 'no screenshot taken' };
    try {
      for (let attempt = 0; attempt < EVIDENCE_TRIES && active; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, EVIDENCE_RETRY_MS));
        if (shouldSkip()) {
          best = { ...best, error: 'a kiosk window was covering GSPro' };
          break;
        }
        // A background scan may be in flight; the worker takes one command at a time.
        for (let i = 0; i < 40 && pending; i++) await new Promise((r) => setTimeout(r, 100));
        const r = await command('capture', CAPTURE_TIMEOUT_MS);
        if (!r.ok || !r.lines || !r.w || !r.h || !r.png) {
          best = { ...best, error: r.error ?? 'capture failed' };
          continue;
        }
        const c = classify(r.lines, r.w, r.h);
        const jpeg = shrinkToJpeg(r.png);
        const image: ScreenEvidence['image'] = jpeg ? { mime: 'image/jpeg', base64: jpeg } : r.png.length <= EVIDENCE_PNG_MAX ? { mime: 'image/png', base64: r.png } : null;
        best = { roundId, at: new Date().toISOString(), w: r.w, h: r.h, playerCount: c.kind === 'round' ? c.playerCount : null, rows: c.rows, image, ...(image ? {} : { error: 'the screenshot was too large to send' }) };
        // Good enough once the picture shows the count the alert is about.
        if (expected == null || (best.playerCount ?? 0) >= expected) break;
      }
    } catch (e) {
      best = { ...best, error: (e as Error).message };
    } finally {
      evidence = best;
      evidenceInFlight = false;
      log.info(`[screen] alert screenshot for round ${roundId}: ${best.image ? `${Math.round(best.image.base64.length / 1024)} KB ${best.image.mime}` : `none (${best.error ?? 'unknown'})`}, ${best.playerCount ?? '?'} players read in it (${expected ?? '?'} expected)`);
      emit();
    }
  })();
}

/** One-off scan for diagnostics (Settings → Test). */
export async function scanOnce(): Promise<{ ok: boolean; kind: ScreenKind; playerCount: number | null; ms: number; sample: string[]; error?: string }> {
  const started = !!worker || (await startWorker());
  if (!started) return { ok: false, kind: 'unknown', playerCount: null, ms: 0, sample: [], error: 'OCR worker unavailable' };
  const r = await scan();
  if (!r.ok || !r.lines || !r.w || !r.h) return { ok: false, kind: 'unknown', playerCount: null, ms: r.ms ?? 0, sample: [], error: r.error };
  const c = classify(r.lines, r.w, r.h);
  const out = { ok: true, kind: c.kind, playerCount: c.playerCount, ms: r.ms ?? 0, sample: r.lines.slice(0, 40).map((l) => l.text) };
  if (!active) stopWorker();
  return out;
}

/**
 * League scorecard capture: screenshot (PNG) + OCR lines of what GSPro shows
 * right now. The caller hides the kiosk's own windows first. Waits for any
 * in-flight background scan to finish.
 *
 * This is the `card` command, not `capture`: the worker also reads each row of
 * the scorecard table a second time, number by number, because the plain
 * full-screen read drops most of the single scores in their cells.
 */
export async function captureOnce(): Promise<{ ok: true; w: number; h: number; ms: number; lines: OcrLine[]; png: string; rows: CardRows | null } | { ok: false; error: string }> {
  if (process.platform !== 'win32') return { ok: false, error: 'Screen capture is only available on the Windows kiosk' };
  const started = !!worker || (await startWorker());
  if (!started) return { ok: false, error: 'OCR worker unavailable' };
  for (let i = 0; i < 40 && pending; i++) await new Promise((r) => setTimeout(r, 100));
  const r = await command('card', CAPTURE_TIMEOUT_MS);
  if (!active) stopWorker();
  if (!r.ok || !r.lines || !r.w || !r.h || !r.png) return { ok: false, error: r.error ?? 'capture failed' };
  return { ok: true, w: r.w, h: r.h, ms: r.ms ?? 0, lines: r.lines, png: r.png, rows: r.rows ?? null };
}
