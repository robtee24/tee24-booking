import { useEffect, useRef, type ReactNode } from 'react';
import { formatPhoneInput } from './bridge';
import { DeleteIcon } from './Icons';

/**
 * Phone number field with an on-screen keypad (the bays have a touch screen and
 * a mouse; a keyboard is not always within reach). The green key submits.
 *
 * A keyboard works too, wherever the focus happens to be: keys are read from
 * the window, not from the field. Tapping a keypad button used to move the
 * focus onto that button, after which typed digits were lost and Enter pressed
 * the button again. The field is display-only and the buttons never take focus.
 */
export function PhonePad({
  phone,
  onChange,
  onSubmit,
  busy,
  submitIcon,
  submitLabel,
}: {
  phone: string;
  onChange: (digits: string) => void;
  onSubmit: () => void;
  busy?: boolean;
  submitIcon: ReactNode;
  submitLabel: string;
}) {
  const digits = phone.replace(/\D/g, '');
  function key(k: string) {
    if (k === 'del') return onChange(digits.slice(0, -1));
    onChange((digits + k).slice(0, 10));
  }

  // The listener is attached once; it reads the latest props through this ref.
  const live = useRef({ digits, busy, onChange, onSubmit });
  live.current = { digits, busy, onChange, onSubmit };
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const c = live.current;
      if (/^[0-9]$/.test(e.key)) c.onChange((c.digits + e.key).slice(0, 10));
      else if (e.key === 'Backspace') c.onChange(c.digits.slice(0, -1));
      else if (e.key === 'Delete') c.onChange('');
      else if (e.key === 'Enter') {
        if (!c.busy && c.digits.length === 10) c.onSubmit();
      } else return;
      // Also keeps Enter from pressing whichever button was clicked last.
      e.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const noFocus = { tabIndex: -1, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault() };
  return (
    <>
      <div style={{ maxWidth: 380, margin: '0 auto' }}>
        <input className="input input-xl phone-display" readOnly tabIndex={-1} placeholder="(555) 555-5555" value={formatPhoneInput(phone)} />
      </div>
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button key={k} className="key" {...noFocus} onClick={() => key(k)}>{k}</button>
        ))}
        <button className="key" {...noFocus} onClick={() => key('del')} aria-label="Delete"><DeleteIcon size={26} /></button>
        <button className="key" {...noFocus} onClick={() => key('0')}>0</button>
        <button className="key key-go" {...noFocus} disabled={busy || digits.length < 10} onClick={onSubmit} aria-label={submitLabel}>
          {busy ? <span className="spinner" /> : submitIcon}
        </button>
      </div>
    </>
  );
}

/** "30 minutes", "1 hour", "1 hr 30 min", "47 minutes". Mixed ones are abbreviated to stay on one line. */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  if (!m) return `${h} ${h === 1 ? 'hour' : 'hours'}`;
  return `${h} hr ${m} min`;
}

export function dollars(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}
