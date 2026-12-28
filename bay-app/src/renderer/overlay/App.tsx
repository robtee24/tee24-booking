import { useEffect, useState } from 'react';
import { kiosk, useKioskState, useServerNow, formatCountdown, formatTime, bookingName } from '../shared/bridge';
import { reservationSignOutEnds, minutesLeft } from '../shared/signout';
import { durationLabel } from '../shared/PhonePad';
import type { Booking, KioskState } from '../shared/types';
import { TroubleshootFlow } from '../shared/TroubleshootFlow';
import { ScheduleView } from '../shared/ScheduleView';
import { ExportFlow } from '../shared/ExportFlow';
import { LeagueOverlay } from './LeagueOverlay';
import { PlayersFlow } from './PlayersFlow';
import { SignInFlow } from './SignInFlow';
import { ExtendFlow } from './ExtendFlow';
import { Logo } from '../shared/Logo';
import { CloseIcon } from '../shared/Icons';

/**
 * Transparent always-on-top overlay. Shows exactly one modal at a time, driven
 * by main's state machine: sign-in (Play, or a reservation starting) → upcoming →
 * more time (five minutes left) → help/schedule/export (user-initiated).
 */
export function App() {
  const state = useKioskState();
  const now = useServerNow(state?.serverOffsetMs ?? 0);
  if (!state || state.overlay.mode === 'none') return null;

  const { mode, booking, deadline } = state.overlay;
  const tz = state.status?.location.timezone;

  return (
    <div className="overlay">
      {mode === 'signin' && state.signin && <SignInFlow prompt={state.signin} booking={booking} deadline={deadline} now={now} tz={tz} state={state} />}
      {mode === 'upcoming' && booking && <Upcoming booking={booking} now={now} tz={tz} state={state} />}
      {mode === 'extend' && state.extend && <ExtendFlow prompt={state.extend} now={now} tz={tz} bayNumber={state.settings.bayNumber ?? null} />}
      {mode === 'help' && (
        <Modal title="Help" eyebrow="Troubleshooting" wide onClose={() => kiosk.openOverlay('none')}>
          <TroubleshootFlow startAt="entry" />
        </Modal>
      )}
      {mode === 'schedule' && (
        <Modal title={`Bay ${state.settings.bayNumber ?? ''} schedule`} eyebrow={state.settings.locationName ?? 'Tee24'} wide onClose={() => kiosk.openOverlay('none')}>
          <ScheduleView serverOffsetMs={state.serverOffsetMs} />
        </Modal>
      )}
      {mode === 'export' && (
        <Modal title="Send your shot data" eyebrow="GSPro export → Tee24" wide onClose={() => kiosk.openOverlay('none')}>
          <ExportFlow currentBooking={state.status?.currentBooking ?? null} onClose={() => kiosk.openOverlay('none')} />
        </Modal>
      )}
      {mode === 'league' && <LeagueOverlay onClose={() => kiosk.openOverlay('none')} />}
      {mode === 'signout' && <SignOutConfirm state={state} now={now} tz={tz} />}
      {mode === 'idle' && deadline && <IdleWarning deadline={deadline} minutes={state.settings.idleCloseMinutes} />}
      {mode === 'restart' && deadline && <RestartNotice deadline={deadline} />}
      {mode === 'players' && (state.players.alert || state.players.done) && (
        <PlayersFlow
          alert={(state.players.alert ?? state.players.done)!}
          done={!state.players.alert && !!state.players.done}
          allowance={state.players.allowance}
          booking={booking}
          session={state.session}
        />
      )}
    </div>
  );
}

// ---------- Idle: no input for a while; GSPro closes unless someone taps ----------

