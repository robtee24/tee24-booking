import { app } from 'electron';
import log from 'electron-log';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

export const DEFAULT_API_BASE_URL = 'https://reservations.tee24.golf';

/**
 * GolfIn IDRA II. The GolfIn Launcher's "IDRA" tile starts IDRAMonitor.exe, which
 * itself starts GSPro.exe and IDRA.exe (the connector that lights the IDRA badge
 * in GSPro). The version folder changes with each IDRA update, so resolve it.
 */
const IDRA_ROOT = 'C:\\Program Files\\Sim Sports Corporation\\IDRA';
const IDRA_EXE = 'IDRAMonitor.exe';
/** Path the pre-1.2 builds shipped; wrong vendor, never existed on a bay PC. */
const LEGACY_IDRA_PATH = 'C:\\Program Files\\Uneekor\\Uneekor View\\View.exe';

/**
 * GolfIn's own record of what is installed. Each product lists its versions and
 * marks the one in use, e.g.
 *   <Software name="IDRA"><MainExeFileName>IDRAMonitor.exe</MainExeFileName>
 *     <Versions><Number active="true">8.2.6</Number></Versions></Software>
 */
const GOLFIN_VERSIONS_XML = 'C:\\ProgramData\\Sim Sports Corporation\\SoftwareVersions.xml';

/** The IDRA version GolfIn has marked active, or null if the file is missing / unreadable / says nothing. */
export function activeIdraVersion(xml?: string): string | null {
  let text = xml;
  if (text === undefined) {
    try {
      text = fs.readFileSync(GOLFIN_VERSIONS_XML, 'utf8');
    } catch {
      return null;
    }
  }
  const software = /<Software\b[^>]*\bname\s*=\s*"IDRA"[^>]*>([\s\S]*?)<\/Software>/i.exec(text);
  if (!software) return null;
  const active = /<Number\b[^>]*\bactive\s*=\s*"true"[^>]*>\s*([0-9]+(?:\.[0-9]+)*)\s*<\/Number>/i.exec(software[1]);
  return active ? active[1] : null;
}

/** Installed IDRA versions (folders that actually contain IDRAMonitor.exe), newest first. */
export function installedIdraVersions(): string[] {
  let dirs: string[];
  try {
    dirs = fs.readdirSync(IDRA_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  const numeric = (v: string) => v.split('.').map((n) => parseInt(n, 10) || 0);
  return dirs
    .filter((d) => /^\d+(\.\d+)*$/.test(d) && fs.existsSync(path.join(IDRA_ROOT, d, IDRA_EXE)))
    .sort((a, b) => {
      const x = numeric(a), y = numeric(b);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const diff = (y[i] ?? 0) - (x[i] ?? 0);
        if (diff) return diff;
      }
      return 0;
    });
}

/**
 * IDRA versions in the order Play should try them: the newest installed one
 * (what 1.4.4 always started; right after every normal update), then the one
 * GolfIn marks active if that is a different folder.
 *
 * The second entry exists for the case where the folders and GolfIn disagree,
 * e.g. an update that was downloaded but never finished leaves a
 * higher-numbered folder behind. It is only used after the first one failed to
 * bring GSPro up (launcher.ts), never as the first choice: it is not known
 * that every IDRA update keeps SoftwareVersions.xml current, and starting an
 * outdated IDRAMonitor is what crashed GSPro on 11-15 Nov 2026.
 */
export function idraCandidates(): string[] {
  const installed = installedIdraVersions();
  const out = installed.slice(0, 1);
  const active = activeIdraVersion();
  if (active && installed.includes(active) && !out.includes(active)) out.push(active);
  return out;
}

/** The IDRAMonitor.exe to start: the first candidate that is not in `avoid` (all of them avoided = start over). */
export function findIdraMonitor(avoid: ReadonlySet<string> = new Set()): string | null {
  const candidates = idraCandidates();
  if (!candidates.length) return null;
  const pick = candidates.find((v) => !avoid.has(v)) ?? candidates[0];
  return path.join(IDRA_ROOT, pick, IDRA_EXE);
}

/** "8.3.4" for `<IDRA_ROOT>\8.3.4\IDRAMonitor.exe`; null for any other path. */
export function idraVersionOf(exe: string): string | null {
  return isVersionedIdraPath(exe) ? path.win32.relative(IDRA_ROOT, exe).split('\\')[0] : null;
}

/** One line for the log: what is installed and what GolfIn says is in use. */
export function describeIdra(): string {
  const installed = installedIdraVersions();
  return `IDRA installed: ${installed.join(', ') || 'none found'}; GolfIn active: ${activeIdraVersion() ?? 'unknown'}`;
}

/** True when this launch-monitor program starts GSPro itself (so Play must not start GSPro too). */
export function launchMonitorStartsGspro(exe: string): boolean {
  return path.basename(exe).toLowerCase() === IDRA_EXE.toLowerCase();
}

export const DEFAULT_LAUNCH_MONITOR_PATHS: Record<string, string> = {
  IDRA: path.join(IDRA_ROOT, '8.2.6', IDRA_EXE),
  SKYTRAK: 'C:\\Program Files\\SkyTrak\\SkyTrak.exe',
  PROTEE_VX: 'C:\\Program Files\\ProTee United\\ProTee VX\\ProTeeVX.exe',
  OTHER: '',
};

export function defaultLaunchMonitorPath(lm: string | null | undefined): string {
  if (!lm) return '';
  if (lm === 'IDRA') return findIdraMonitor() ?? DEFAULT_LAUNCH_MONITOR_PATHS.IDRA;
  return DEFAULT_LAUNCH_MONITOR_PATHS[lm] ?? '';
}

export const DEFAULT_GSPRO_PATH = 'C:\\GSProV1\\Core\\GSP\\GSPro.exe';

/**
 * GolfIn Launcher (the vendor home screen the kiosk replaces). IDRA calibration
 * and IDRA updates live inside its Settings, so the kiosk's "IDRA tools" open
 * it on demand. The installer location varies, so look in the usual roots.
 */
export const GOLFIN_LAUNCHER_EXE = 'GolfInLauncher.exe';

function fileIn(dir: string, name: string, depth: number): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const lower = name.toLowerCase();
  for (const e of entries) if (e.isFile() && e.name.toLowerCase() === lower) return path.join(dir, e.name);
  if (depth <= 0) return null;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = fileIn(path.join(dir, e.name), name, depth - 1);
    if (hit) return hit;
  }
  return null;
}

