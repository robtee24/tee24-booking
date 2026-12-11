import { useEffect, useState } from 'react';
import { kiosk, isErr } from '../shared/bridge';
import type { PlayersAlert, LocalAllowance, Booking, SessionInfo } from '../shared/types';
import { PhonePad, dollars } from '../shared/PhonePad';
import { CheckIcon } from '../shared/Icons';
import { addMemberError } from './SignInFlow';

/**
 * Too-many-players modal. Shown by main when GSPro has more players than the
 * signed-in member's reservation covers, on the Round Settings screen (SETUP)
 * or during a round (ROUND). The ways to settle it:
 *
 *   - the extra player is a member: their phone number adds them, and their
 *     own guest allowance, to the bay;
 *   - "Add an additional guest": every player not covered becomes a paid guest,
 *     billed to the signed-in member at the guest fee each (2 extra = 2 fees);
 *   - "Additional players are authorized": play goes on and the admin console
 *     is alerted, so staff review it. Guests who turn out not to be authorized
 *     are charged the unauthorized-guest fee.
 *
 * The modal closes by itself once everyone in GSPro is covered.
 */
export function PlayersFlow({ alert, done, allowance, booking, session }: { alert: PlayersAlert; done: boolean; allowance: LocalAllowance | null; booking: Booking | null; session: SessionInfo | null }) {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<'member' | 'guest' | 'authorize' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmGuest, setConfirmGuest] = useState(false);

  // Reset if the situation changes (another reservation, or setup → round).
  useEffect(() => {
    setPhone('');
    setErr(null);
    setNote(null);
    setConfirmGuest(false);
  }, [alert.bookingId, alert.screen]);

  const perGuest = Math.round(alert.feeCents / Math.max(1, alert.extraGuests));
  const fee = dollars(perGuest);
  const extra = alert.extraGuests;
  const who = session?.firstName || booking?.firstName || 'the member';
  // A guest can be paid for here when the member who is billed is signed in on this reservation.
  const guestFee = session && session.kind === 'MEMBER' && session.bookingId === alert.bookingId ? session.guestFeeCents ?? null : null;
  // The guest fee is per guest: two players not covered is two guest fees.
  const guestTotal = guestFee != null ? guestFee * extra : null;
  const companions = allowance?.companions ?? [];

  if (done) {
    return (
      <div className="modal" style={{ textAlign: 'center', padding: 48 }}>
        <div style={{ width: 88, height: 88, borderRadius: '50%', background: 'rgba(245,158,11,0.18)', color: '#fcd34d', display: 'grid', placeItems: 'center', margin: '0 auto 20px' }}>
          <CheckIcon size={44} />
        </div>
        <h1 style={{ fontSize: 34, fontWeight: 800 }}>Thanks. This has been sent for review</h1>
        <p className="muted" style={{ marginTop: 10, fontSize: 20 }}>
          Tee24 staff will check the {extra === 1 ? 'additional player' : `${extra} additional players`} on this bay. Any guest who is not authorized is charged {fee} to {who}’s account.
        </p>
        <div className="modal-foot" style={{ justifyContent: 'center', marginTop: 28 }}>
          <button className="btn btn-primary btn-lg" onClick={() => kiosk.playersDismiss()}>Back to GSPro</button>
        </div>
      </div>
    );
  }

  async function addMember() {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) return setErr('Enter the member’s 10-digit phone number.');
    setBusy('member');
    setErr(null);
    setNote(null);
    const r = await kiosk.playersAddMember(digits);
    setBusy(null);
    if (isErr(r)) {
      setPhone('');
      return setErr(addMemberError(r.code, r.error, who));
    }
    const a = (r as { added: { firstName: string; lastInitial: string } | null }).added;
    setPhone('');
    setNote(a ? `${a.firstName} ${a.lastInitial}. is on this bay now.` : 'Member added.');
  }

  async function addGuest() {
    setBusy('guest');
    setErr(null);
    setNote(null);
    // Every player who is not covered, at the guest fee each: the number the button showed.
    const r = await kiosk.playersAddGuest(extra);
    setBusy(null);
    setConfirmGuest(false);
    if (isErr(r)) return setErr(r.error);
    const g = r as { feeCents: number; count?: number; charged: boolean };
    setNote(`${(g.count ?? 1) === 1 ? 'Guest' : `${g.count} guests`} added. ${dollars(g.feeCents)} ${g.charged ? 'was charged to the card on file' : 'was added to the account'}.`);
  }

  async function authorize() {
    setBusy('authorize');
    setErr(null);
    // On success main flips the state to `done`, which renders the view above.
    const r = await kiosk.playersAuthorize();
    setBusy(null);
    if (isErr(r)) setErr(r.error);
  }

  return (
    <div className="modal modal-wide">
      <div className="modal-head" style={{ textAlign: 'center' }}>
        <div className="eyebrow">{alert.screen === 'SETUP' ? 'Round settings' : 'Players on this bay'}</div>
        <h1>There are more players than this bay is signed in for</h1>
        <p>
          GSPro has <b>{alert.playerCount}</b> players. {who}’s sign-in covers <b>{alert.allowedPlayers}</b>
          {companions.length > 0 ? ` (with ${companions.map((c) => `${c.firstName} ${c.lastInitial}.`).join(', ')})` : ''}.
        </p>
      </div>

      <div className="modal-body players-body">
        <div>
          <div className="players-summary players-summary-col">
            <div className="players-stat">
              <div className="players-stat-num">{alert.playerCount}</div>
              <div className="players-stat-label">players in GSPro</div>
            </div>
            <div className="players-stat">
              <div className="players-stat-num ok">{alert.allowedPlayers}</div>
              <div className="players-stat-label">allowed on this bay</div>
            </div>
            <div className="players-stat">
              <div className="players-stat-num bad">+{extra}</div>
              <div className="players-stat-label">not covered</div>
            </div>
          </div>
          {alert.screen === 'SETUP' && (
            <button className="btn btn-ghost btn-block" style={{ marginTop: 10 }} disabled={!!busy} onClick={() => kiosk.playersSnooze()}>
              Go back and remove a player
            </button>
          )}
        </div>
        <div style={{ textAlign: 'center' }}>
          <div className="players-ask">{extra === 1 ? 'Is the additional player a member?' : 'Are any of the additional players members?'}</div>
          {/* Messages take the place of the hint, so the modal never grows into a scrollbar. */}
          <div className={`players-msg ${err ? 'error' : note ? 'success' : 'muted'}`}>
            {err || note || 'Enter their phone number. Their own guests count toward this bay too.'}
          </div>
          <PhonePad phone={phone} onChange={(d) => { setErr(null); setPhone(d); }} onSubmit={addMember} busy={busy === 'member'} submitIcon={<CheckIcon size={28} />} submitLabel="Add member" />
        </div>
      </div>

      <div className="modal-foot players-foot">
        <div className="row players-actions">
          {guestFee != null && guestTotal != null &&
            (confirmGuest ? (
              // "No" sits where the button that opened this was, so a double tap cannot charge anyone.
              <>
                <button className="btn btn-lg" disabled={!!busy} onClick={() => setConfirmGuest(false)}>
                  No
                </button>
                <button className="btn btn-lg btn-primary" disabled={!!busy} onClick={addGuest}>
                  {busy === 'guest' ? <span className="spinner" /> : null} Yes, charge {dollars(guestTotal)} to {who}
                </button>
              </>
            ) : (
              <button className="btn btn-lg btn-primary" disabled={!!busy} onClick={() => { setConfirmGuest(true); setErr(null); setNote(null); }}>
                {extra === 1 ? `Add an additional guest for ${dollars(guestFee)}` : `Add ${extra} guests for ${dollars(guestTotal)} (${dollars(guestFee)} each)`}
              </button>
            ))}
          {!confirmGuest && (
            <button className="btn btn-lg" disabled={!!busy} onClick={authorize}>
              {busy === 'authorize' ? <span className="spinner" /> : null} Additional players are authorized
            </button>
          )}
        </div>
        <div className="fine-print">
          “Additional players are authorized” flags this bay for a manual review. Unauthorized guests are charged <b>{fee} each</b> to {who}’s account.
        </div>
      </div>
    </div>
  );
}
