import { useEffect, useState } from 'react';
import { kiosk, isErr, formatCountdown, formatTime, bookingName } from '../shared/bridge';
import type { ExtendPrompt } from '../shared/types';
import { durationLabel } from '../shared/PhonePad';
import { CheckIcon } from '../shared/Icons';

/**
 * "You have 5 minutes left on your reservation. Would you like to extend?"
 *
 * Shown by main with five minutes left on the reservation being played, when
 * there is room after it. The server sends what can be added: 15 minute steps,
 * up to three hours more or up to the next reservation on the bay. The time is
 * chosen with the − and + buttons, and the new end time is always on screen.
 *
 * "No thanks" changes nothing. Once time is added the modal says until when,
 * and closes by itself.
 */
export function ExtendFlow({ prompt, now, tz, bayNumber }: { prompt: ExtendPrompt; now: number; tz?: string; bayNumber: number | null }) {
  const { options } = prompt;
  const [minutes, setMinutes] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // A new question (the reservation has a new end) starts from the top.
  useEffect(() => {
    setMinutes(null);
    setErr(null);
    setBusy(false);
  }, [prompt.bookingId, prompt.end]);

  if (prompt.extendedTo) {
    return (
      <div className="modal" style={{ textAlign: 'center', padding: 48 }}>
        <div style={{ width: 88, height: 88, borderRadius: '50%', background: 'rgba(34,197,94,0.18)', color: '#86efac', display: 'grid', placeItems: 'center', margin: '0 auto 20px' }}>
          <CheckIcon size={44} />
        </div>
        <h1 style={{ fontSize: 34, fontWeight: 800 }}>You’re extended until {formatTime(prompt.extendedTo, tz)}</h1>
        <p className="muted" style={{ marginTop: 10, fontSize: 20 }}>Enjoy the extra time.</p>
        <div className="modal-foot" style={{ justifyContent: 'center', marginTop: 28 }}>
          <button className="btn btn-primary btn-lg" onClick={() => kiosk.extendDismiss()}>Back to the game</button>
        </div>
      </div>
    );
  }
  if (!options.length) return null;

  // Half an hour to start with, when there is room for it. What can be added may shrink while the
  // modal is up (someone reserves the bay): the choice then drops to the most that is left.
  const fallback = (options.find((o) => o.minutes === 30) ?? options[0]).minutes;
  const wanted = minutes ?? fallback;
  const index = Math.max(0, options.reduce((best, o, i) => (o.minutes <= wanted ? i : best), 0));
  const choice = options[index];
  const most = options[options.length - 1];
  const left = new Date(prompt.end).getTime() - now;
  const minsLeft = Math.max(1, Math.ceil(left / 60_000));

  async function extend() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    // On success main swaps this for the "you're extended" note above.
    const r = await kiosk.extendReservation(choice.minutes);
    setBusy(false);
    if (isErr(r)) setErr(r.error);
  }

  return (
    <div className="modal">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">{bayNumber ? `Bay ${bayNumber} · ` : ''}Your reservation ends at {formatTime(prompt.end, tz)}</div>
        <h1>You have {minsLeft} {minsLeft === 1 ? 'minute' : 'minutes'} left on your reservation</h1>
        <p>
          Would you like to extend?{' '}
          {prompt.next
            ? `${bookingName(prompt.next)} has this bay at ${formatTime(prompt.next.start, tz)}, so you can add up to ${durationLabel(most.minutes)}.`
            : `You can add up to ${durationLabel(most.minutes)}.`}
        </p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <div className="stepper">
          <button className="stepper-btn" aria-label="15 minutes less" disabled={busy || index === 0} onClick={() => { setErr(null); setMinutes(options[index - 1].minutes); }}>
            −
          </button>
          <div className="stepper-value">
            <strong>{durationLabel(choice.minutes)}</strong>
            <span>
              play until <b>{formatTime(choice.end, tz)}</b>
            </span>
          </div>
          <button className="stepper-btn" aria-label="15 minutes more" disabled={busy || index === options.length - 1} onClick={() => { setErr(null); setMinutes(options[index + 1].minutes); }}>
            +
          </button>
        </div>
        <div className="tiny" style={{ marginTop: 14 }}>
          {formatCountdown(left)} left on your reservation
        </div>
        {err && <div className="error modal-error">{err}</div>}
      </div>
      <div className="modal-foot" style={{ justifyContent: 'center' }}>
        <button className="btn btn-lg" disabled={busy} onClick={() => kiosk.extendDismiss()}>
          No thanks
        </button>
        <button className="btn btn-primary btn-lg" disabled={busy} onClick={extend}>
          {busy ? <span className="spinner" /> : null} Add {durationLabel(choice.minutes)}
        </button>
      </div>
    </div>
  );
}