export function findGolfinLauncher(): string | null {
  if (process.platform !== 'win32') return null;
  const roots = [
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
    process.env.LOCALAPPDATA || '',
  ].filter(Boolean);
  // Vendor folders first (cheap), then a shallow scan of each root.
  for (const root of roots) {
    for (const vendor of ['Sim Sports Corporation', 'GolfIn Launcher', 'GolfIn']) {
      const hit = fileIn(path.join(root, vendor), GOLFIN_LAUNCHER_EXE, 2);
      if (hit) return hit;
    }
  }
  for (const root of roots) {
    const hit = fileIn(root, GOLFIN_LAUNCHER_EXE, 2);
    if (hit) return hit;
  }
  return null;
}

export interface KioskSettings {
  deviceId: string;
  apiBaseUrl: string;
  /** Registration (one bay per computer) */
  locationId: string | null;
  locationName: string | null;
  locationSlug: string | null;
  bayId: string | null;
  bayNumber: number | null;
  bayName: string | null;
  launchMonitor: string | null;
  /** Launch paths */
  launchMonitorPath: string;
  gsproPath: string;
  /** IDRA tools (Settings → IDRA tools). Blank launcher path = auto-detect. */
  golfinLauncherPath: string;
  /** Optional: a program that opens IDRA calibration directly (instead of the GolfIn Launcher). */
  idraCalibrationPath: string;
  /** Optional: a program that opens IDRA updates directly (instead of the GolfIn Launcher). */
  idraUpdatesPath: string;
  /** Remote support (MeshCentral agent) */
  remoteNodeId: string | null;
  remoteAgentInstalledAt: string | null;
  /** Behaviour */
  openAtLogin: boolean;
  /** Close GSPro (and the launch-monitor programs) after this many minutes with no mouse/keyboard input. 0 = never. */
  idleCloseMinutes: number;
  /** Restart Windows every Nth inactivity close (keeps GSPro/IDRA fresh). 0 = never. */
  restartEveryIdleCloses: number;
  /** Inactivity closes since the last maintenance restart (persisted so it survives kiosk restarts) */
  idleCloseCount: number;
  /** Once a week (first inactivity close after Monday 00:01) delete downloaded GSPro courses and restart. */
  weeklyCourseWipe: boolean;
  /** When the course cleanup last ran (ISO). */
  lastCourseWipeAt: string | null;
  /** Exe path the Windows logon task was last registered with (null = not registered) */
  autostartTaskExe: string | null;
  /** Set once the first-run wizard has been completed */
  setupCompletedAt: string | null;
}

