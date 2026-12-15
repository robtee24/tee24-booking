import { app, BrowserWindow, dialog, globalShortcut, ipcMain, shell, powerSaveBlocker } from 'electron';
import log from 'electron-log';
import * as api from './api';
import * as exportsMod from './exports';
import * as league from './league';
import { ApiError } from './api';
import { getSettings, updateSettings, clearRegistration, defaultLaunchMonitorPath, migrateSettings, findGolfinLauncher, isRegistered } from './store';
import { launchPlay, launchHelperOnly, pathsExist, startWatching, getLauncherState } from './launcher';
import * as poller from './poller';
import * as remote from './remote';
import * as tools from './tools';
import { wipeCourses } from './maintenance';
import * as lockdown from './lockdown';
import * as pcsetup from './pcsetup';
import * as windows from './windows';
import * as autostart from './autostart';
import * as screenWatch from './screen';
import { runStartupUpdate, checkForUpdatesNow, startBackgroundUpdates, onBayIdle, onAvailableUpdateChange } from './updater';

log.initialize();
log.transports.file.level = 'info';
Object.assign(console, log.functions);

// ---------- Single instance + autostart ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    poller.setHomeForced(true);
    windows.get('home')?.focus();
  });
}

app.commandLine.appendSwitch('disable-renderer-backgrounding');
// Chromium must not decide that one of our windows is "covered". A modal covers
// the in-game strip; Chromium then hid the strip's inner input window and did
// not show it again when the modal closed, so the strip took no more clicks
// for the rest of the session (1.4.5 and 1.4.6). See windows.hideToolbar().
// Check: tools\repro\strip-modal.js on the test PC.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.disableHardwareAcceleration(); // transparent overlays behave better on bay PCs with mixed GPUs

let autostartBusy: Promise<void> | null = null;

/**
 * Windows: a per-user logon task (immediate) with the HKCU Run entry as the
 * fallback only if the task cannot be registered. Other platforms: Run entry.
 */
function applyAutostart() {
  if (!app.isPackaged) return;
  const { openAtLogin, autostartTaskExe } = getSettings();
  const exe = process.execPath;
  const runEntry = (on: boolean) => app.setLoginItemSettings({ openAtLogin: on, path: exe, args: ['--autostart'] });

  if (process.platform !== 'win32') {
    runEntry(openAtLogin);
    return;
  }
  if (autostartBusy) return;

  autostartBusy = (async () => {
    try {
      if (openAtLogin) {
        // Re-register only when the exe moved (or never registered); each call costs a PowerShell spawn.
        if (autostartTaskExe !== exe || !(await autostart.logonTaskExists())) {
          await autostart.registerLogonTask(exe);
          updateSettings({ autostartTaskExe: exe });
          autostart.logAutostart(`logon task registered for ${exe}`);
        }
        runEntry(false);
      } else {
        await autostart.unregisterLogonTask();
        if (autostartTaskExe) updateSettings({ autostartTaskExe: null });
        runEntry(false);
      }
    } catch (e) {
      // Task Scheduler blocked (policy, service stopped): keep the Run entry so the kiosk still starts.
      log.warn('[autostart] logon task failed; falling back to Run entry', e instanceof Error ? e.message : e);
      runEntry(openAtLogin);
    } finally {
      autostartBusy = null;
    }
  })();
}

// ---------- Admin session (in-memory only) ----------

let adminToken: string | null = null;
let adminSession: Omit<api.AdminSession, 'token'> | null = null;
let adminExpiresAt = 0;
const ADMIN_SESSION_MS = 30 * 60 * 1000; // re-auth after 30 min idle

function requireAdmin(): string {
  if (!adminToken || Date.now() > adminExpiresAt) {
    adminToken = null;
    adminSession = null;
    throw new Error('Admin sign-in required');
  }
  adminExpiresAt = Date.now() + ADMIN_SESSION_MS;
  return adminToken;
}

function toIpcError(e: unknown) {
  if (e instanceof ApiError) return { error: e.message, status: e.status, code: e.code, data: e.data };
  return { error: e instanceof Error ? e.message : String(e) };
}

/** Wrap an IPC handler so renderer gets `{ error }` instead of an opaque throw. */
function handle(channel: string, fn: (...args: any[]) => Promise<unknown> | unknown) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      log.warn(`[ipc] ${channel}`, e instanceof Error ? e.message : e);
      return toIpcError(e);
    }
  });
}

function progress(msg: string) {
  windows.broadcast('admin:progress', msg);
}

// ---------- IPC ----------

