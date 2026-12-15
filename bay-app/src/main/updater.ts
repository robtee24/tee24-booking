import { app, autoUpdater as electronAutoUpdater } from 'electron';
import { autoUpdater, type UpdateInfo } from 'electron-updater';
import log from 'electron-log';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { isNewerVersion, versionFromLatestYml } from './update-check';

export type UpdatePhase =
  | { phase: 'checking' }
  | { phase: 'none'; version: string }
  | { phase: 'downloading'; version: string; percent: number }
  /** Downloaded, but a session is in progress; installs when the bay is free. */
  | { phase: 'ready'; version: string }
  | { phase: 'installing'; version: string }
  /** Downloaded, but Windows will not start its installer. The kiosk stays on the version it has. */
  | { phase: 'refused'; version: string }
  | { phase: 'error'; message: string };

type Listener = (p: UpdatePhase) => void;
type Result = 'updated' | 'current' | 'ready' | 'skipped' | 'refused';

/**
 * Keeping the kiosk on the latest release.
 *
 *  1. Every launch (so every PC restart) blocks on a check: checking →
 *     (none | downloading → installing → quit, the installer relaunches). The
 *     splash shows progress; the kiosk never reaches the home screen on an
 *     outdated build unless the update server is unreachable or Windows will
 *     not run the installer.
 *  2. If that check could not complete (bay PC booted before the network was
 *     up), it is retried every couple of minutes until one succeeds.
 *  3. After that, a periodic check picks up releases shipped during the day.
 *     A download found while someone is playing is held ('ready') and
 *     installed the next time the bay is free (idle close, or the periodic
 *     check seeing no session).
 *
 * The install itself must never need a UAC click: the app is a per-user NSIS
 * install (electron-builder.yml `perMachine: false`), so the updater runs the
 * installer without elevation. A per-machine build would stall at a UAC
 * prompt nobody is there to approve.
 *
 * The kiosk starts the installer itself and quits only once Windows has
 * started it (kiosk 1.5.3). The installers are unsigned, and Smart App Control
 * refuses some of them: it refused 1.5.1 for five hours on 11 Dec 2026, then
 * allowed the same file. electron-updater's quitAndInstall() quits whether or
 * not the installer started, so a refused installer left the bay with no kiosk
 * on screen, again at every start. Now a refusal leaves the kiosk running on
 * the version it has; it is written down (and reported to the server on the
 * status poll, see blockedUpdateVersion) and Windows is asked again no more
 * than once an hour.
 *
 * "New Update Available" on the home screen (kiosk 1.5.8). Between those
 * checks the kiosk reads the latest release's `latest.yml` every few minutes
 * (peek(), a few hundred bytes, nothing downloaded). When that names a later
 * version, or an update is downloaded and waiting, availableUpdate() says so
 * and the home screen shows a button anyone can press: it runs the same check
 * as "Check for updates now" in Settings, without an admin signing in. The
 * automatic checks are unchanged.
 */

const RETRY_WHEN_OFFLINE_MS = 2 * 60 * 1000;
const PERIODIC_MS = 6 * 60 * 60 * 1000;
/** How long a refused installer is left alone before Windows is asked about it again. */
const RETRY_REFUSED_MS = 60 * 60 * 1000;

/** The release the bays are offered: the same file, on the same release, that electron-updater reads (electron-builder.yml `publish`). */
const LATEST_YML_URL = 'https://github.com/robtee24/tee24-booking/releases/latest/download/latest.yml';
const PEEK_FIRST_MS = 60 * 1000;
const PEEK_MS = 10 * 60 * 1000;

let inFlight: Promise<Result> | null = null;
let pending: UpdateInfo | null = null;
let lastCheckOk = 0;
/** The latest release's version, as last seen by a check or a peek. Null until one has answered. */
let seen: string | null = null;

function configure() {
  autoUpdater.logger = log;
  autoUpdater.autoDownload = true;
  // Updates are installed only by install() below. With this on, electron-updater
  // would also run a downloaded installer whenever the kiosk quits, without
  // starting the kiosk again afterwards.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
}

// ---------- An installer Windows would not start ----------

type Refused = { version: string; at: number; error: string };
let refused: Refused | null | undefined; // undefined: not read from disk yet

function refusedFile() {
  return path.join(app.getPath('userData'), 'update-refused.json');
}

