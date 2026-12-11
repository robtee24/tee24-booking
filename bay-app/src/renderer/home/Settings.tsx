import { useEffect, useState } from 'react';
import { kiosk, isErr } from '../shared/bridge';
import type { AdminSession, KioskState, PcSetupResult, PcSetupStatus, PcSetupUndoResult, RemoteAgentStatus, UpdatePhase } from '../shared/types';
import { AdminLogin } from '../shared/AdminLogin';
import { AssignBay } from './Setup';
import { labelLM } from '../shared/TroubleshootFlow';
import { BackIcon, WrenchIcon, UploadIcon } from '../shared/Icons';

type Session = Omit<AdminSession, 'token'>;
type Tab = 'bay' | 'assignment' | 'launch' | 'idra' | 'lockdown' | 'pc' | 'remote' | 'app';
type IdraTool = 'calibration' | 'updates';
type PathsExist = { launchMonitor: boolean; gspro: boolean; golfinLauncher: boolean; idraCalibration: boolean; idraUpdates: boolean };

const LMS = ['IDRA', 'SKYTRAK', 'PROTEE_VX', 'OTHER'];

/**
 * Admin-only Settings (gear, top-right). Gate: admin phone number; the session
 * lives in the main process and expires after 30 idle minutes.
 */
export function Settings({ state, onClose }: { state: KioskState; onClose: () => void }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('bay');

  useEffect(() => {
    kiosk.adminSession().then((s) => setSession((s as Session | null) ?? null));
  }, []);

  async function signOut() {
    await kiosk.adminSignOut();
    setSession(null);
  }

  return (
    <div className="page">
      <div className="page-header">
        <button className="btn btn-ghost" onClick={onClose}><BackIcon size={20} /> Back</button>
        <h1>Settings</h1>
        {session && (
          <div className="row" style={{ marginLeft: 'auto' }}>
            <span className="tiny">{session.admin.name ?? 'Admin'} · {session.admin.role}</span>
            <button className="btn btn-ghost btn-sm" onClick={signOut}>Sign out</button>
          </div>
        )}
      </div>

      <div className="page-body">
        {session === undefined ? (
          <div className="row muted"><span className="spinner" /> Checking sign-in…</div>
        ) : !session ? (
          <AdminLogin onSignedIn={setSession} subtitle="Settings are for Tee24 admins only. Sign in with the phone number on your admin account." />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr', gap: 24 }}>
            <nav className="stack" style={{ gap: 6 }}>
              {([
                ['bay', 'Bay details'],
                ['assignment', 'Bay assignment'],
                ['launch', 'Play button'],
                ['idra', 'IDRA tools'],
                ['lockdown', 'Lockdown & exit'],
                ['pc', 'PC cleanup'],
                ['remote', 'Remote support'],
                ['app', 'App & updates'],
              ] as [Tab, string][]).map(([k, label]) => (
                <button key={k} className={`choice ${tab === k ? 'selected' : ''}`} style={{ minHeight: 56, padding: '14px 18px' }} onClick={() => setTab(k)}>
                  <strong style={{ fontSize: 17 }}>{label}</strong>
                </button>
              ))}
            </nav>
            <div>
              {tab === 'bay' && <BayDetails state={state} />}
              {tab === 'assignment' && <Assignment state={state} session={session} onChanged={async () => setSession((await kiosk.adminSession()) as Session)} />}
              {tab === 'launch' && <LaunchPaths state={state} />}
              {tab === 'idra' && <IdraTools state={state} />}
              {tab === 'lockdown' && <Lockdown />}
              {tab === 'pc' && <PcCleanup state={state} />}
              {tab === 'remote' && <Remote />}
              {tab === 'app' && <AppUpdates state={state} />}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Bay details (name / launch monitor / setup notes) ----------

function BayDetails({ state }: { state: KioskState }) {
  const bay = state.status?.bay;
  const [name, setName] = useState(bay?.name ?? state.settings.bayName ?? '');
  const [lm, setLm] = useState(bay?.launchMonitor ?? state.settings.launchMonitor ?? 'OTHER');
  const [notes, setNotes] = useState(bay?.setupNotes ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    const r = await kiosk.adminPatchBay({ name: name.trim() || null, launchMonitor: lm, setupNotes: notes.trim() || null });
    setBusy(false);
    if (isErr(r)) return setMsg({ ok: false, text: r.error });
    setMsg({ ok: true, text: 'Saved. Changes apply to the web admin too.' });
  }

  return (
    <div className="card stack">
      <div>
        <div className="card-title">Bay {state.settings.bayNumber} at {state.settings.locationName}</div>
        <div className="card-sub">These are the same settings as Scheduling → Bays in the admin console.</div>
      </div>
      <div className="field">
        <label className="label">Bay name (optional)</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Left bay" maxLength={80} />
      </div>
      <div className="field">
        <label className="label">Launch monitor</label>
        <select className="select" value={lm} onChange={(e) => setLm(e.target.value)}>
          {LMS.map((v) => <option key={v} value={v}>{labelLM(v)}</option>)}
        </select>
        <div className="hint">Picks which troubleshooting guide the Help button opens.</div>
      </div>
      <div className="field">
        <label className="label">Setup notes (shown under Setup Help)</label>
        <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything specific to this bay: camera placement, tee position, projector input…" />
      </div>
      {msg && <div className={msg.ok ? 'success' : 'error'}>{msg.text}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? <span className="spinner" /> : 'Save bay details'}</button>
      </div>
    </div>
  );
}

// ---------- Assignment (reassign / unassign) ----------

function Assignment({ state, session, onChanged }: { state: KioskState; session: Session; onChanged: () => void }) {
  const [mode, setMode] = useState<'view' | 'reassign'>('view');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function unassign() {
    if (!confirm('Unassign this computer from its bay? The kiosk will return to the setup screen.')) return;
    setBusy(true);
    const r = await kiosk.adminUnregister();
    setBusy(false);
    if (isErr(r)) return setErr(r.error);
  }

  return (
    <div className="card stack">
      <div>
        <div className="card-title">Bay assignment</div>
        <div className="card-sub">Each computer is assigned to exactly one bay.</div>
      </div>
      <dl className="kv">
        <dt>Location</dt><dd>{state.settings.locationName}</dd>
        <dt>Bay</dt><dd>Bay {state.settings.bayNumber}{state.settings.bayName ? ` · ${state.settings.bayName}` : ''}</dd>
        <dt>Device id</dt><dd className="tiny">{state.settings.deviceId}</dd>
      </dl>
      {err && <div className="error">{err}</div>}
      {mode === 'view' ? (
        <div className="row">
          <button className="btn" onClick={() => setMode('reassign')}>Move to a different bay</button>
          <button className="btn btn-danger" disabled={busy} onClick={unassign}>Unassign this computer</button>
        </div>
      ) : (
        <>
          <AssignBay session={session} compact onDone={() => { setMode('view'); onChanged(); }} />
          <button className="btn btn-ghost btn-sm" onClick={() => setMode('view')}>Cancel</button>
        </>
      )}
    </div>
  );
}

// ---------- Launch paths ----------

function LaunchPaths({ state }: { state: KioskState }) {
  const [lmPath, setLmPath] = useState(state.settings.launchMonitorPath);
  const [gsPath, setGsPath] = useState(state.settings.gsproPath);
  const [idleMin, setIdleMin] = useState(String(state.settings.idleCloseMinutes ?? 10));
  const [restartEvery, setRestartEvery] = useState(String(state.settings.restartEveryIdleCloses ?? 4));
  const [weeklyWipe, setWeeklyWipe] = useState(state.settings.weeklyCourseWipe !== false);
  const [exists, setExists] = useState<{ launchMonitor: boolean; gspro: boolean } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [wipeMsg, setWipeMsg] = useState<string | null>(null);

  async function wipeNow() {
    if (!window.confirm('Delete every downloaded course now (keeps Bootleggers, the practice area and the range)?')) return;
    setWipeMsg('Cleaning…');
    const res = await kiosk.adminWipeCoursesNow();
    if (isErr(res)) return setWipeMsg(res.error);
    const r = res as { removed: string[]; failed: string[]; freedBytes: number };
    setWipeMsg(`Removed ${r.removed.length} course${r.removed.length === 1 ? '' : 's'} (${(r.freedBytes / 1024 ** 3).toFixed(1)} GB)${r.failed.length ? `; could not remove ${r.failed.join(', ')}` : ''}.`);
  }

  async function refresh() {
    setExists((await kiosk.adminPathsExist()) as { launchMonitor: boolean; gspro: boolean });
  }
  useEffect(() => { refresh(); }, []);

  async function save() {
    const patch: Record<string, unknown> = { launchMonitorPath: lmPath.trim(), gsproPath: gsPath.trim(), idleCloseMinutes: Number(idleMin) || 0 };
    // Only send when changed: saving it resets the "closes since last restart" counter.
    if ((Number(restartEvery) || 0) !== (state.settings.restartEveryIdleCloses ?? 4)) patch.restartEveryIdleCloses = Number(restartEvery) || 0;
    patch.weeklyCourseWipe = weeklyWipe;
    const r = await kiosk.adminSaveLocal(patch);
    if (isErr(r)) return setMsg(r.error);
    setMsg('Saved.');
    refresh();
  }

  async function browse(which: 'lm' | 'gs') {
    const p = await kiosk.adminBrowseExe(which === 'gs' ? 'Choose GSPro.exe' : 'Choose the launch monitor program');
    if (typeof p === 'string') (which === 'gs' ? setGsPath : setLmPath)(p);
  }

  const lmOwnsGspro = /IDRAMonitor\.exe$/i.test(lmPath.trim());

  return (
    <div className="card stack">
      <div>
        <div className="card-title">What “Play” launches</div>
        <div className="card-sub">
          {lmOwnsGspro
            ? 'IDRAMonitor.exe opens GSPro and the IDRA connection itself (the same thing the GolfIn Launcher’s IDRA tile does), so Play only starts that. The GSPro path below is used for Export and the Test button.'
            : 'Both programs start together. Leave the launch monitor blank if GSPro connects to it directly.'}
        </div>
      </div>
      <div className="field">
        <label className="label">Launch monitor software ({labelLM(state.settings.launchMonitor)})</label>
        <div className="row">
          <input className="input" value={lmPath} onChange={(e) => setLmPath(e.target.value)} placeholder="C:\Program Files\Sim Sports Corporation\IDRA\<version>\IDRAMonitor.exe" />
          <button className="btn" onClick={() => browse('lm')}>Browse</button>
          <button className="btn btn-sm" onClick={() => kiosk.adminLaunch('launchMonitor')} disabled={!lmPath}>Test</button>
        </div>
        {exists && lmPath && <div className={`hint ${exists.launchMonitor ? '' : 'error'}`} style={{ marginTop: 8 }}>{exists.launchMonitor ? 'Found.' : 'Not found at this path.'}</div>}
      </div>
      <div className="field">
        <label className="label">GSPro</label>
        <div className="row">
          <input className="input" value={gsPath} onChange={(e) => setGsPath(e.target.value)} placeholder="C:\GSProV1\Core\GSP\GSPro.exe" />
          <button className="btn" onClick={() => browse('gs')}>Browse</button>
          <button className="btn btn-sm" onClick={() => kiosk.adminLaunch('gspro')} disabled={!gsPath}>Test</button>
        </div>
        {exists && <div className={`hint ${exists.gspro ? '' : 'error'}`} style={{ marginTop: 8 }}>{exists.gspro ? 'Found.' : 'Not found at this path.'}</div>}
      </div>
      <div className="field">
        <label className="label">Close GSPro after inactivity</label>
        <div className="row">
          <input className="input" style={{ maxWidth: 120 }} inputMode="numeric" value={idleMin} onChange={(e) => setIdleMin(e.target.value.replace(/\D/g, ''))} />
          <span className="muted">minutes without any mouse or keyboard input (0 = never)</span>
        </div>
        <div className="hint">A “Still playing?” countdown shows first; any tap cancels it. Closes GSPro, the IDRA software and the GolfIn Launcher.</div>
      </div>
      <div className="field">
        <label className="label">Restart the PC every</label>
        <div className="row">
          <input className="input" style={{ maxWidth: 120 }} inputMode="numeric" value={restartEvery} onChange={(e) => setRestartEvery(e.target.value.replace(/\D/g, ''))} />
          <span className="muted">inactivity closes (0 = never) · {state.settings.idleCloseCount ?? 0} since the last restart</span>
        </div>
        <div className="hint">
          Keeps GSPro and the launch-monitor software fresh. A 30-second notice shows first and staff can cancel it. Windows must be set to sign in automatically or the kiosk will wait at the lock screen.
        </div>
      </div>
      <div className="field">
        <label className="label">Weekly course cleanup</label>
        <div className="row">
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={weeklyWipe} onChange={(e) => setWeeklyWipe(e.target.checked)} />
            <span className="muted">Delete downloaded courses and restart at the first inactivity close after Monday 12:01 AM</span>
          </label>
        </div>
        <div className="hint">
          Clears <code>C:\GSProV1\Core\GSP\Courses</code> except Bootleggers_GSP, gsp_practicearea and multi_range_gsp.
          {state.settings.lastCourseWipeAt ? ` Last cleaned ${new Date(state.settings.lastCourseWipeAt).toLocaleString()}.` : ' Not run yet on this PC.'}
        </div>
        <div className="row" style={{ marginTop: 6 }}>
          <button className="btn" onClick={wipeNow} disabled={state.launcher.running}>Clean now</button>
          {state.launcher.running && <span className="muted">Close GSPro first.</span>}
          {wipeMsg && <span className="muted">{wipeMsg}</span>}
        </div>
      </div>
      {msg && <div className="success">{msg}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-primary" onClick={save}>Save</button>
      </div>
      <ScreenReaderTest state={state} />
    </div>
  );
}

/** One OCR scan of whatever is on screen; shows how the kiosk would classify it. */
function ScreenReaderTest({ state }: { state: KioskState }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const live = state.screen;

  async function run() {
    setBusy(true);
    const r = await kiosk.adminScreenTest();
    setBusy(false);
    if (isErr(r)) return setResult(`Error: ${r.error}`);
    const s = r as { ok: boolean; kind: string; playerCount: number | null; ms: number; error?: string };
    setResult(!s.ok ? `Screen reader failed: ${s.error ?? 'unknown error'}` : `Saw: ${s.kind}${s.playerCount != null ? ` · ${s.playerCount} player(s)` : ''} · ${s.ms} ms`);
  }

  return (
    <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
      <label className="label">Screen reader (Export greying + player-count checks)</label>
      <div className="row">
        <button className="btn btn-sm" onClick={run} disabled={busy}>{busy ? 'Scanning…' : 'Test screen reader'}</button>
        <span className="muted">
          Live: {live.kind}{live.playerCount != null ? ` · ${live.playerCount} player(s)` : ''}{live.unavailable ? ' · OCR unavailable' : ''}
        </span>
      </div>
      {result && <div className="hint" style={{ marginTop: 8 }}>{result}</div>}
      <div className="hint">Bring GSPro to the front (Round Settings, a round, or the range) and press Test to see what the kiosk reads. The live value only updates while a session is running.</div>
    </div>
  );
}

// ---------- IDRA tools (calibration / updates) ----------

/**
 * Calibration and updates live inside the GolfIn Launcher's Settings; GolfIn has
 * no switch that opens either directly. Each button starts the launcher (or a
 * dedicated program if one is configured), hides the kiosk home, and leaves a
 * "Back to kiosk" strip on the right edge of the screen.
 */
function IdraTools({ state }: { state: KioskState }) {
  const s = state.settings;
  const [launcherPath, setLauncherPath] = useState(s.golfinLauncherPath ?? '');
  const [calPath, setCalPath] = useState(s.idraCalibrationPath ?? '');
  const [updPath, setUpdPath] = useState(s.idraUpdatesPath ?? '');
  const [advanced, setAdvanced] = useState(!!(s.idraCalibrationPath || s.idraUpdatesPath));
  const [exists, setExists] = useState<PathsExist | null>(null);
  const [busy, setBusy] = useState<IdraTool | 'detect' | 'save' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function refresh() {
    setExists((await kiosk.adminPathsExist()) as PathsExist);
  }
  useEffect(() => { refresh(); }, []);

  // While GSPro is running the kiosk is parked behind it, so the launcher would open
  // behind GSPro too; and GolfIn shares the launch monitor with the live session.
  const sessionRunning = state.launcher.running;

  async function open(tool: IdraTool) {
    setBusy(tool);
    setMsg(null);
    const r = await kiosk.adminIdraTool(tool);
    setBusy(null);
    if (isErr(r)) return setMsg({ ok: false, text: r.error });
    // Home hides now; the strip on the right brings it back.
  }

  async function detect() {
    setBusy('detect');
    setMsg(null);
    const r = await kiosk.adminDetectGolfin();
    setBusy(null);
    if (isErr(r)) return setMsg({ ok: false, text: r.error });
    const p = (r as { path: string | null }).path;
    if (!p) return setMsg({ ok: false, text: 'GolfInLauncher.exe was not found under Program Files or AppData. Use Browse to pick it.' });
    setLauncherPath(p);
    setMsg({ ok: true, text: `Found ${p}` });
    refresh();
  }

  async function browse(which: 'launcher' | IdraTool) {
    const title = which === 'launcher' ? 'Choose GolfInLauncher.exe' : which === 'calibration' ? 'Choose the IDRA calibration program' : 'Choose the IDRA updates program';
    const p = await kiosk.adminBrowseExe(title);
    if (typeof p !== 'string') return;
    if (which === 'launcher') setLauncherPath(p);
    else if (which === 'calibration') setCalPath(p);
    else setUpdPath(p);
  }

  async function save() {
    setBusy('save');
    setMsg(null);
    const r = await kiosk.adminSaveLocal({
      golfinLauncherPath: launcherPath.trim(),
      idraCalibrationPath: advanced ? calPath.trim() : '',
      idraUpdatesPath: advanced ? updPath.trim() : '',
    });
    setBusy(null);
    if (isErr(r)) return setMsg({ ok: false, text: r.error });
    setMsg({ ok: true, text: 'Saved.' });
    refresh();
  }

  const whereCal = calPath.trim() ? 'its own program' : 'GolfIn Launcher → Settings → Calibration';
  const whereUpd = updPath.trim() ? 'its own program' : 'GolfIn Launcher → Settings → Updates';

  return (
    <div className="card stack">
      <div>
        <div className="card-title">IDRA calibration &amp; updates</div>
        <div className="card-sub">
          Both are inside the GolfIn Launcher’s settings. These buttons open it over the kiosk. When you’re done, press <b>Back to kiosk</b> on the strip at the right edge of the screen (or Ctrl+Shift+T).
        </div>
      </div>

      <div className="home-actions" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <button className="tile" onClick={() => open('calibration')} disabled={!!busy || sessionRunning}>
          <span className="tile-icon">{busy === 'calibration' ? <span className="spinner" /> : <WrenchIcon size={28} />}</span>
          <h2>IDRA calibration</h2>
          <p>Opens {whereCal}.</p>
        </button>
        <button className="tile" onClick={() => open('updates')} disabled={!!busy || sessionRunning}>
          <span className="tile-icon">{busy === 'updates' ? <span className="spinner" /> : <UploadIcon size={28} />}</span>
          <h2>IDRA updates</h2>
          <p>Opens {whereUpd}.</p>
        </button>
      </div>
      {sessionRunning && <div className="hint error">GSPro is running on this bay. Close it first (the GolfIn Launcher needs the launch monitor and would open behind GSPro).</div>}

      <div className="field">
        <label className="label">GolfIn Launcher</label>
        <div className="row">
          <input className="input" value={launcherPath} onChange={(e) => setLauncherPath(e.target.value)} placeholder="C:\Program Files\Sim Sports Corporation\GolfIn Launcher\GolfInLauncher.exe" />
          <button className="btn" onClick={() => browse('launcher')}>Browse</button>
          <button className="btn btn-sm" onClick={detect} disabled={busy === 'detect'}>{busy === 'detect' ? 'Looking…' : 'Detect'}</button>
        </div>
        {exists && launcherPath && <div className={`hint ${exists.golfinLauncher ? '' : 'error'}`} style={{ marginTop: 8 }}>{exists.golfinLauncher ? 'Found.' : 'Not found at this path.'}</div>}
        {!launcherPath && <div className="hint" style={{ marginTop: 8 }}>Leave blank to auto-detect on first use.</div>}
      </div>

      <div className="field">
        <label className="row" style={{ gap: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
          <span className="label" style={{ margin: 0 }}>Open calibration / updates with a dedicated program instead</span>
        </label>
        <div className="hint">Only if IDRA ships its own calibration or updater executable. Blank = use the GolfIn Launcher.</div>
      </div>
      {advanced && (
        <>
          <div className="field">
            <label className="label">Calibration program (optional)</label>
            <div className="row">
              <input className="input" value={calPath} onChange={(e) => setCalPath(e.target.value)} placeholder="C:\…\Calibration.exe" />
              <button className="btn" onClick={() => browse('calibration')}>Browse</button>
            </div>
            {exists && calPath && <div className={`hint ${exists.idraCalibration ? '' : 'error'}`} style={{ marginTop: 8 }}>{exists.idraCalibration ? 'Found.' : 'Not found at this path.'}</div>}
          </div>
          <div className="field">
            <label className="label">Updates program (optional)</label>
            <div className="row">
              <input className="input" value={updPath} onChange={(e) => setUpdPath(e.target.value)} placeholder="C:\…\Updater.exe" />
              <button className="btn" onClick={() => browse('updates')}>Browse</button>
            </div>
            {exists && updPath && <div className={`hint ${exists.idraUpdates ? '' : 'error'}`} style={{ marginTop: 8 }}>{exists.idraUpdates ? 'Found.' : 'Not found at this path.'}</div>}
          </div>
        </>
      )}

      {msg && <div className={msg.ok ? 'success' : 'error'}>{msg.text}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-primary" onClick={save} disabled={busy === 'save'}>{busy === 'save' ? <span className="spinner" /> : 'Save paths'}</button>
      </div>
    </div>
  );
}

// ---------- Remote support (MeshCentral agent) ----------

function Remote() {
  const [st, setSt] = useState<RemoteAgentStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function refresh() {
    const r = await kiosk.adminRemoteStatus();
    if (!isErr(r)) setSt(r as RemoteAgentStatus);
  }
  useEffect(() => {
    refresh();
    return kiosk.onProgress(setProgress);
  }, []);

  async function install() {
    setBusy(true);
    setErr(null);
    const r = await kiosk.adminRemoteInstall();
    setBusy(false);
    setProgress(null);
    if (isErr(r)) return setErr(r.error);
    setSt(r as RemoteAgentStatus);
  }
  async function uninstall() {
    if (!confirm('Remove the remote support agent from this computer?')) return;
    setBusy(true);
    const r = await kiosk.adminRemoteUninstall();
    setBusy(false);
    if (isErr(r)) return setErr(r.error);
    setSt(r as RemoteAgentStatus);
  }

  return (
    <div className="card stack">
      <div>
        <div className="card-title">Remote support</div>
        <div className="card-sub">
          Lets admins remote into this bay from the Troubleshoot tab in the admin console. Uses the open-source MeshCentral agent — it only connects out to Tee24’s own server; nothing is opened on this PC. Set this up once per bay.
        </div>
      </div>
      {!st ? (
        <div className="row muted"><span className="spinner" /> Checking…</div>
      ) : (
        <dl className="kv">
          <dt>Status</dt>
          <dd>{st.installed ? <span className="badge badge-ok"><span className="dot" /> Agent installed</span> : <span className="badge badge-warn">Not installed</span>}</dd>
          <dt>Server</dt><dd>{st.serverUrl ?? <span className="muted">Not configured on the server yet</span>}</dd>
          <dt>Device id</dt><dd className="tiny">{st.nodeId ?? '—'}</dd>
        </dl>
      )}
      {progress && <div className="row muted"><span className="spinner" /> {progress}</div>}
      {err && <div className="error">{err}</div>}
      <div className="row">
        {!st?.installed ? (
          <button className="btn btn-primary" disabled={busy || !st?.serverUrl} onClick={install}>{busy ? <span className="spinner" /> : 'Set up remote access'}</button>
        ) : (
          <>
            <button className="btn" disabled={busy} onClick={install}>Reinstall / repair</button>
            <button className="btn btn-danger" disabled={busy} onClick={uninstall}>Remove agent</button>
          </>
        )}
        <button className="btn btn-ghost" onClick={refresh}>Refresh</button>
      </div>
      {st?.installed && st?.nodeId && <div className="hint">Done — this bay now shows under Troubleshoot in the admin console, where “Remote in” will connect to it.</div>}
      {st?.installed && !st?.nodeId && <div className="hint">Installed, but the bay hasn’t reported to the server yet. Give it a minute and press Refresh. If it stays like this, antivirus or Smart App Control may be removing the agent — tell the Tee24 team which this bay has.</div>}
      {!st?.installed && <div className="hint">Press the button, then click <b>Yes</b> on the one Windows permission prompt. That approval also tells Windows Defender to keep the agent. Nothing else is needed, and you only do this once on this bay.</div>}
    </div>
  );
}

// ---------- Customer lockdown ----------

type LockdownStatus = { supported: boolean; userPolicies: boolean; winKeysDisabled: boolean; on: boolean };

function Lockdown() {
  const [st, setSt] = useState<LockdownStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function refresh() {
    const r = await kiosk.adminLockdownStatus();
    if (!isErr(r)) setSt(r as LockdownStatus);
  }
  useEffect(() => { refresh(); }, []);

  async function toggle(on: boolean) {
    if (on && !confirm('Lock this computer down for customers? Ctrl+Alt+Del will only offer Cancel, and both Windows keys stop working after the next restart. Staff can still open Start with Ctrl+Esc and use these Settings.')) return;
    setBusy(true); setErr(null); setNote(null);
    const r = await kiosk.adminLockdownSet(on);
    setBusy(false);
    if (isErr(r)) return setErr(r.error);
    setSt(r as LockdownStatus);
    setNote(on
      ? 'Lockdown on. Ctrl+Alt+Del and Win+shortcuts are restricted now; the Windows keys go dead at the next restart or sign-out.'
      : 'Lockdown off. Ctrl+Alt+Del options are back; the Windows keys work again after the next restart or sign-out.');
  }

  const partial = !!st && st.userPolicies !== st.winKeysDisabled;
  return (
    <div className="stack">
    <div className="card stack">
      <div>
        <div className="card-title">Exit to the Windows desktop</div>
        <div className="card-sub">Closes the kiosk so staff can use the computer normally. GSPro is left as it is. The kiosk starts again at the next sign-in, or from the Start menu.</div>
      </div>
      <div className="row">
        <button className="btn btn-danger" onClick={() => { if (confirm('Close the Tee24 Kiosk and go to the Windows desktop?')) kiosk.adminQuit(); }}>Close kiosk and go to desktop</button>
        <button className="btn btn-ghost" onClick={() => kiosk.adminRestart()}>Restart kiosk</button>
      </div>
    </div>
    <div className="card stack">
      <div>
        <div className="card-title">Customer lockdown</div>
        <div className="card-sub">
          Makes it hard for customers to leave the kiosk or GSPro. Windows won’t let an app block the Windows key or Ctrl+Alt+Del itself, so this changes Windows settings instead (one permission prompt, fully reversible). Staff keep access through these Settings, remote support, and <b>Ctrl+Esc</b> for the Start menu.
        </div>
      </div>
      {!st ? (
        <div className="row muted"><span className="spinner" /> Checking…</div>
      ) : (
        <dl className="kv">
          <dt>Ctrl+Alt+Del</dt>
          <dd>{st.userPolicies ? <span className="badge badge-ok"><span className="dot" /> Cancel only — no Task Manager, Lock, Sign out, Switch user or power</span> : <span className="badge badge-warn">Normal</span>}</dd>
          <dt>Win+shortcuts</dt>
          <dd>{st.userPolicies ? <span className="badge badge-ok"><span className="dot" /> Off (Win+D, Win+E, Win+R…)</span> : <span className="badge badge-warn">Normal</span>}</dd>
          <dt>Windows keys</dt>
          <dd>{st.winKeysDisabled ? <span className="badge badge-ok"><span className="dot" /> Disabled (from next sign-in)</span> : <span className="badge badge-warn">Enabled</span>}</dd>
        </dl>
      )}
      {partial && <div className="hint">Only part of the lockdown is in place. Press the button to apply it fully, or turn it off.</div>}
      {note && <div className="success">{note}</div>}
      {err && <div className="error">{err}</div>}
      <div className="row">
        {!st?.on
          ? <button className="btn btn-primary" disabled={busy || !st?.supported} onClick={() => toggle(true)}>{busy ? <span className="spinner" /> : 'Turn lockdown on'}</button>
          : <button className="btn btn-danger" disabled={busy} onClick={() => toggle(false)}>{busy ? <span className="spinner" /> : 'Turn lockdown off'}</button>}
        <button className="btn btn-ghost" disabled={busy} onClick={refresh}>Refresh</button>
      </div>
      <div className="hint">
        Windows will ask for permission (UAC). The Ctrl+Alt+Del and Win+shortcut changes apply immediately; the Windows keys themselves are read at sign-in, so they stop working after the next restart (the regular maintenance restart is enough).
        Not covered: Ctrl+Esc (Start), Alt+Tab and the physical power button — a full lock-out needs Windows Assigned Access, which also blocks GSPro’s own windows.
      </div>
    </div>
    </div>
  );
}

// ---------- PC cleanup (remove preinstalled apps, tune Windows for GSPro) ----------

function PcCleanup({ state }: { state: KioskState }) {
  const [st, setSt] = useState<PcSetupStatus | null>(null);
  // Group ids the admin has unticked; everything found is removed by default.
  const [skip, setSkip] = useState<string[]>([]);
  const [tune, setTune] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  async function refresh() {
    setErr(null);
    const r = await kiosk.adminPcSetupStatus();
    if (isErr(r)) return setErr(r.error);
    setSt(r as PcSetupStatus);
  }
  useEffect(() => {
    refresh();
    return kiosk.onProgress(setProgress);
  }, []);

  const groups = (st?.groups ?? []).filter((g) => g.apps.length > 0 && !skip.includes(g.id));
  const appCount = groups.reduce((n, g) => n + g.apps.length, 0);
  const steps = (st?.tune ?? []).filter((t) => t.applicable);
  const tuneLeft = steps.filter((t) => !t.on).length;
  const willTune = tune && tuneLeft > 0;
  const gsproOpen = state.launcher.running;

  async function run() {
    const parts = [
      appCount > 0 ? `remove ${appCount} app${appCount === 1 ? '' : 's'} from this computer for every Windows account` : '',
      willTune ? 'change Windows settings for GSPro' : '',
    ].filter(Boolean);
    const note = appCount > 0 ? ' Removed apps can only be put back from Microsoft Store.' : '';
    if (!confirm(`This will ${parts.join(' and ')}.${note} Continue?`)) return;
    setBusy(true); setErr(null); setDone(null); setProblems([]);
    const r = await kiosk.adminPcSetupApply({ groups: appCount > 0 ? groups.map((g) => g.id) : [], tune: willTune });
    setBusy(false); setProgress(null);
    if (isErr(r)) return setErr(r.error);
    const res = r as PcSetupResult;
    setSt(res.status);
    setDone([
      res.removed.length ? `Removed ${res.removed.length} app${res.removed.length === 1 ? '' : 's'}: ${res.removed.join(', ')}.` : '',
      res.tuned.length ? `Windows tuned: ${res.tuned.join('; ')}. Restart Windows for all of it to take effect.` : '',
    ].filter(Boolean));
    setProblems([
      ...res.skipped.map((s) => `Skipped “${s.label}”: ${s.reason}.`),
      ...res.failed.map((f) => `Could not finish “${f.label}”: ${f.error}`),
    ]);
  }

  async function undo() {
    if (!confirm('Put the Windows settings back to how they were before the tuning? Removed apps are not reinstalled.')) return;
    setBusy(true); setErr(null); setDone(null); setProblems([]);
    const r = await kiosk.adminPcSetupUndo();
    setBusy(false); setProgress(null);
    if (isErr(r)) return setErr(r.error);
    const res = r as PcSetupUndoResult;
    setSt(res.status);
    setTune(false);
    setDone([`Windows settings restored (${res.restored}). Restart Windows for all of it to take effect.`]);
    setProblems(res.failed.map((f) => `Could not restore ${f.label}: ${f.error}`));
  }

  return (
    <div className="stack">
      <div className="card stack">
        <div>
          <div className="card-title">Remove preinstalled apps</div>
          <div className="card-sub">
            Removes the apps Windows and the PC maker install that a bay never uses. Only the apps listed here are touched; untick a group to keep it.
          </div>
        </div>
        {!st ? (
          <div className="row muted"><span className="spinner" /> Checking this computer…</div>
        ) : (
          st.groups.map((g) => (
            <label key={g.id} className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
              <input
                type="checkbox"
                style={{ width: 22, height: 22, marginTop: 2, flex: 'none' }}
                disabled={busy || g.apps.length === 0}
                checked={g.apps.length > 0 && !skip.includes(g.id)}
                onChange={(e) => setSkip((s) => (e.target.checked ? s.filter((x) => x !== g.id) : [...s, g.id]))}
              />
              <span>
                <strong>{g.label}</strong>{g.apps.length > 0 && <span className="muted"> · {g.apps.length}</span>}
                <br />
                <span className="muted">{g.apps.length > 0 ? g.apps.join(', ') : 'Nothing left to remove'}</span>
              </span>
            </label>
          ))
        )}
        <div className="hint">
          Always kept: NVIDIA software, Xbox Game Bar and Game Mode, OMEN Gaming Hub, HP support and diagnostics, audio and video codecs, Microsoft Store, Edge, OneDrive, Notepad, Terminal, Snipping Tool, Quick Assist and Windows Security.
          Removing Microsoft 365 can take several minutes.
        </div>
      </div>

      <div className="card stack">
        <div>
          <div className="card-title">Tune Windows for GSPro</div>
          <div className="card-sub">
            Sets Windows up to run only the kiosk, the launch monitor software and GSPro. Every change here can be undone.
          </div>
        </div>
        {steps.map((t) => (
          <div key={t.id} className="row" style={{ gap: 10 }}>
            {t.on ? <span className="badge badge-ok"><span className="dot" /> Done</span> : <span className="badge badge-warn">Not set</span>}
            <span>{t.label}</span>
          </div>
        ))}
        <label className="row" style={{ gap: 10 }}>
          <input type="checkbox" style={{ width: 22, height: 22 }} disabled={busy || tuneLeft === 0} checked={willTune} onChange={(e) => setTune(e.target.checked)} />
          <span className="muted">{tuneLeft === 0 ? 'All tuning is in place' : `Apply the ${tuneLeft} setting${tuneLeft === 1 ? '' : 's'} not yet in place`}</span>
        </label>
      </div>

      {progress && busy && <div className="row muted"><span className="spinner" /> {progress}</div>}
      {done?.map((d) => <div key={d} className="success">{d}</div>)}
      {problems.map((p) => <div key={p} className="error">{p}</div>)}
      {err && <div className="error">{err}</div>}
      <div className="row">
        <button className="btn btn-primary" disabled={busy || !st || gsproOpen || (appCount === 0 && !willTune)} onClick={run}>
          {busy ? <span className="spinner" /> : 'Clean up this PC'}
        </button>
        {st?.canUndo && <button className="btn btn-danger" disabled={busy || gsproOpen} onClick={undo}>Undo tuning</button>}
        <button className="btn btn-ghost" disabled={busy} onClick={refresh}>Refresh</button>
        {gsproOpen && <span className="muted">Close GSPro first.</span>}
      </div>
      <div className="hint">
        Windows will ask for permission (UAC) once. Run it again after a big Windows update, which can bring some of these apps back.
        Not changed: Windows Update, Windows Security, and the memory service (SysMain) that an 8 GB bay PC relies on.
      </div>
    </div>
  );
}

// ---------- App & updates ----------

function AppUpdates({ state }: { state: KioskState }) {
  const [phase, setPhase] = useState<UpdatePhase | null>(null);
  const [apiUrl, setApiUrl] = useState(state.settings.apiBaseUrl);
  const [openAtLogin, setOpenAtLogin] = useState(state.settings.openAtLogin);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => kiosk.onUpdate((p) => setPhase(p as UpdatePhase)), []);

  async function save() {
    const r = await kiosk.adminSaveLocal({ apiBaseUrl: apiUrl.trim().replace(/\/+$/, ''), openAtLogin });
    setMsg(isErr(r) ? r.error : 'Saved.');
  }

  return (
    <div className="stack">
      <div className="card stack">
        <div>
          <div className="card-title">Tee24 Bay Kiosk v{state.version}</div>
          <div className="card-sub">The kiosk checks for updates every time it starts (retrying until it is online) and every few hours after that. Updates install on their own whenever nobody is playing.</div>
        </div>
        {phase && (
          <div className="muted">
            {phase.phase === 'checking' && 'Checking for updates…'}
            {phase.phase === 'none' && 'You’re on the latest version.'}
            {phase.phase === 'downloading' && `Downloading update… ${phase.percent}%`}
            {phase.phase === 'ready' && `Version ${phase.version} is downloaded and will install once the bay is free.`}
            {phase.phase === 'installing' && 'Installing — the kiosk will restart.'}
            {phase.phase === 'refused' && `Version ${phase.version} is downloaded, but Windows would not start its installer (Smart App Control). The kiosk stays on v${state.version} and tries again every hour.`}
            {phase.phase === 'error' && `Update check failed: ${phase.message}`}
          </div>
        )}
        <div className="row">
          <button className="btn" onClick={() => kiosk.adminCheckUpdates()}>Check for updates now</button>
          <button className="btn btn-ghost" onClick={() => kiosk.adminRestart()}>Restart kiosk</button>
          <button className="btn btn-ghost" onClick={() => { if (confirm('Quit the kiosk? It will start again at next login.')) kiosk.adminQuit(); }}>Quit to Windows</button>
        </div>
      </div>

      <div className="card stack">
        <div className="card-title">Startup</div>
        <label className="row" style={{ cursor: 'pointer' }}>
          <input type="checkbox" checked={openAtLogin} onChange={(e) => setOpenAtLogin(e.target.checked)} style={{ width: 22, height: 22 }} />
          Open the kiosk automatically when Windows starts
        </label>
        <div className="field">
          <label className="label">Server</label>
          <input className="input" value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} />
          <div className="hint">Leave as https://reservations.tee24.golf unless told otherwise.</div>
        </div>
        {msg && <div className="success">{msg}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-primary" onClick={save}>Save</button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Status</div>
        <dl className="kv" style={{ marginTop: 10 }}>
          <dt>Connection</dt><dd>{state.online ? 'Connected' : `Offline${state.lastError ? ` — ${state.lastError}` : ''}`}</dd>
          <dt>Last sync</dt><dd>{state.lastPollAt ? new Date(state.lastPollAt).toLocaleTimeString() : '—'}</dd>
          <dt>Kiosk reservations</dt><dd>{state.status?.location.bayAppEnabled ? 'On for this location' : 'Off for this location (turn on in admin → Settings → Bay kiosk)'}</dd>
          <dt>Clock offset</dt><dd>{Math.round(state.serverOffsetMs / 1000)}s vs server</dd>
          <dt>Staff shortcut</dt><dd>Ctrl + Shift + T brings this screen over GSPro</dd>
        </dl>
      </div>
    </div>
  );
}