function registerIpc() {
  handle('kiosk:getState', () => poller.getState());
  handle('kiosk:play', () => {
    // The Out of Order screen has no Play button; this is for anything else that asks.
    if (poller.getState().status?.bay.disabled) throw new Error('This bay is out of order.');
    poller.setHomeForced(false);
    const st = launchPlay();
    // Where sign-in is switched on, this is also what puts the sign-in modal
    // over the screen while GSPro loads.
    poller.refresh();
    return st;
  });
  handle('kiosk:signOut', () => poller.signOut());
  handle('kiosk:overlay', (mode: 'help' | 'schedule' | 'export' | 'league' | 'signout' | 'none') => poller.setUserMode(mode));
  handle('kiosk:toolbarCollapsed', (collapsed: boolean) => poller.setToolbarCollapsed(!!collapsed));
  handle('kiosk:acceptUpcoming', (id: string) => poller.acceptUpcoming(id));
  // Sign-in modal (Play, and the lock when a reservation starts)
  handle('kiosk:sessionSignIn', (phone: string, minutes?: number | null) => poller.sessionSignIn(String(phone ?? ''), minutes == null ? null : Number(minutes)));
  handle('kiosk:sessionCancel', () => poller.sessionCancel());
  handle('kiosk:sessionDone', (play?: boolean) => {
    const r = poller.sessionDone();
    // Signed in from the home screen (the lock came up with GSPro closed): "Start playing" is Play.
    if (play && !getLauncherState().running) {
      poller.setHomeForced(false);
      launchPlay();
      poller.refresh();
    }
    return r;
  });
  // The three questions about the bay, after "Start playing"
  handle('kiosk:bayCheckSubmit', (answers: Parameters<typeof poller.bayCheckSubmit>[0]) => {
    const a = (answers ?? {}) as Partial<Parameters<typeof poller.bayCheckSubmit>[0]>;
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x)).slice(0, 12) : []);
    return poller.bayCheckSubmit({
      clean: a.clean !== false,
      dirtyItems: list(a.dirtyItems),
      leftBehind: a.leftBehind === true,
      leftItems: list(a.leftItems),
      leftOther: String(a.leftOther ?? '').slice(0, 200),
      workingOrder: a.workingOrder !== false,
      brokenItems: list(a.brokenItems),
    });
  });
  // Five minutes left on the reservation: more time
  handle('kiosk:extendReservation', (minutes: number) => poller.extendReservation(Number(minutes)));
  handle('kiosk:extendDismiss', () => poller.extendDismiss());
  handle('kiosk:sessionAddMember', (phone: string) => poller.sessionAddMember(String(phone ?? '')));
  handle('kiosk:sessionAddGuest', () => poller.sessionAddGuest());
  handle('kiosk:schedule', (dateISO?: string) => api.getSchedule(dateISO));
  handle('kiosk:help', () => api.getHelp());
  handle('kiosk:findExports', () => exportsMod.findRecentCsvs());
  handle('kiosk:sendExports', (input: Parameters<typeof exportsMod.sendExports>[0]) => exportsMod.sendExports(input));
  // Too-many-players modal
  handle('kiosk:playersAuthorize', () => poller.playersAuthorize());
  handle('kiosk:playersAddMember', (phone: string) => poller.playersAddMember(String(phone ?? '')));
  handle('kiosk:playersAddGuest', (count?: number) => poller.playersAddGuest(count == null ? 1 : Number(count)));
  handle('kiosk:playersSnooze', () => poller.playersSnooze());
  handle('kiosk:playersDismiss', () => poller.playersDismiss());
  handle('kiosk:cancelRestart', () => poller.cancelRestart());
  // "New Update Available" on the home screen: the same check as Settings → Check for updates now,
  // without an admin signing in. Home is only on screen while GSPro is closed.
  handle('kiosk:updateNow', async () => {
    if (getLauncherState().running) throw new Error('Close GSPro before updating the kiosk.');
    log.info('[updater] update requested from the home screen');
    const result = await checkForUpdatesNow((p) => windows.broadcast('kiosk:update', p));
    poller.forcePublish();
    return { result };
  });
  // League
  handle('kiosk:leagues', (force?: boolean) => league.getLeagues(!!force));
  handle('kiosk:leagueLookup', (leagueId: string, phone: string, weekId?: string | null) => api.leagueLookup(leagueId, phone, weekId ?? null));
  handle('kiosk:leagueCheck', (leagueId: string, weekId?: string | null) => league.check(leagueId, weekId ?? null));
  handle('kiosk:leagueJoin', (leagueId: string, phone: string, displayName?: string | null) => api.leagueJoin(leagueId, phone, displayName));
  handle('kiosk:leagueSubmit', (input: { leagueId: string; weekId: string | null; entries: { phone: string; name: string; play?: 'MONEY' | 'FREE' }[] }) => league.submit(input));

  // ---- Admin ----
  handle('admin:signIn', async (phone: string) => {
    const r = await api.adminSignIn(phone);
    adminToken = r.token;
    adminExpiresAt = Date.now() + ADMIN_SESSION_MS;
    adminSession = { ok: true, admin: r.admin, locations: r.locations };
    return adminSession;
  });
  handle('admin:session', async () => {
    if (!adminToken || Date.now() > adminExpiresAt) return null;
    try {
      const r = await api.adminRefresh(adminToken);
      adminSession = { ok: true, admin: r.admin, locations: r.locations };
      adminExpiresAt = Date.now() + ADMIN_SESSION_MS;
      return adminSession;
    } catch {
      adminToken = null;
      adminSession = null;
      return null;
    }
  });
  handle('admin:signOut', () => {
    adminToken = null;
    adminSession = null;
    return { ok: true };
  });
  // "Enable This Bay" on the Out of Order screen. The admin signs in for this one
  // action: the sign-in is not kept, so Settings stays closed to whoever comes next.
  handle('admin:enableBay', async (phone: string) => {
    const r = await api.adminSignIn(String(phone ?? ''));
    try {
      await api.adminEnableBay(r.token);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) throw new Error('Your admin account does not cover this location.');
      throw e;
    }
    log.info(`[bay] enabled from the Out of Order screen by ${r.admin.name ?? r.admin.id}`);
    poller.bayEnabled();
    return { ok: true };
  });
  handle('admin:register', async (locationId: string, bayNumber: number, force: boolean) => {
    const token = requireAdmin();
    const r = await api.adminRegister(token, { locationId, bayNumber, force });
    const lm = r.bay?.launchMonitor ?? null;
    const s = getSettings();
    updateSettings({
      locationId: r.location.id,
      locationName: r.location.name,
      locationSlug: r.location.slug,
      bayId: r.bay?.id ?? null,
      bayNumber: r.registration.bayNumber,
      bayName: r.bay?.name ?? null,
      launchMonitor: lm,
      launchMonitorPath: s.launchMonitorPath || defaultLaunchMonitorPath(lm),
      setupCompletedAt: new Date().toISOString(),
    });
    poller.pollNow();
    return r;
  });
  handle('admin:unregister', async () => {
    const token = requireAdmin();
    await api.adminUnregister(token).catch((e) => {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    });
    clearRegistration();
    poller.pollNow();
    return { ok: true };
  });
  handle('admin:patchBay', async (patch: { name?: string | null; launchMonitor?: string; setupNotes?: string | null }) => {
    const token = requireAdmin();
    const r = await api.adminPatchBaySettings(token, patch);
    updateSettings({ bayName: r.bay.name, launchMonitor: r.bay.launchMonitor });
    poller.pollNow();
    return r;
  });
  handle('admin:saveLocal', (patch: Record<string, unknown>) => {
    requireAdmin();
    const allowed = ['apiBaseUrl', 'launchMonitorPath', 'gsproPath', 'golfinLauncherPath', 'idraCalibrationPath', 'idraUpdatesPath', 'openAtLogin', 'idleCloseMinutes', 'restartEveryIdleCloses', 'weeklyCourseWipe'] as const;
    const clean: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) clean[k] = patch[k];
    if ('weeklyCourseWipe' in clean) clean.weeklyCourseWipe = Boolean(clean.weeklyCourseWipe);
    if ('idleCloseMinutes' in clean) {
      const n = Number(clean.idleCloseMinutes);
      clean.idleCloseMinutes = Number.isFinite(n) && n >= 0 ? Math.min(240, Math.round(n)) : 10;
    }
    if ('restartEveryIdleCloses' in clean) {
      const n = Number(clean.restartEveryIdleCloses);
      clean.restartEveryIdleCloses = Number.isFinite(n) && n >= 0 ? Math.min(100, Math.round(n)) : 4;
      clean.idleCloseCount = 0;
    }
    const s = updateSettings(clean);
    applyAutostart();
    poller.forcePublish();
    return s;
  });
  // ---- Customer lockdown (Ctrl+Alt+Del trimmed, Windows keys off) ----
  handle('admin:lockdownStatus', () => lockdown.getLockdownStatus());
  handle('admin:lockdownSet', async (on: boolean) => {
    requireAdmin();
    return lockdown.setLockdown(!!on);
  });
  // ---- PC cleanup (remove preinstalled apps, tune Windows for GSPro) ----
  handle('admin:pcSetupStatus', () => pcsetup.getStatus());
  handle('admin:pcSetupApply', async (opts: { groups?: string[]; tune?: boolean }) => {
    requireAdmin();
    return pcsetup.apply(opts, progress);
  });
  handle('admin:pcSetupUndo', async () => {
    requireAdmin();
    return pcsetup.undoTuning(progress);
  });
  handle('admin:browseExe', async (title: string) => {
    requireAdmin();
    const win = windows.get('home') ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      title,
      properties: ['openFile'],
      filters: [{ name: 'Programs', extensions: ['exe', 'lnk', 'bat', 'cmd'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('admin:launch', (which: 'launchMonitor' | 'gspro') => {
    requireAdmin();
    return launchHelperOnly(which);
  });
  handle('admin:pathsExist', () => pathsExist());
  handle('admin:wipeCoursesNow', () => {
    requireAdmin();
    if (poller.getState().launcher.running) throw new Error('Close GSPro first — courses cannot be removed while it is running.');
    const r = wipeCourses('staff pressed Clean now');
    poller.forcePublish();
    return r;
  });
  // ---- IDRA tools (calibration / updates live in the GolfIn Launcher) ----
  handle('admin:idraTool', async (tool: tools.IdraTool) => {
    requireAdmin();
    if (tool !== 'calibration' && tool !== 'updates') throw new Error('Unknown tool');
    const r = await tools.openTool(tool);
    poller.beginMaintenance({ tool, exe: r.exe, viaLauncher: r.viaLauncher, startedAt: new Date().toISOString() });
    return r;
  });
  // "Back to kiosk" on the strip. No sign-in needed: it only returns the bay to its normal screen.
  handle('admin:idraToolDone', async () => {
    const closed = await tools.closeTools();
    poller.endMaintenance();
    return { ok: true, closed };
  });
  handle('admin:detectGolfin', () => {
    requireAdmin();
    const found = findGolfinLauncher();
    if (found) updateSettings({ golfinLauncherPath: found });
    return { path: found };
  });
  handle('admin:screenTest', () => screenWatch.scanOnce());
  handle('admin:remoteStatus', () => remote.getRemoteAgentStatus());
  handle('admin:remoteInstall', async () => {
    requireAdmin();
    const r = await remote.installAgent(progress);
    poller.pollNow(); // reports node id to the server
    return r;
  });
  handle('admin:remoteUninstall', async () => {
    requireAdmin();
    return remote.uninstallAgent();
  });
  handle('admin:checkUpdates', async () => {
    requireAdmin();
    return checkForUpdatesNow((p) => windows.broadcast('kiosk:update', p));
  });
  handle('admin:restart', () => {
    requireAdmin();
    app.relaunch();
    app.exit(0);
  });
  handle('admin:quit', () => {
    requireAdmin();
    app.exit(0);
  });
  handle('admin:openExternal', (url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url);
    return { error: 'Blocked' };
  });
}

// ---------- Boot ----------

app.whenReady().then(async () => {
  const migrated = migrateSettings();
  if (migrated) log.info(`[store] migrated: ${migrated}`);
  applyAutostart();
  powerSaveBlocker.start('prevent-display-sleep');
  registerIpc();

  // Home window doubles as the update splash: it renders the "Updating…" screen
  // until the updater resolves, then the real home screen.
  const home = windows.createHome();
  const sendUpdate = (p: unknown) => {
    if (!home.isDestroyed()) home.webContents.send('kiosk:update', p);
  };
  await new Promise<void>((resolve) => {
    if (home.webContents.isLoading()) home.webContents.once('did-finish-load', () => resolve());
    else resolve();
  });

  const result = await runStartupUpdate(sendUpdate);
  if (result === 'updated') return; // quitAndInstall will relaunch us
  sendUpdate({ phase: 'done', version: app.getVersion() });

  poller.start();
  startWatching(); // GSPro presence → home hides / toolbar shows, however GSPro was started

  // Keep checking after boot (retry if the network was not up yet, then
  // periodically); install only when nobody is playing.
  const broadcastUpdate = (p: unknown) => windows.broadcast('kiosk:update', p);
  const bayIsFree = () => {
    const s = poller.getState();
    return !s.launcher.running && s.overlay.mode === 'none';
  };
  // "New Update Available" appears on (and leaves) the home screen as soon as the updater knows.
  onAvailableUpdateChange(() => poller.forcePublish());
  startBackgroundUpdates(broadcastUpdate, bayIsFree, result);
  poller.setIdleCloseHook(() => onBayIdle(broadcastUpdate, bayIsFree));

  // Staff: bring the kiosk home screen over GSPro
  globalShortcut.register('CommandOrControl+Shift+T', () => poller.setHomeForced(true));
});

app.on('window-all-closed', () => {
  // Kiosk stays alive even if a window closes (default would quit on Windows).
});

app.on('will-quit', () => globalShortcut.unregisterAll());