function getRefused(): Refused | null {
  if (refused === undefined) {
    refused = null;
    try {
      const r = JSON.parse(fs.readFileSync(refusedFile(), 'utf8')) as Partial<Refused>;
      if (typeof r.version === 'string' && typeof r.at === 'number') refused = { version: r.version, at: r.at, error: String(r.error ?? '') };
    } catch {
      /* no file: nothing was refused */
    }
    // The kiosk is on that version now (it was installed some other way).
    if (refused && refused.version === app.getVersion()) clearRefused();
  }
  return refused;
}

function setRefused(version: string, error: string) {
  refused = { version, at: Date.now(), error };
  try {
    fs.writeFileSync(refusedFile(), JSON.stringify(refused));
  } catch (e) {
    log.warn('[updater] could not write update-refused.json', e);
  }
}

function clearRefused() {
  if (refused === null) return;
  refused = null;
  try {
    fs.rmSync(refusedFile(), { force: true });
  } catch {
    /* nothing to remove */
  }
}

/** Refused within the last hour: do not ask Windows again yet. */
function refusedRecently(version: string): boolean {
  const r = getRefused();
  return !!r && r.version === version && Date.now() - r.at < RETRY_REFUSED_MS && Date.now() >= r.at;
}

/** The version this kiosk has downloaded but Windows will not let it install, or null. Sent on the status poll. */
export function blockedUpdateVersion(): string | null {
  if (!app.isPackaged) return null;
  return getRefused()?.version ?? null;
}

// ---------- Installing ----------

type UpdaterInternals = {
  installerPath?: string | null;
  downloadedUpdateHelper?: { packageFile?: string | null; downloadedFileInfo?: { isAdminRightsRequired?: boolean } | null } | null;
};

/**
 * Start the downloaded installer the way electron-updater does (silent, start
 * the kiosk again afterwards). Returns null once Windows has started it, or
 * why it did not start.
 */
