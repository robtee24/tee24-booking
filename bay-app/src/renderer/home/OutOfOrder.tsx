import { useState } from 'react';
import { kiosk, isErr } from '../shared/bridge';
import { AlertIcon, CheckIcon, LockIcon } from '../shared/Icons';
import { PhonePad } from '../shared/PhonePad';

/**
 * The middle of the home screen on a bay that is marked disabled in the admin
 * console (Scheduling → Bays): no Play, no schedule. The top bar keeps its
 * buttons, so Settings is still there for an admin.
 */
export function OutOfOrder() {
  return (
    <div className="ooo">
      <div className="ooo-icon"><AlertIcon size={56} /></div>
      <h1>Out of Order</h1>
      <p>The Tee24 Team is working hard to get this bay back online as soon as possible.</p>
    </div>
  );
}

/**
 * "Enable This Bay", at the bottom of the Out of Order screen. An admin's
 * phone number puts the bay back in service; the sign-in is used for this one
 * action and not kept (main: admin:enableBay). The home screen changes back by
 * itself as soon as the bay is enabled.
 */
export function EnableBay({ bayLabel }: { bayLabel: string }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function close() {
    if (busy) return;
    setOpen(false);
    setPhone('');
    setErr(null);
  }

  async function submit() {
    if (busy) return;
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) return setErr('Enter your 10-digit phone number.');
    setBusy(true);
    setErr(null);
    const r = await kiosk.enableBay(digits);
    setBusy(false);
    if (isErr(r)) {
      setPhone('');
      return setErr(r.error);
    }
    // Enabled: this screen is replaced by the normal home screen.
    setOpen(false);
    setPhone('');
  }

  return (
    <>
      <div className="ooo-enable">
        <button className="btn btn-lg" onClick={() => setOpen(true)}>
          <LockIcon size={22} /> Enable This Bay
        </button>
      </div>
      {open && (
        <div className="home-modal">
          <div className="modal" style={{ width: 'min(620px, calc(100vw - 48px))' }}>
            <div className="modal-head" style={{ textAlign: 'center' }}>
              <div className="eyebrow">{bayLabel} · Tee24 admins only</div>
              <h1>Enable This Bay</h1>
              <p>Enter the phone number on your Tee24 admin account to put this bay back in service.</p>
            </div>
            <div className="modal-body">
              <PhonePad
                phone={phone}
                onChange={(d) => {
                  setPhone(d);
                  setErr(null);
                }}
                onSubmit={submit}
                busy={busy}
                submitIcon={<CheckIcon size={30} />}
                submitLabel="Sign in and enable this bay"
              />
              {err && <div className="error" style={{ marginTop: 18, textAlign: 'center' }}>{err}</div>}
            </div>
            <div className="modal-foot" style={{ justifyContent: 'center' }}>
              <button className="btn btn-lg" disabled={busy} onClick={close}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