function IdleWarning({ deadline, minutes }: { deadline: string; minutes: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = new Date(deadline).getTime() - now;
  return (
    <div className="modal" style={{ textAlign: 'center' }}>
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">Still playing?</div>
        <h1>No activity for {minutes} {minutes === 1 ? 'minute' : 'minutes'}</h1>
        <p>GSPro will close and this bay will reset unless someone taps the screen or moves the mouse.</p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <div className={`countdown-big ${left < 15_000 ? 'bad' : 'warn'}`}>{formatCountdown(left)}</div>
        <div className="tiny" style={{ marginTop: 6 }}>until GSPro closes</div>
      </div>
      <div className="modal-foot" style={{ justifyContent: 'center' }}>
        <button className="btn btn-primary btn-lg" onClick={() => kiosk.openOverlay('none')}>
          Keep playing
        </button>
      </div>
    </div>
  );
}

// ---------- Sign out: one confirmation, because it cancels the time they have left and closes GSPro mid-round ----------

/**
 * Up after Sign Out is pressed, in the game strip or on the home screen.
 * Nothing happens until they answer. When they are on a reservation that is
 * still running it says until when, and that signing out cancels the rest of
 * it. "Yes" does what the inactivity close does: everyone is signed out, GSPro
 * and the launch monitor close and the home screen comes back.
 */
function SignOutConfirm({ state, now, tz }: { state: KioskState; now: number; tz?: string }) {
  const [busy, setBusy] = useState(false);
  const name = state.session?.firstName ?? null;
  const playing = state.launcher.running;
  const ends = reservationSignOutEnds(state.session, state.status?.currentBooking, now);
  const minsLeft = ends ? minutesLeft(ends, now) : 0;
  const closes = playing ? 'GSPro and the launch monitor close and the bay goes back to the home screen. A round in progress is not saved.' : '';
  return (
    <div className="modal modal-signout" style={{ textAlign: 'center' }}>
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">Sign out{state.settings.bayNumber ? ` · Bay ${state.settings.bayNumber}` : ''}</div>
        <h1>{ends ? 'Signing out cancels your reservation' : 'Sign out?'}</h1>
        {ends ? (
          <p>
            Your reservation runs until <b>{formatTime(ends.end, tz)}</b>. If you sign out now, the <b>{durationLabel(minsLeft)}</b> you have left {minsLeft === 1 ? 'is' : 'are'} cancelled and the
            bay is opened for the next member. {closes}
          </p>
        ) : (
          <p>
            {name ? `This signs ${name} out of this bay. ` : ''}
            {closes || 'The bay is then free for the next member.'}
          </p>
        )}
      </div>
      <div className="modal-foot signout-foot">
        <button className="btn btn-lg" disabled={busy} onClick={() => kiosk.openOverlay('none')}>
          {playing ? 'No, keep playing' : 'No, stay signed in'}
        </button>
        <button
          className="btn btn-primary btn-lg"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void kiosk.signOut();
          }}
        >
          {busy ? <span className="spinner" /> : null} {ends ? 'Yes, sign me out and cancel my remaining time' : 'Yes, sign me out'}
        </button>
      </div>
    </div>
  );
}

// ---------- Restart: maintenance reboot after every Nth inactivity close ----------

function RestartNotice({ deadline }: { deadline: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, new Date(deadline).getTime() - now);
  return (
    <div className="modal" style={{ textAlign: 'center' }}>
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">Bay maintenance</div>
        <h1>This computer is restarting</h1>
        <p>A quick restart keeps the simulator running smoothly. The bay will be back on this screen in about a minute.</p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <div className={`countdown-big ${left < 10_000 ? 'bad' : 'warn'}`}>{formatCountdown(left)}</div>
        <div className="tiny" style={{ marginTop: 6 }}>until Windows restarts</div>
      </div>
      <div className="modal-foot" style={{ justifyContent: 'center' }}>
        <button className="btn btn-lg" onClick={() => kiosk.cancelRestart()}>
          Cancel — I’m about to play
        </button>
      </div>
    </div>
  );
}

export function Modal({ title, eyebrow, children, onClose, wide, footer, logo }: { title: string; eyebrow?: string; children: React.ReactNode; onClose?: () => void; wide?: boolean; footer?: React.ReactNode; logo?: boolean }) {
  return (
    <div className={`modal ${wide ? 'modal-wide' : ''}`}>
      <div className="modal-head row between" style={{ alignItems: 'flex-start' }}>
        <div className="row" style={{ gap: 14, alignItems: 'center' }}>
          {logo && <Logo height={40} />}
          <div>
            {eyebrow && <div className="eyebrow">{eyebrow}</div>}
            <h1>{title}</h1>
          </div>
        </div>
        {onClose && (
          <button className="btn btn-ghost" onClick={onClose} aria-label="Close"><CloseIcon size={26} /></button>
        )}
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </div>
  );
}

// ---------- Upcoming: heads-up N minutes before a reservation ----------

function Upcoming({ booking, now, tz, state }: { booking: Booking; now: number; tz?: string; state: KioskState }) {
  const left = new Date(booking.start).getTime() - now;
  const mins = Math.max(1, Math.ceil(left / 60_000));
  const name = bookingName(booking);
  const locks = !!state.status?.location.bayAppEnabled;
  return (
    <div className="modal">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">Heads up</div>
        <h1>A reservation starts in {mins} {mins === 1 ? 'minute' : 'minutes'}</h1>
        <p>
          {name} has this bay from {formatTime(booking.start, tz)} to {formatTime(booking.end, tz)}.
          {locks ? ` This screen locks at ${formatTime(booking.start, tz)}, when the reservation starts.` : ''} Please wrap up your round so the bay is ready on time.
        </p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <div className={`countdown-big ${left < 120_000 ? 'bad' : left < 300_000 ? 'warn' : ''}`}>{formatCountdown(left)}</div>
        <div className="tiny" style={{ marginTop: 6 }}>{locks ? 'until the screen locks for this reservation' : 'until the reservation starts'}</div>
      </div>
      <div className="modal-foot" style={{ justifyContent: 'center' }}>
        <button className="btn btn-primary btn-lg" onClick={() => kiosk.acceptUpcoming(booking.id)}>
          Got it — show a countdown
        </button>
      </div>
    </div>
  );
}