function startInstaller(): string | null {
  const internals = autoUpdater as unknown as UpdaterInternals;
  const installer = internals.installerPath ?? null;
  if (!installer || !fs.existsSync(installer)) return 'the downloaded installer is missing';
  const args = ['--updated', '/S', '--force-run'];
  const packageFile = internals.downloadedUpdateHelper?.packageFile;
  if (packageFile) args.push(`--package-file=${packageFile}`);
  log.info(`[updater] starting ${installer} ${args.join(' ')}`);
  try {
    // Windows decides here. A file Smart App Control refuses makes spawn throw "spawn UNKNOWN".
    const child = spawn(installer, args, { detached: true, stdio: 'ignore' });
    child.on('error', (e) => log.warn(`[updater] installer process error: ${e.message}`));
    if (child.pid === undefined) return 'Windows did not start it';
    child.unref();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

let installing = false;

/**
 * Install a downloaded update: true → the installer is running and the kiosk is
 * quitting; false → Windows would not start it and the kiosk carries on.
 */
async function install(onPhase: Listener, info: UpdateInfo): Promise<boolean> {
  if (installing) return true;
  installing = true;
  onPhase({ phase: 'installing', version: info.version });
  await new Promise((r) => setTimeout(r, 800)); // let the splash show it

  const internals = autoUpdater as unknown as UpdaterInternals;
  if (internals.downloadedUpdateHelper?.downloadedFileInfo?.isAdminRightsRequired) {
    // Not one of ours (the kiosk is a per-user install). Leave it to electron-updater, which elevates.
    log.warn('[updater] this update needs admin rights; handing it to electron-updater');
    pending = null;
    autoUpdater.quitAndInstall(true, true);
    return true;
  }

  const error = startInstaller();
  if (error) {
    installing = false;
    setRefused(info.version, error);
    pending = info; // still downloaded; tried again later
    log.error(`[updater] Windows would not start the ${info.version} installer (${error}). Staying on ${app.getVersion()}; asking again in an hour.`);
    onPhase({ phase: 'refused', version: info.version });
    return false;
  }

  pending = null;
  clearRefused();
  log.info(`[updater] installer for ${info.version} is running; quitting so it can replace the kiosk`);
  setImmediate(() => {
    electronAutoUpdater.emit('before-quit-for-update'); // as electron-updater's quitAndInstall does
    app.quit();
  });
  return true;
}

// ---------- "New Update Available" ----------

export type AvailableUpdate = {
  version: string;
  /** Downloaded, and Windows would not start its installer the last time it was asked. */
  refused: boolean;
};

/** A later version than this kiosk is out and not installed yet, or null. Shown on the home screen. */
export function availableUpdate(): AvailableUpdate | null {
  if (!app.isPackaged || installing) return null;
  const version = pending?.version ?? seen;
  if (!version || !isNewerVersion(version, app.getVersion())) return null;
  return { version, refused: getRefused()?.version === version };
}

let availableListener: (() => void) | null = null;
let availableTold = 'null';

/** Called whenever availableUpdate() has a different answer (the poller republishes the kiosk state). */
export function onAvailableUpdateChange(fn: (() => void) | null) {
  availableListener = fn;
}

function tellAvailable() {
  const now = JSON.stringify(availableUpdate());
  if (now === availableTold) return;
  availableTold = now;
  try {
    availableListener?.();
  } catch (e) {
    log.warn('[updater] update listener failed', e);
  }
}

/**
 * Read the latest release's version. Downloads nothing and installs nothing;
 * a failure (offline, GitHub slow) leaves what was known as it was.
 */
async function peek(): Promise<void> {
  if (!app.isPackaged || inFlight || installing) return;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(LATEST_YML_URL, { signal: ctrl.signal, cache: 'no-store', headers: { 'User-Agent': `Tee24BayKiosk/${app.getVersion()}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const version = versionFromLatestYml(await res.text());
    if (!version) throw new Error('no version in latest.yml');
    if (inFlight || installing) return; // a real check started meanwhile and knows better
    if (version !== seen) log.info(`[updater] latest release is ${version} (this kiosk is ${app.getVersion()})`);
    seen = version;
    tellAvailable();
  } catch (e) {
    log.info(`[updater] could not read the latest release: ${e instanceof Error ? e.message : e}`);
  } finally {
    clearTimeout(t);
  }
}

type CheckOptions = {
  timeoutMs: number;
  installNow: () => boolean;
  /** Ask Windows about an installer it refused less than an hour ago (someone pressed "Check for updates now"). */
  retryRefused?: boolean;
};

/**
 * One check. `installNow()` is consulted once the download finishes: true →
 * install and relaunch immediately; false → hold it as pending.
 */
function check(onPhase: Listener, { timeoutMs, installNow, retryRefused = false }: CheckOptions): Promise<Result> {
  if (!app.isPackaged) {
    onPhase({ phase: 'none', version: app.getVersion() });
    return Promise.resolve('skipped');
  }
  if (inFlight) return inFlight;

  /** A downloaded update and the bay is free: install it, unless Windows refused it within the hour. */
  const installOrHold = async (info: UpdateInfo): Promise<Result> => {
    if (!installNow()) {
      if (pending !== info) log.info(`[updater] ${info.version} is held: a session is in progress, installing when the bay is free`);
      pending = info;
      onPhase({ phase: 'ready', version: info.version });
      return 'ready';
    }
    if (!retryRefused && refusedRecently(info.version)) {
      log.info(`[updater] ${info.version} is downloaded, but Windows refused its installer less than an hour ago; not asking again yet`);
      pending = info;
      onPhase({ phase: 'refused', version: info.version });
      return 'refused';
    }
    log.info(`[updater] installing ${info.version}`);
    return (await install(onPhase, info)) ? 'updated' : 'refused';
  };

  // A refused download is not simply tried again: look at the releases first, in
  // case a newer one has replaced it (the file itself is not downloaded twice).
  if (pending && getRefused()?.version === pending.version) pending = null;

  if (pending) {
    // Already downloaded earlier; nothing to fetch, just (maybe) install.
    const p = installOrHold(pending).finally(() => {
      if (inFlight === p) inFlight = null;
      tellAvailable();
    });
    inFlight = p;
    return p;
  }
  configure();

  inFlight = new Promise<Result>((resolve) => {
    let settled = false;
    const finish = (r: Result) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      autoUpdater.removeAllListeners();
      inFlight = null;
      tellAvailable();
      resolve(r);
    };

    // Never hang startup on a slow/offline network.
    const watchdog = setTimeout(() => {
      log.warn('[updater] timed out; continuing with current version');
      onPhase({ phase: 'none', version: app.getVersion() });
      finish('skipped');
    }, timeoutMs);

    autoUpdater.on('checking-for-update', () => onPhase({ phase: 'checking' }));
    autoUpdater.on('update-not-available', (info: UpdateInfo) => {
      lastCheckOk = Date.now();
      seen = info?.version ?? app.getVersion();
      clearRefused(); // whatever was refused is no longer what the bays are offered
      onPhase({ phase: 'none', version: app.getVersion() });
      finish('current');
    });
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      log.info(`[updater] update available ${info.version}`);
      lastCheckOk = Date.now();
      seen = info.version;
      const r = getRefused();
      if (r && r.version !== info.version) clearRefused(); // a newer release replaced the refused one
      // Downloading: stop the watchdog, give the download as long as it needs.
      clearTimeout(watchdog);
      onPhase({ phase: 'downloading', version: info.version, percent: 0 });
    });
    autoUpdater.on('download-progress', (p) => {
      onPhase({ phase: 'downloading', version: '', percent: Math.round(p.percent) });
    });
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      log.info(`[updater] downloaded ${info.version}`);
      installOrHold(info).then(finish, (e) => {
        log.error('[updater] install failed', e);
        finish('skipped');
      });
    });
    autoUpdater.on('error', (err) => {
      log.error('[updater] error', err);
      onPhase({ phase: 'error', message: err?.message ?? String(err) });
      finish('skipped');
    });

    autoUpdater.checkForUpdates().catch((err) => {
      log.error('[updater] checkForUpdates failed', err);
      onPhase({ phase: 'error', message: err?.message ?? String(err) });
      finish('skipped');
    });
  });
  return inFlight;
}

/** Blocking check on every launch; installs straight away (nobody is mid-session at boot). */
export function runStartupUpdate(onPhase: Listener, { timeoutMs = 45_000 } = {}): Promise<Result> {
  return check(onPhase, { timeoutMs, installNow: () => true });
}

/**
 * Manual check: "Check for updates now" in Settings, and "New Update Available"
 * on the home screen. Someone is standing there and GSPro is closed, so install at once.
 */
export function checkForUpdatesNow(onPhase: Listener) {
  return check(onPhase, { timeoutMs: 30_000, installNow: () => true, retryRefused: true });
}

/**
 * Keep checking after boot. `bayIsFree()` says whether installing right now
 * would interrupt anyone (false while GSPro is up or one of our modals is
 * showing). Returns a stop function.
 */
export function startBackgroundUpdates(onPhase: Listener, bayIsFree: () => boolean, startupResult: Result) {
  if (!app.isPackaged) return () => {};
  let timer: NodeJS.Timeout | null = null;
  // What the home screen's "New Update Available" goes by between the checks below.
  let peekTimer: NodeJS.Timeout | null = setTimeout(function again() {
    void peek().finally(() => {
      if (peekTimer) peekTimer = setTimeout(again, PEEK_MS);
    });
  }, PEEK_FIRST_MS);

  const schedule = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(tick, ms);
  };
  const after = (r: Result) => {
    if (r === 'skipped') return RETRY_WHEN_OFFLINE_MS;
    // A minute past the hour, so the "refused less than an hour ago" rule has lapsed by then.
    if (r === 'refused') return RETRY_REFUSED_MS + 60_000;
    return PERIODIC_MS;
  };
  const tick = async () => {
    const r = await check(onPhase, { timeoutMs: 45_000, installNow: bayIsFree });
    if (r === 'updated') return; // relaunching
    if (r === 'skipped') log.info('[updater] check did not complete; retrying in 2 min');
    schedule(after(r));
  };

  schedule(after(startupResult));
  tellAvailable(); // the start-up check may have left an update it could not install

  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (peekTimer) clearTimeout(peekTimer);
    peekTimer = null;
  };
}

/**
 * The bay just went idle (session closed, nobody there). Install a held
 * update now; otherwise, if the last good check is stale, check again.
 */
export function onBayIdle(onPhase: Listener, bayIsFree: () => boolean) {
  if (!app.isPackaged) return;
  if (pending) {
    if (bayIsFree() && !refusedRecently(pending.version)) {
      log.info(`[updater] bay is idle; installing held update ${pending.version}`);
      void check(onPhase, { timeoutMs: 45_000, installNow: bayIsFree });
    }
    return;
  }
  if (Date.now() - lastCheckOk > 60 * 60 * 1000) {
    void check(onPhase, { timeoutMs: 45_000, installNow: bayIsFree });
  }
}

export function hasPendingUpdate() {
  return pending != null;
}
