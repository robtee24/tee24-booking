import { useEffect, useState } from 'react';
import { kiosk, isErr, formatCountdown, formatTime, bookingName } from '../shared/bridge';
import type { ExtendPrompt } from '../shared/types';
import { durationLabel } from '../shared/PhonePad';
import { CheckIcon } from '../shared/Icons';

/**
 * "Your reservation ends in 5 minutes. Would you like to extend?"
 *
 * Shown by main with five minutes left on the reservation being played, when
 * there is room after it. The server sends what can be added: 15 minute steps,
 * up to three hours more or up to the next reservation on the bay.
 *
 * Every choice is on screen at once, each with the time it runs to, and one
 * press adds it (the same layout as "How long would you like to play?" at
 * sign-in). Up to 1.5.11 this was a − / + stepper that started at 30 minutes:
 * four extensions in five were exactly that, and the owner asked for it to be
 * plain that more can be added (27 Dec 2026).
 *
 * "No thanks" changes nothing. Once time is added the modal says until when,
 * and closes by itself.
 */
export function ExtendFlow({ prompt, now, tz, bayNumber }: { prompt: ExtendPrompt; now: number; tz?: string; bayNumber: number | null }) {
  const { options } = prompt;
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // A new question (the reservation has a new end) starts from the top.
  useEffect(() => {
    setErr(null);
    setBusy(null);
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

  const most = options[options.length - 1];
  const left = new Date(prompt.end).getTime() - now;
  const minsLeft = Math.max(1, Math.ceil(left / 60_000));

  async function extend(minutes: number) {
    if (busy) return;
    setBusy(minutes);
    setErr(null);
    // On success main swaps this for the "you're extended" note above.
    const r = await kiosk.extendReservation(minutes);
    setBusy(null);
    if (isErr(r)) setErr(r.error);
  }

  return (
    <div className="modal modal-extend">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">{bayNumber ? `Bay ${bayNumber} · ` : ''}Your reservation ends at {formatTime(prompt.end, tz)}</div>
        <h1>Your reservation ends in {minsLeft} {minsLeft === 1 ? 'minute' : 'minutes'}</h1>
        <p>
          Would you like to extend? Choose how much time to add.{' '}
          {prompt.next
            ? `${bookingName(prompt.next)} has this bay at ${formatTime(prompt.next.start, tz)}, so you can add up to ${durationLabel(most.minutes)}.`
            : options.length > 1
              ? `You can add up to ${durationLabel(most.minutes)}.`
              : ''}
        </p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <div className={`dur-grid${options.length > 6 ? ' dur-grid-4' : ''}`}>
          {options.map((o) => (
            <button key={o.minutes} className="dur" disabled={busy !== null} onClick={() => extend(o.minutes)}>
              <strong>{busy === o.minutes ? <span className="spinner" /> : `+ ${durationLabel(o.minutes)}`}</strong>
              <span>
                play until <b>{formatTime(o.end, tz)}</b>
              </span>
            </button>
          ))}
        </div>
        <div className="tiny" style={{ marginTop: 14 }}>
          {formatCountdown(left)} left on your reservation
        </div>
        {err && <div className="error modal-error">{err}</div>}
      </div>
      <div className="modal-foot" style={{ justifyContent: 'center' }}>
        <button className="btn btn-lg" disabled={busy !== null} onClick={() => kiosk.extendDismiss()}>
          No thanks
        </button>
      </div>
    </div>
  );
}
