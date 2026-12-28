import { useEffect, useState } from 'react';
import { kiosk, isErr, formatCountdown, formatTime, bookingName } from '../shared/bridge';
import { reservationSignOutEnds } from '../shared/signout';
import type { Booking, KioskState, SignInPrompt, SignInDuration, SignInReady, SessionPlayers } from '../shared/types';
import { PhonePad, durationLabel, dollars } from '../shared/PhonePad';
import { Qr } from '../shared/Qr';
import { CheckIcon, LockIcon, PlayIcon } from '../shared/Icons';
import { BayCheckFlow } from './BayCheckFlow';

/** Public pages a player opens on their own phone (QR codes on the "no membership" screen). */
const PUBLIC_SITE = 'https://reservations.tee24.golf';

type Refusal = { code: string; title: string; detail: string | null };

/**
 * The sign-in modal. Main decides when it is up and why:
 *
 *  - reason "play": Play was pressed and GSPro is loading behind this modal.
 *    A member's phone number signs them in; on a free bay they are then asked
 *    how long they want it, and the bay is reserved from now. Someone without
 *    an active membership is told how to get one, and GSPro closes again.
 *  - reason "lock": a reservation has started on this bay. Only the phone
 *    number on that reservation (or an admin's) unlocks it. A round on screen
 *    stays open behind the lock.
 *
 * Once signed in (stage "summary") it shows how many people may play, with
 * buttons to add another member or pay for another guest. "Start playing" is
 * followed by three quick questions about the bay (stage "check") for the
 * person whose reservation it is.
 */
export function SignInFlow({ prompt, booking, deadline, now, tz, state }: { prompt: SignInPrompt; booking: Booking | null; deadline: string | null; now: number; tz?: string; state: KioskState }) {
  if (prompt.stage === 'summary' && prompt.result) return <Summary result={prompt.result} tz={tz} state={state} />;
  if (prompt.stage === 'check' && prompt.result) return <BayCheckFlow bayNumber={state.settings.bayNumber ?? null} sessionId={prompt.result.session.id} />;
  return <PhoneStep key={`${prompt.reason}|${booking?.id ?? ''}`} reason={prompt.reason} booking={booking} deadline={deadline} now={now} tz={tz} state={state} />;
}

// ---------- Phone number (and, on a free bay, how long) ----------

