import { BrowserWindow, screen, app } from 'electron';
import { execFile, spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import log from 'electron-log';

const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
const isDev = !app.isPackaged && !!process.env.VITE_DEV_SERVER_URL;

type WinName = 'home' | 'toolbar' | 'overlay';

const wins: Partial<Record<WinName, BrowserWindow>> = {};

function preload() {
  return path.join(__dirname, 'preload.js');
}

function loadPage(win: BrowserWindow, page: WinName) {
  if (isDev) return win.loadURL(`${DEV_URL}/${page}.html`);
  return win.loadFile(path.join(__dirname, '..', 'renderer', `${page}.html`));
}

function common(extra: Electron.BrowserWindowConstructorOptions): Electron.BrowserWindowConstructorOptions {
  return {
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: preload(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
    ...extra,
  };
}

export function get(name: WinName): BrowserWindow | undefined {
  const w = wins[name];
  return w && !w.isDestroyed() ? w : undefined;
}

/** Fullscreen kiosk home (replaces the Golfin Launcher home screen). */
export function createHome(): BrowserWindow {
  const existing = get('home');
  if (existing) return existing;
  const windowed = !!process.env.TEE24_KIOSK_WINDOWED;
  const { width, height } = windowed ? { width: 1280, height: 800 } : screen.getPrimaryDisplay().bounds;
  const win = new BrowserWindow(
    common({
      width,
      height,
      x: 0,
      y: 0,
      frame: !!process.env.TEE24_KIOSK_WINDOWED,
      fullscreen: !process.env.TEE24_KIOSK_WINDOWED,
      kiosk: app.isPackaged && !process.env.TEE24_KIOSK_WINDOWED,
      backgroundColor: '#0b1220',
      title: 'Tee24 Bay Kiosk',
    }),
  );
  win.setMenuBarVisibility(false);
  loadPage(win, 'home');
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => delete wins.home);
  wins.home = win;
  return win;
}

/**
 * Toolbar layouts (width × height in DIP):
 *  - strip: the collapse handle, four 76 px buttons (Help, League, Export,
 *           Sign Out) and the next-reservation countdown chip;
 *  - tab:   the strip collapsed to a single "expand" handle on the screen edge;
 *  - wide:  the "Back to kiosk" card used while an admin is in an IDRA tool.
 */
const TOOLBAR_STRIP = { width: 92, height: 404 };
/** Extra height while the reservation countdown chip is showing under the buttons. */
const TOOLBAR_COUNTDOWN = 96;
const TOOLBAR_TAB = { width: 46, height: 104 };
const TOOLBAR_WIDE = { width: 280, height: 320 };
/** Gap between the strip and the right edge of the screen. The tab sits flush. */
const TOOLBAR_MARGIN = 6;
let toolbarWide = false;
let toolbarCollapsed = false;
let toolbarCountdown = false;

/**
 * Where the toolbar belongs right now. Derived only from the layout constants
 * and the display's work area, NEVER from the window's current size.
 *
 * Up to 1.4.4 this read `win.getSize()` and fed it back through
 * `setPosition()` on every state publish. On a display with fractional scaling
 * (the bays run at 125-150 %) Electron reports a frameless window a little
 * larger than it was asked to be, so each call grew the window by a pixel or
 * so: after a few hundred publishes the strip was hundreds of pixels wide and,
 * because its buttons were centred in it, they crept toward the middle of the
 * screen (reproduced 7 Dec 2026: 95 px -> 628 px in 400 calls at 125 %).
 */
function toolbarTarget(): Electron.Rectangle {
  const { workArea } = screen.getPrimaryDisplay();
  const fit = (s: { width: number; height: number }) => ({ width: Math.min(s.width, workArea.width), height: Math.min(s.height, workArea.height) });
  const right = workArea.x + workArea.width;
  const centred = (h: number) => Math.round(workArea.y + (workArea.height - h) / 2);
  if (toolbarWide) {
    const s = fit(TOOLBAR_WIDE);
    return { x: right - s.width - TOOLBAR_MARGIN, y: centred(s.height), ...s };
  }
  // The window is only as tall as what it shows (the transparent part of it
  // would still swallow clicks meant for GSPro). Its top edge never moves: the
  // countdown chip extends it downward, and the tab opens where the strip's
  // collapse handle was, so the same spot toggles both ways.
  const tall = fit({ width: TOOLBAR_STRIP.width, height: TOOLBAR_STRIP.height + TOOLBAR_COUNTDOWN });
  const top = Math.max(workArea.y, Math.min(centred(Math.min(TOOLBAR_STRIP.height, workArea.height)), workArea.y + workArea.height - tall.height));
  if (toolbarCollapsed) {
    const s = fit(TOOLBAR_TAB);
    return { x: right - s.width, y: top, ...s };
  }
  const strip = toolbarCountdown ? tall : fit(TOOLBAR_STRIP);
  return { x: right - strip.width - TOOLBAR_MARGIN, y: top, ...strip };
}

/** Narrow always-on-top strip hugging the right edge: collapse / Help / League / Export / Sign Out / countdown. */
export function createToolbar(): BrowserWindow {
  const existing = get('toolbar');
  if (existing) return existing;
  const win = new BrowserWindow(
    common({
      ...toolbarTarget(),
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      // Never takes the keyboard: tapping a button must not pull the foreground
      // away from GSPro (its keyboard shortcuts stopped until the player clicked
      // back into the game).
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      title: 'Tee24 Help',
    }),
  );
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadPage(win, 'toolbar');
  win.on('closed', () => {
    // hideToolbar() may already have put a new strip in this slot.
    if (wins.toolbar !== win) return;
    delete wins.toolbar;
    toolbarApplied = '';
  });
  wins.toolbar = win;
  positionToolbar(win, true);
  watchDisplays();
  return win;
}

/** The bounds last handed to Windows, so repeated calls do nothing at all. */
let toolbarApplied = '';
/** Electron rounds DIP <-> pixels at fractional scaling; anything beyond this is real drift. */
const TOOLBAR_DRIFT_TOLERANCE = 8;

/**
 * Put the toolbar where `toolbarTarget()` says. Safe to call on every publish:
 * it only touches the window when the target changed, or when the window is
 * found somewhere else (Windows moved it after a resolution / scaling change).
 */
export function positionToolbar(win = get('toolbar'), force = false) {
  if (!win) return;
  const t = toolbarTarget();
  const key = `${t.x},${t.y},${t.width},${t.height}`;
  if (!force && key === toolbarApplied) {
    const b = win.getBounds();
    const off = Math.max(Math.abs(b.x + b.width - (t.x + t.width)), Math.abs(b.y - t.y), Math.abs(b.width - t.width), Math.abs(b.height - t.height));
    if (off <= TOOLBAR_DRIFT_TOLERANCE) return;
    log.warn(`[windows] toolbar found at ${b.width}x${b.height}@${b.x},${b.y}, expected ${t.width}x${t.height}@${t.x},${t.y}; putting it back`);
  }
  toolbarApplied = key;
  win.setBounds(t);
}

let watchingDisplays = false;
/** Resolution, scaling or taskbar changes move the right edge; follow it. */
function watchDisplays() {
  if (watchingDisplays) return;
  watchingDisplays = true;
  const again = () => positionToolbar(undefined, true);
  screen.on('display-metrics-changed', again);
  screen.on('display-added', again);
  screen.on('display-removed', again);
}

/** Switch the strip between its narrow and wide (IDRA tools) layouts. Idempotent. */
export function setToolbarWide(wide: boolean) {
  if (toolbarWide === wide) return;
  toolbarWide = wide;
  positionToolbar();
}

/** Make room under the buttons for the reservation countdown chip. Idempotent. */
export function setToolbarCountdown(showing: boolean) {
  if (toolbarCountdown === showing) return;
  toolbarCountdown = showing;
  positionToolbar();
}

/** Collapse the strip to its edge tab, or bring it back. Idempotent. */
export function setToolbarCollapsed(collapsed: boolean) {
  if (toolbarCollapsed === collapsed) return;
  toolbarCollapsed = collapsed;
  positionToolbar();
}

/** Transparent fullscreen overlay for the unlock / upcoming / help / schedule modals. */
export function createOverlay(): BrowserWindow {
  const existing = get('overlay');
  if (existing) return existing;
  const { bounds } = screen.getPrimaryDisplay();
  const win = new BrowserWindow(
    common({
      ...bounds,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      title: 'Tee24 Reservation',
    }),
  );
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadPage(win, 'overlay');
  win.on('closed', () => delete wins.overlay);
  wins.overlay = win;
  return win;
}

/**
 * `keyboard` is false for the countdowns nobody types into (idle, restart).
 * Taking the keyboard can mean pressing Alt (see focus-window.ps1), which
 * Windows counts as someone using the PC: the idle warning reset the very
 * idle clock it was counting down and vanished a second after it appeared,
 * so an empty bay was never closed.
 */
export function showOverlay(keyboard = true) {
  const w = createOverlay();
  if (!w.isVisible()) w.show();
  w.setAlwaysOnTop(true, 'screen-saver');
  w.focus();
  // The strip is a new window each time it is shown, and a new window opens
  // on top: without this its buttons sat over the sign-in modal, undimmed.
  w.moveTop();
  if (keyboard) keepKeyboardOn(w);
  else stopKeepingKeyboard();
}

function focusScript(): string {
  const packaged = path.join(process.resourcesPath, 'focus-window.ps1');
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  const dev = path.join(__dirname, '..', '..', 'resources', 'focus-window.ps1');
  return fs.existsSync(dev) ? dev : packaged;
}

/**
 * A modal that is up must have the keyboard, and focus() above cannot make
 * sure of it: Windows refuses to move the foreground away from a program that
 * has just had input (the too-many-players modal opens right after a click in
 * GSPro), other windows take it while the modal is up (the launch monitor and
 * GSPro opening behind the sign-in modal), and isFocused() goes on saying true
 * throughout. What was typed then went to GSPro behind the modal: a phone
 * number ending in Enter started the round.
 *
 * resources/focus-window.ps1 watches the real foreground for as long as the
 * modal is on screen and takes the keyboard back when it is lost. One runs per
 * modal: started here, stopped in hideOverlay(), and it ends by itself when
 * the window is hidden. If it gives up (something keeps taking the keyboard)
 * it is not started again for the same modal.
 */
let keeper: ChildProcess | null = null;
let keeperGaveUp = false;
function keepKeyboardOn(w: BrowserWindow) {
  if (keeper || keeperGaveUp || process.platform !== 'win32') return;
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', focusScript(), '-Hwnd', w.getNativeWindowHandle().readBigUInt64LE(0).toString()],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    keeper = child;
    child.stdout?.on('data', (d: Buffer) => {
      for (const line of String(d).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        if (line.startsWith('gave up')) keeperGaveUp = true;
        log.info(`[windows] modal: ${line}`);
      }
    });
    const gone = () => {
      if (keeper === child) keeper = null;
    };
    child.on('exit', gone);
    child.on('error', (e) => {
      // Could not start PowerShell (PC out of memory). Clicks and taps still work.
      keeperGaveUp = true;
      log.warn(`[windows] could not watch the keyboard for the modal: ${e.message}`);
      gone();
    });
  } catch (e) {
    keeperGaveUp = true;
    log.warn(`[windows] could not watch the keyboard for the modal: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function stopKeepingKeyboard() {
  const child = keeper;
  keeper = null;
  keeperGaveUp = false;
  try {
    child?.kill();
  } catch {
    // already gone
  }
}

export function hideOverlay() {
  stopKeepingKeyboard();
  get('overlay')?.hide();
}

export function showToolbar() {
  const w = createToolbar();
  positionToolbar(w);
  if (!w.isVisible()) {
    w.showInactive();
    // A modal that is up stays over the strip (see showOverlay).
    const modal = get('overlay');
    if (modal?.isVisible()) modal.moveTop();
  }
}

/**
 * Takes the strip off screen by closing its window; showToolbar() makes a new
 * one. It must never be hidden and shown again.
 *
 * The strip is `focusable: false` (1.4.5). Chromium hides a window's inner
 * input window (Chrome_RenderWidgetHostHWND) when the window is hidden and, the
 * way these windows are set up, leaves it hidden when the window comes back.
 * Clicks then land on the outer window, and a window that cannot be activated
 * throws them away. So the strip worked in the first GSPro session after the
 * kiosk started and was dead in every one after it: the buttons still lit up
 * under the mouse, nothing happened on a click, and whatever GSPro draws
 * underneath could not be reached either (1.4.5 and 1.4.6, reported from the
 * bays 10 Dec 2026). Check: tools\repro\toolbar-clicks.js on the test PC.
 *
 * Being covered by a modal did the same thing to it within a session; that
 * half is dealt with in index.ts (CalculateNativeWinOcclusion).
 */
export function hideToolbar() {
  const w = get('toolbar');
  if (!w) return;
  delete wins.toolbar;
  toolbarApplied = '';
  w.destroy();
}

export function isOverlayVisible() {
  return !!get('overlay')?.isVisible();
}

export function isToolbarVisible() {
  return !!get('toolbar')?.isVisible();
}

/**
 * `focus: false` leaves the foreground where it is: the launch-monitor
 * software has a window up that the kiosk just brought in front of home
 * (launcher.lmNeedsAttention), and focusing home would bury it again.
 */
export function showHome(focus = true) {
  const w = createHome();
  if (!w.isVisible()) {
    if (focus) w.show();
    else w.showInactive();
  }
  if (focus) w.focus();
}

export function hideHome() {
  get('home')?.hide();
}

function parkScript(): string {
  const packaged = path.join(process.resourcesPath, 'park-home.ps1');
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  const dev = path.join(__dirname, '..', '..', 'resources', 'park-home.ps1');
  return fs.existsSync(dev) ? dev : packaged;
}

/**
 * Keep home visible but *underneath* GSPro while a session runs, so the
 * moment GSPro's window closes the player sees the kiosk, not the desktop.
 *
 * Electron cannot place a window below another program's window, and the old
 * trick (hide home, re-show it with showInactive()) only looked right while
 * GSPro's window appeared *after* the re-show: Windows puts a re-shown window
 * on top, so once the kiosk started waiting for GSPro's window, home landed
 * over GSPro. resources/park-home.ps1 asks Windows for the exact order and
 * hands GSPro the keyboard; home is never hidden, so nothing flashes.
 *
 * Idempotent and cheap to call on each publish: it only does work when
 * `force` is set (a session just started), GSPro changed, or home has the
 * focus again (someone Alt+Tabbed to it).
 *
 * If the helper fails, home is hidden instead so GSPro is at least usable;
 * `stillWanted` guards against hiding it after the session has ended.
 */
let parking = false;
let parkedForPid: number | null = null;
/** A forced park asked for while one was running; run again when it finishes. */
let parkQueued: { pid: number; stillWanted: () => boolean; giveKeyboard: boolean } | null = null;
/**
 * `giveKeyboard: false` only orders the windows and leaves the keyboard where
 * it is: one of the kiosk's modals is up (sign-in while GSPro loads), and
 * handing GSPro the keyboard sent what was typed into the modal to GSPro.
 */
export function parkHomeBehind(gsproPid: number, force = false, stillWanted: () => boolean = () => true, giveKeyboard = true) {
  const home = get('home');
  if (!home) return;
  if (parking) {
    // The running helper may already be past the point where it looked at the
    // foreground (a modal closed meanwhile), so a forced request must not be lost.
    if (force) parkQueued = { pid: gsproPid, stillWanted, giveKeyboard };
    return;
  }
  if (!force && parkedForPid === gsproPid && !home.isFocused()) return; // already parked
  parking = true;
  parkedForPid = gsproPid;
  if (!home.isVisible()) home.showInactive();
  const hwnd = home.getNativeWindowHandle().readBigUInt64LE(0).toString();
  const started = Date.now();
  const giveWay = (why: string) => {
    log.warn(`[windows] could not park home behind GSPro (${why}); hiding it instead`);
    if (stillWanted()) get('home')?.hide();
  };
  try {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', parkScript(), '-GsproPid', String(gsproPid), '-HomeHwnd', hwnd, '-WaitMs', '5000', ...(giveKeyboard ? [] : ['-KeepForeground'])],
      { windowsHide: true, timeout: 20_000 },
      (err, stdout) => {
        parking = false;
        const code: unknown = err ? (err as { code?: unknown }).code : 0;
        if (code === 0) log.info(`[windows] home parked behind GSPro in ${Date.now() - started} ms (${String(stdout).trim()})`);
        else if (code === 2) log.info('[windows] GSPro closed before home could be parked behind it');
        else giveWay(`exit ${String(code)}${err?.message ? `: ${err.message.split('\n')[0]}` : ''}`);
        const q = parkQueued;
        parkQueued = null;
        if (q && q.stillWanted()) parkHomeBehind(q.pid, true, q.stillWanted, q.giveKeyboard);
      },
    );
  } catch (e) {
    parking = false;
    parkQueued = null;
    giveWay(e instanceof Error ? e.message : String(e)); // could not start PowerShell (PC out of memory)
  }
}
export function broadcast(channel: string, payload: unknown) {
  for (const name of ['home', 'toolbar', 'overlay'] as WinName[]) {
    const w = get(name);
    if (w && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
  }
}