const DEFAULTS: KioskSettings = {
  deviceId: '',
  apiBaseUrl: DEFAULT_API_BASE_URL,
  locationId: null,
  locationName: null,
  locationSlug: null,
  bayId: null,
  bayNumber: null,
  bayName: null,
  launchMonitor: null,
  launchMonitorPath: '',
  gsproPath: DEFAULT_GSPRO_PATH,
  golfinLauncherPath: '',
  idraCalibrationPath: '',
  idraUpdatesPath: '',
  remoteNodeId: null,
  remoteAgentInstalledAt: null,
  openAtLogin: true,
  idleCloseMinutes: 10,
  restartEveryIdleCloses: 4,
  idleCloseCount: 0,
  weeklyCourseWipe: true,
  lastCourseWipeAt: null,
  autostartTaskExe: null,
  setupCompletedAt: null,
};

/**
 * Tiny JSON settings store in the Electron userData folder. Kept dependency-free
 * so the CommonJS main process never fights ESM-only packages.
 */
let cache: KioskSettings | null = null;

function filePath(): string {
  return path.join(app.getPath('userData'), 'tee24-bay-kiosk.json');
}

function load(): KioskSettings {
  if (cache) return cache;
  let data: Partial<KioskSettings> = {};
  const file = filePath();
  if (fs.existsSync(file)) {
    try {
      // Tolerate a UTF-8 BOM (e.g. from PowerShell's Set-Content -Encoding UTF8).
      data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      // Never silently reset: a reset mints a new deviceId and drops the bay
      // registration. Keep the broken file for recovery and start from defaults.
      const backup = `${file}.corrupt-${Date.now()}.bak`;
      try {
        fs.copyFileSync(file, backup);
      } catch {
        /* best effort */
      }
      log.error(`[store] settings file unreadable (${(err as Error).message}); backed up to ${backup}`);
      data = {};
    }
  }
  cache = { ...DEFAULTS, ...data };
  if (!cache.deviceId) {
    cache.deviceId = randomUUID();
    persist();
  }
  return cache;
}

function persist() {
  if (!cache) return;
  const p = filePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
  fs.renameSync(tmp, p);
}

export function getSettings(): KioskSettings {
  return { ...load() };
}

export function updateSettings(patch: Partial<KioskSettings>): KioskSettings {
  const s = load();
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    (s as unknown as Record<string, unknown>)[k] = v;
  }
  persist();
  return { ...s };
}

export function isRegistered(): boolean {
  const s = load();
  return !!(s.locationId && s.bayNumber);
}

export function clearRegistration(): KioskSettings {
  return updateSettings({
    locationId: null,
    locationName: null,
    locationSlug: null,
    bayId: null,
    bayNumber: null,
    bayName: null,
    launchMonitor: null,
    setupCompletedAt: null,
  });
}

/** True for `<IDRA_ROOT>\<version>\IDRAMonitor.exe`, i.e. a path the kiosk resolved itself rather than one an admin browsed to. */
function isVersionedIdraPath(p: string): boolean {
  const parts = path.win32.relative(IDRA_ROOT, p).split('\\');
  return parts.length === 2 && /^\d+(\.\d+)*$/.test(parts[0]) && parts[1].toLowerCase() === IDRA_EXE.toLowerCase();
}

/**
 * Keep the IDRA launch path pointing at the newest installed IDRA. Runs at
 * boot and before every Play. Returns a description of what changed (for the
 * log) or null. `avoid` lists versions that just failed to open GSPro (see
 * idraCandidates); it is empty at boot, so a restart always goes back to the
 * newest one.
 *
 * An IDRA update installs into a new version folder and leaves the old one in
 * place, so "the saved path still exists" does not mean it is current. The old
 * IDRAMonitor puts its own GolfIn plugin files back into GSPro, and an
 * outdated plugin loader crashes a newer GSPro at startup (seen 11–15 Nov
 * 2026: the kiosk kept starting 8.2.6 after the 8.3.4 update). A path outside
 * the versioned IDRA folders was chosen by an admin and is left alone.
 */
export function migrateSettings(avoid: ReadonlySet<string> = new Set()): string | null {
  const s = load();
  if (s.launchMonitor !== 'IDRA') return null;
  const current = s.launchMonitorPath;
  const stale = !current || current === LEGACY_IDRA_PATH || !fs.existsSync(current);
  if (!stale && !isVersionedIdraPath(current)) return null;
  const found = findIdraMonitor(avoid);
  if (!found || found.toLowerCase() === current.toLowerCase()) return null;
  const before = current || '(blank)'; // `s` is the live cache; read before updating
  updateSettings({ launchMonitorPath: found });
  return `launchMonitorPath ${before} → ${found}`;
}

export function apiBaseUrl(): string {
  return (load().apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
}