function PhoneStep({ reason, booking, deadline, now, tz, state }: { reason: SignInPrompt['reason']; booking: Booking | null; deadline: string | null; now: number; tz?: string; state: KioskState }) {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<number | true | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [offer, setOffer] = useState<SignInDuration | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const digits = phone.replace(/\D/g, '');
  const left = deadline ? new Date(deadline).getTime() - now : null;
  const bay = `Bay ${state.settings.bayNumber ?? ''}`.trim();
  const loading = state.launcher.running && !state.launcher.gsproPid;

  async function submit(minutes?: number) {
    if (busy) return;
    if (digits.length < 10) return setErr('Enter your 10-digit phone number.');
    setBusy(minutes ?? true);
    setErr(null);
    const r = await kiosk.sessionSignIn(digits, minutes ?? null);
    setBusy(null);
    if (!isErr(r)) {
      // "ready" and "waived" are handled by main: this modal is replaced or goes away.
      if ((r as { step: string }).step === 'duration') setOffer(r as SignInDuration);
      return;
    }
    if (reason === 'play' && (r.code === 'MEMBER_NOT_FOUND' || r.code === 'MEMBERSHIP_INACTIVE')) {
      const d = (r.data ?? {}) as { detail?: string; firstName?: string };
      setOffer(null);
      return setRefusal({
        code: r.code,
        title: r.code === 'MEMBER_NOT_FOUND' ? 'We couldn’t find a membership for that number' : d.firstName ? `${d.firstName}, your membership isn’t active` : 'No active membership',
        detail: r.code === 'MEMBERSHIP_INACTIVE' ? d.detail ?? r.error : null,
      });
    }
    // The bay changed while they were choosing (someone booked it): the choices are stale.
    if (offer && r.code !== 'INVALID_DURATION') setOffer(null);
    // A refused number is cleared so the next person starts from an empty field.
    if (!minutes) setPhone('');
    setErr(reason === 'lock' && r.code === 'RESERVED' ? 'That number isn’t on this reservation. Use the phone number it was booked with.' : r.error);
  }

  if (refusal) {
    const slug = state.status?.location.slug ?? state.settings.locationSlug;
    return (
      <div className="modal">
        <div className="modal-head" style={{ textAlign: 'center' }}>
          <div className="eyebrow">No active membership</div>
          <h1>{refusal.title}</h1>
          <p>
            {refusal.detail ? `${refusal.detail} ` : ''}
            The bays are for Tee24 members and day-pass guests. Join or buy a day pass on your phone, then press Play and sign in with the same number.
          </p>
        </div>
        <div className="modal-body">
          {slug ? (
            <div className="join-options">
              <div className="join-option">
                <Qr value={`${PUBLIC_SITE}/signup/${slug}`} size={150} label="Become a member" />
                <strong>Become a member</strong>
                <span>Scan with your phone camera</span>
              </div>
              <div className="join-option">
                <Qr value={`${PUBLIC_SITE}/daypass/${slug}`} size={150} label="Buy a day pass" />
                <strong>Buy a day pass</strong>
                <span>Scan with your phone camera</span>
              </div>
            </div>
          ) : (
            <p className="muted" style={{ textAlign: 'center' }}>Memberships and day passes are at tee24.golf.</p>
          )}
          <p className="tiny" style={{ textAlign: 'center', marginTop: 16 }}>
            Playing with a member? Ask them to sign in with their number: guests play on the member’s account.
            {left !== null && left > 0 ? ` GSPro closes in ${formatCountdown(left)}.` : ''}
          </p>
        </div>
        <div className="modal-foot" style={{ justifyContent: 'center' }}>
          <button className="btn btn-lg" onClick={() => { setRefusal(null); setPhone(''); setErr(null); }}>
            Try another number
          </button>
          <button className="btn btn-primary btn-lg" onClick={() => kiosk.sessionCancel()}>
            Close
          </button>
        </div>
      </div>
    );
  }

  if (offer) {
    const offerTz = offer.timezone || tz;
    return (
      <div className="modal">
        <div className="modal-head" style={{ textAlign: 'center' }}>
          <div className="eyebrow">{bay} · Hi {offer.member.firstName}</div>
          <h1>How long would you like to play?</h1>
          <p>
            {offer.next
              ? `${bookingName(offer.next)} has this bay booked at ${formatTime(offer.next.start, offerTz)}, so that is the latest you can play.`
              : 'The bay will be reserved for you from now.'}
          </p>
        </div>
        <div className="modal-body">
          <div className="dur-grid">
            {offer.options.map((o) => (
              <button key={o.minutes} className="dur" disabled={!!busy} onClick={() => submit(o.minutes)}>
                <strong>{busy === o.minutes ? <span className="spinner" /> : durationLabel(o.minutes)}</strong>
                <span>until {formatTime(o.end, offerTz)}</span>
              </button>
            ))}
          </div>
          {err && <div className="error" style={{ marginTop: 16 }}>{err}</div>}
        </div>
        <div className="modal-foot" style={{ justifyContent: 'center' }}>
          <button className="btn btn-lg" disabled={!!busy} onClick={() => { setOffer(null); setErr(null); }}>
            Back
          </button>
        </div>
      </div>
    );
  }

  if (reason === 'lock' && booking) {
    const autoCancel = !!state.status?.location.bayAppAutoCancelOnTimeout;
    return (
      <div className="modal">
        <div className="modal-head" style={{ textAlign: 'center' }}>
          <div className="eyebrow">This bay is reserved</div>
          <h1>Reservation for {bookingName(booking)}</h1>
          <p>
            {formatTime(booking.start, tz)} – {formatTime(booking.end, tz)} · Enter the phone number on the reservation to unlock the bay.
          </p>
        </div>
        <div className="modal-body" style={{ textAlign: 'center' }}>
          {left !== null && (
            <>
              <div className={`countdown-big ${left < 60_000 ? 'bad' : left < 180_000 ? 'warn' : ''}`}>{formatCountdown(left)}</div>
              <div className="tiny" style={{ marginTop: 6, marginBottom: 20 }}>
                {autoCancel ? 'until this reservation is cancelled and the bay opens for play' : 'left to sign in for this reservation'}
              </div>
            </>
          )}
          <PhonePad phone={phone} onChange={(d) => { setErr(null); setPhone(d); }} onSubmit={() => submit()} busy={!!busy} submitIcon={<LockIcon size={26} />} submitLabel="Unlock" />
          {err && <div className="error modal-error">{err}</div>}
          {state.launcher.running && <div className="tiny" style={{ marginTop: 14 }}>The round on screen stays open while the bay is locked.</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="modal">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">{bay}{loading ? ' · GSPro is loading' : ''}</div>
        <h1>Sign in to play</h1>
        <p>Enter the phone number on your Tee24 membership.</p>
      </div>
      <div className="modal-body" style={{ textAlign: 'center' }}>
        <PhonePad phone={phone} onChange={(d) => { setErr(null); setPhone(d); }} onSubmit={() => submit()} busy={!!busy} submitIcon={<CheckIcon size={28} />} submitLabel="Sign in" />
        {err && <div className="error modal-error">{err}</div>}
        {left !== null && left > 0 && <div className="tiny" style={{ marginTop: 14 }}>GSPro closes in {formatCountdown(left)} if nobody signs in.</div>}
      </div>
      <div className="modal-foot" style={{ justifyContent: 'center' }}>
        <button className="btn btn-lg" disabled={!!busy} onClick={() => kiosk.sessionCancel()}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------- Signed in: how many may play ----------

function Summary({ result, tz, state }: { result: SignInReady; tz?: string; state: KioskState }) {
  const [view, setView] = useState<'summary' | 'member'>('summary');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmGuest, setConfirmGuest] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const { session, booking, players, created } = result;
  const zone = result.timezone || tz;
  const bay = `Bay ${state.settings.bayNumber ?? ''}`.trim();

  // A new sign-in starts from the top.
  useEffect(() => {
    setView('summary');
    setPhone('');
    setErr(null);
    setNote(null);
    setConfirmGuest(false);
    setConfirmOut(false);
  }, [session.id]);

  /** "Not you? Sign out": asks first when it would cancel time on a reservation (the same rule as the Sign Out button). */
  function signOut() {
    const ends = reservationSignOutEnds(session, booking, Date.now() + state.serverOffsetMs);
    if (ends && !confirmOut) return setConfirmOut(true);
    void kiosk.signOut();
  }

  async function addMember() {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) return setErr('Enter the member’s 10-digit phone number.');
    setBusy(true);
    setErr(null);
    const r = await kiosk.sessionAddMember(digits);
    setBusy(false);
    if (isErr(r)) {
      setPhone('');
      return setErr(addMemberError(r.code, r.error, session.firstName));
    }
    const a = (r as { added: { firstName: string; lastInitial: string } }).added;
    setNote(`${a.firstName} ${a.lastInitial}. is on this bay now.`);
    setPhone('');
    setView('summary');
  }

  async function addGuest() {
    setBusy(true);
    setErr(null);
    const r = await kiosk.sessionAddGuest();
    setBusy(false);
    setConfirmGuest(false);
    if (isErr(r)) return setErr(r.error);
    const g = r as { feeCents: number; charged: boolean };
    setNote(`Guest added. ${dollars(g.feeCents)} ${g.charged ? 'was charged to the card on file' : 'was added to your account'}.`);
  }

  if (view === 'member') {
    return (
      <div className="modal">
        <div className="modal-head" style={{ textAlign: 'center' }}>
          <div className="eyebrow">Add another member</div>
          <h1>Enter the member’s phone number</h1>
          <p>Each member counts toward this bay along with their own guests. A member can only be on one bay at a time.</p>
        </div>
        <div className="modal-body" style={{ textAlign: 'center' }}>
          <PhonePad phone={phone} onChange={(d) => { setErr(null); setPhone(d); }} onSubmit={addMember} busy={busy} submitIcon={<CheckIcon size={28} />} submitLabel="Add member" />
          {err && <div className="error modal-error">{err}</div>}
        </div>
        <div className="modal-foot" style={{ justifyContent: 'center' }}>
          <button className="btn btn-lg" disabled={busy} onClick={() => { setView('summary'); setErr(null); setPhone(''); }}>
            Back
          </button>
        </div>
      </div>
    );
  }

  const unlimited = session.unlimitedGuests || !!players?.unlimited;
  const limited = !unlimited && players && players.allowedPlayers != null ? players : null;

  return (
    <div className="modal">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">{bay} · Signed in</div>
        <h1>Welcome, {session.firstName}</h1>
        <p>
          {booking
            ? created
              ? `${bay} is reserved for you until ${formatTime(booking.end, zone)}.`
              : session.kind === 'ADMIN'
                ? `Staff sign-in. This reservation runs until ${formatTime(booking.end, zone)}.`
                : `Your reservation runs until ${formatTime(booking.end, zone)}.`
            : 'Staff sign-in. No reservation was made.'}
          {/* Nobody is signed out when their time ends: the next reservation's lock is what ends it. */}
          {booking && session.kind !== 'ADMIN' ? ' After that you can keep playing until the next reservation on this bay.' : ''}
        </p>
      </div>
      <div className="modal-body">
        {unlimited && (
          <div className="success" style={{ textAlign: 'center', fontSize: 18 }}>
            <b>No guest limit.</b> {session.kind === 'ADMIN' ? 'Staff access: guests are not counted on this bay.' : 'Your membership has no guest limit, so guests are not counted on this bay.'}
          </div>
        )}
        {limited && <Allowance players={limited} firstName={session.firstName} />}
        {note && <div className="success" style={{ marginTop: 14 }}>{note}</div>}
        {err && <div className="error" style={{ marginTop: 14 }}>{err}</div>}
        {limited && (
          <>
            <div className="row players-actions" style={{ marginTop: 18 }}>
              <button className="btn btn-lg" disabled={busy} onClick={() => { setView('member'); setErr(null); setNote(null); setConfirmGuest(false); }}>
                Add another member
              </button>
              {limited.canAddGuest &&
                (confirmGuest ? (
                  <>
                    <button className="btn btn-lg btn-primary" disabled={busy} onClick={addGuest}>
                      {busy ? <span className="spinner" /> : null} Yes, charge {dollars(limited.guestFeeCents)} to {session.firstName}
                    </button>
                    <button className="btn btn-lg" disabled={busy} onClick={() => setConfirmGuest(false)}>
                      No
                    </button>
                  </>
                ) : (
                  <button className="btn btn-lg" disabled={busy} onClick={() => { setConfirmGuest(true); setErr(null); setNote(null); }}>
                    Add a guest for {dollars(limited.guestFeeCents)}
                  </button>
                ))}
            </div>
            <div className="fine-print">
              Everyone playing must be covered. Unauthorized guests are charged <b>{dollars(limited.unauthorizedGuestFeeCents)} each</b> to {session.firstName}’s account.
            </div>
          </>
        )}
      </div>
      {confirmOut && booking ? (
        <>
          <div style={{ margin: '0 32px 4px', textAlign: 'center', fontSize: 20, color: 'var(--text)' }}>
            Signing out cancels {created ? 'the reservation that was just made for you' : 'the rest of your reservation'} (until <b>{formatTime(booking.end, zone)}</b>) and opens the bay for the
            next member.
          </div>
          <div className="modal-foot signout-foot">
            <button className="btn btn-lg" onClick={() => setConfirmOut(false)}>
              No, stay signed in
            </button>
            <button className="btn btn-primary btn-lg" onClick={signOut}>
              Yes, sign me out and cancel my remaining time
            </button>
          </div>
        </>
      ) : (
        <div className="modal-foot" style={{ justifyContent: 'space-between' }}>
          <button className="btn btn-ghost" disabled={busy} onClick={signOut}>
            Not {session.firstName}? Sign out
          </button>
          <button className="btn btn-primary btn-lg" disabled={busy} onClick={() => kiosk.sessionDone(true)}>
            <PlayIcon size={22} /> Start playing
          </button>
        </div>
      )}
    </div>
  );
}

/** The three figures that say who is covered: total, members, guests. */
export function Allowance({ players, firstName }: { players: SessionPlayers; firstName: string }) {
  const allowed = players.allowedPlayers ?? 0;
  const members = 1 + players.companions.length;
  const guests = Math.max(0, allowed - members);
  return (
    <>
      <div className="players-summary" style={{ marginBottom: 12 }}>
        <div className="players-stat">
          <div className="players-stat-num ok">{allowed}</div>
          <div className="players-stat-label">{allowed === 1 ? 'player' : 'players'} allowed on this bay</div>
        </div>
        <div className="players-stat">
          <div className="players-stat-num">{members}</div>
          <div className="players-stat-label">{members === 1 ? 'member' : 'members'} signed in</div>
        </div>
        <div className="players-stat">
          <div className="players-stat-num">{guests}</div>
          <div className="players-stat-label">{guests === 1 ? 'guest' : 'guests'} covered</div>
        </div>
      </div>
      <p className="muted" style={{ textAlign: 'center', fontSize: 17 }}>
        {players.companions.length > 0 ? (
          <>
            Members on this bay: <b>{firstName}</b>
            {players.companions.map((c, i) => (
              <span key={i}>, <b>{c.firstName} {c.lastInitial}.</b></span>
            ))}
            {players.paidGuests > 0 ? ` · ${players.paidGuests} paid ${players.paidGuests === 1 ? 'guest' : 'guests'}` : ''}
          </>
        ) : guests === 0 ? (
          <>Your membership covers you. Guests need to be added below.</>
        ) : (
          <>
            You can play with <b>{guests} {guests === 1 ? 'guest' : 'guests'}</b>
            {players.paidGuests > 0 ? ` (${players.paidGuests} paid for here)` : ''}.
          </>
        )}
      </p>
    </>
  );
}

export function addMemberError(code: string | undefined, fallback: string, bookerName: string): string {
  if (code === 'MEMBER_NOT_FOUND') return 'No member with that phone number. Check the number, or add them as a guest.';
  if (code === 'MEMBER_NOT_ACTIVE') return 'That member doesn’t have an active membership, so they count as a guest.';
  if (code === 'IS_BOOKER') return `That’s ${bookerName}’s own number. Enter the other member’s number.`;
  return fallback;
}
