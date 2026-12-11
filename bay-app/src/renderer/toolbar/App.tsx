import { kiosk, useKioskState, useServerNow, formatCountdown } from '../shared/bridge';
import { HelpIcon, UploadIcon, TrophyIcon, SignOutIcon, ChevronIcon } from '../shared/Icons';

/** For the collapsed tab, which is too narrow for h:mm:ss. */
function shortCountdown(msLeft: number): string {
  const s = Math.max(0, Math.floor(msLeft / 1000));
  if (s < 3600) return formatCountdown(msLeft);
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/**
 * Floating Help / League / Export / Sign Out strip shown on the right edge while GSPro runs,
 * with the time left until the next reservation on this bay under the buttons
 * (there is no Schedule button in the game: that countdown is what players need from it).
 * The handle at the top tucks it away against the edge (it sits over GSPro's
 * game menu and minimap otherwise); the tab left behind brings it back.
 */
export function App() {
  const state = useKioskState();
  const now = useServerNow(state?.serverOffsetMs ?? 0);
  const cd = state?.countdown ?? null;
  // Export only makes sense on the practice range (that's where GSPro writes shot CSVs).
  const onRange = state?.screen.kind === 'range';
  const left = cd ? new Date(cd.until).getTime() - now : null;

  // Admin is in an IDRA tool: home is hidden, so this strip is the only way back.
  const m = state?.maintenance;
  if (m) {
    const label = m.tool === 'calibration' ? 'IDRA calibration' : 'IDRA updates';
    const where = m.tool === 'calibration' ? 'Calibration' : 'Updates';
    return (
      <div className="toolbar">
        <div className="maint">
          <div className="maint-eyebrow">Admin · Tee24 kiosk hidden</div>
          <div className="maint-title">{label}</div>
          <div className="maint-body">
            {m.viaLauncher
              ? <>In the GolfIn Launcher open <b>Settings</b>, then <b>{where}</b>. If the launcher is not showing, give it a few seconds or check the taskbar.</>
              : <>The {label.toLowerCase()} program is open. Finish there, then come back.</>}
          </div>
          <button className="btn btn-primary btn-block" onClick={() => kiosk.idraToolDone()}>Back to kiosk</button>
          <div className="maint-foot">Closes the GolfIn Launcher unless GSPro is running. Ctrl+Shift+T also returns.</div>
        </div>
      </div>
    );
  }

  const showCountdown = !!cd && left !== null && left > 0;

  // Collapsed: only a tab on the screen edge, so nothing covers GSPro's own menus.
  if (state?.toolbarCollapsed) {
    return (
      <div className="toolbar toolbar-collapsed">
        <button className="fab-tab" onClick={() => kiosk.setToolbarCollapsed(false)} title="Show the Tee24 buttons" aria-label="Show the Tee24 buttons">
          <ChevronIcon size={22} className="flip" />
          {showCountdown ? <b className={left! >= 3_600_000 ? 'long' : undefined}>{shortCountdown(left!)}</b> : <span>Menu</span>}
        </button>
      </div>
    );
  }

  return (
    <div className="toolbar">
      <button className="fab-handle" onClick={() => kiosk.setToolbarCollapsed(true)} title="Hide these buttons" aria-label="Hide these buttons">
        Hide
        <ChevronIcon size={18} />
      </button>
      <button className="fab fab-help" onClick={() => kiosk.openOverlay('help')} title="Help">
        <HelpIcon size={28} />
        Help
      </button>
      <button className="fab fab-league" onClick={() => kiosk.openOverlay('league')} title="Submit your league scorecard">
        <TrophyIcon size={26} />
        League
      </button>
      <button
        className="fab fab-export"
        disabled={!onRange}
        onClick={() => onRange && kiosk.openOverlay('export')}
        title={onRange ? 'Send your GSPro shot data to the Tee24 app or your email' : 'Export is available on the practice range'}
      >
        <UploadIcon size={26} />
        Export
      </button>
      <button className="fab fab-signout" onClick={() => kiosk.openOverlay('signout')} title="Sign out, close GSPro and return to the home screen">
        <SignOutIcon size={26} />
        Sign Out
      </button>
      {showCountdown && (
        <div className="fab fab-countdown" title={cd!.label}>
          {cd!.label}
          <b className={left! >= 3_600_000 ? 'long' : undefined}>{formatCountdown(left!)}</b>
        </div>
      )}
    </div>
  );
}
