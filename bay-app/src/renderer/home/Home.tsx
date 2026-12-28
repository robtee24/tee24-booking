import { useEffect, useState } from 'react';
import { kiosk, isErr, useServerNow, formatCountdown } from '../shared/bridge';
import type { KioskState } from '../shared/types';
import { PlayIcon, WrenchIcon, GearIcon, HelpIcon, CalendarIcon } from '../shared/Icons';
import { Logo } from '../shared/Logo';
import { AppBanner } from './AppBanner';
import { TodaySchedule } from './TodaySchedule';
import { OutOfOrder, EnableBay } from './OutOfOrder';
import { UpdateNotice, type UpdateOffer } from './UpdateNotice';

export function Home({ state, update, onSetupHelp, onSettings }: { state: KioskState; update: UpdateOffer; onSetupHelp: () => void; onSettings: () => void }) {
  const [launching, setLaunching] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const now = useServerNow(state.serverOffsetMs);
  const s = state.settings;
  const bayLabel = s.bayName ? `Bay ${s.bayNumber} · ${s.bayName}` : `Bay ${s.bayNumber}`;
  const running = state.launcher.running;

  // A start that fails after Play has returned (GSPro never appeared, or closed
  // while starting) only arrives through the state stream. It used to be dropped,
  // so the tile went from "Starting GSPro…" back to "Play" with no explanation.
  const launchErr = state.launcher.lastError;
  useEffect(() => {
    if (!launchErr || running) return;
    setErr(launchErr);
    // Nobody is helped by last night's failure still being on screen in the morning.
    const t = setTimeout(() => setErr((e) => (e === launchErr ? null : e)), 10 * 60_000);
    return () => clearTimeout(t);
  }, [launchErr, running]);

  /**
   * Play starts GSPro straight away. Where sign-in is switched on, main puts the
   * sign-in modal over the screen while GSPro loads, and closes GSPro again if
   * nobody signs in.
   */
  async function play() {
    if (launching) return;
    setLaunching(true);
    setErr(null);
    const r = await kiosk.play();
    setLaunching(false);
    if (isErr(r)) return setErr(r.error);
    const st = r as KioskState['launcher'];
    if (st.lastError && !st.running) setErr(st.lastError);
    else if (st.lastError) setErr(`GSPro started. Launch monitor: ${st.lastError}`);
  }

  const cd = state.countdown;
  const cdLeft = cd ? new Date(cd.until).getTime() - now : null;
  // Play pressed, GSPro process not seen yet: keep the home screen up with a status.
  const starting = running && !state.launcher.gsproPid;
  const signingOut = state.signingOut;
  const busy = launching || starting || signingOut;
  // Signed in with GSPro closed: they unlocked a reservation from this screen, or closed GSPro themselves.
  const session = !running && !signingOut ? state.session : null;
  // Marked disabled in the admin console: this screen says Out of Order until the bay is enabled again.
  const outOfOrder = !!state.status?.bay.disabled;

  return (
    <div className="home">
      <div className="home-top">
        <div className="brand">
          <Logo height={64} />
          <div>
            <div>{s.locationName ?? 'Tee24'}</div>
            <div className="tiny" style={{ fontWeight: 500 }}>{bayLabel}</div>
          </div>
        </div>
        <div className="row">
          {cd && cdLeft !== null && cdLeft > 0 && (
            <div className="badge badge-warn mono" style={{ fontSize: 15, padding: '8px 14px' }}>
              {cd.label} {formatCountdown(cdLeft)}
            </div>
          )}
          <button className="btn btn-ghost" onClick={() => kiosk.openOverlay('schedule')}>
            <CalendarIcon size={20} /> Schedule
          </button>
          <button className="btn btn-ghost" onClick={() => kiosk.openOverlay('help')}>
            <HelpIcon size={20} /> Help
          </button>
          <button className="gear" onClick={onSettings} title="Settings (admins)" aria-label="Settings">
            <GearIcon size={24} />
          </button>
        </div>
      </div>

      <div className="home-center">
        {outOfOrder ? (
          <OutOfOrder />
        ) : (
        <div style={{ width: 'min(980px, 100%)' }}>
          <AppBanner />
          <div className="home-actions">
            <button className="tile tile-play" onClick={play} disabled={busy}>
              <span className="tile-icon">{busy ? <span className="spinner" /> : <PlayIcon size={34} />}</span>
              <h2>{signingOut ? (state.closingUnsigned ? 'Closing GSPro…' : 'Signing out…') : starting ? 'Starting GSPro…' : 'Play'}</h2>
              <p>
                {signingOut
                  ? state.closingUnsigned
                    ? 'Nobody signed in. Play is ready again in a few seconds.'
                    : 'Closing GSPro and the launch monitor. Play is ready again in a few seconds.'
                  : starting
                    ? 'This can take up to a minute. The screen switches to GSPro as soon as it opens.'
                    : /IDRAMonitor\.exe$/i.test(s.launchMonitorPath) ? 'Starts GSPro with the IDRA launch monitor.' : 'Starts the launch monitor and GSPro.'}
              </p>
            </button>
            <button className="tile" onClick={onSetupHelp}>
              <span className="tile-icon"><WrenchIcon size={30} /></span>
              <h2>Setup Help</h2>
              <p>Bay setup walkthrough and the troubleshooting guide.</p>
            </button>
          </div>
          {session && !err && (
            <div className="success row between" style={{ marginTop: 20 }}>
              <span>
                Signed in as <b>{session.firstName}{session.lastInitial ? ` ${session.lastInitial}.` : ''}</b>. Press Play to start.
              </span>
              <button className="btn" style={{ minHeight: 40, padding: '6px 16px', fontSize: 16 }} onClick={() => kiosk.openOverlay('signout')}>
                Sign out
              </button>
            </div>
          )}
          {err && <div className="error" style={{ marginTop: 20 }}>{err}</div>}
          {state.lastError && !state.online && (
            <div className="hint" style={{ marginTop: 14, textAlign: 'center' }}>Offline — reservations will sync when the connection returns.</div>
          )}
          <TodaySchedule now={now} bayNumber={s.bayNumber} refreshKey={`${running}|${state.status?.currentBooking?.id ?? ''}|${state.session?.id ?? ''}`} />
        </div>
        )}
      </div>

      {outOfOrder && <EnableBay bayLabel={bayLabel} />}

      <div className="home-bottom">
        <span>{state.online ? <span className="badge badge-ok"><span className="dot" /> Connected</span> : <span className="badge badge-bad"><span className="dot" /> Offline</span>}</span>
        <span className="home-bottom-right">
          <span>Tee24 Bay Kiosk v{state.version}</span>
          <UpdateNotice offer={update} version={state.version} />
        </span>
      </div>

    </div>
  );
}
