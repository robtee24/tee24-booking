import { NextResponse } from 'next/server';
import { ipWindowAllowed } from '@/lib/otp-throttle';
import { submitBayCheck } from '@/services/bay-check.service';
import { addGuest, addMember, BaySessionError, extendReservation, signIn, signOut, type SessionEndReason } from '@/services/bay-session.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Phone sign-ins per kiosk before a cool-down (slows down guessing phone numbers at one bay). */
const SIGN_IN_MAX_PER_DEVICE = 30;
const SIGN_IN_WINDOW_MS = 10 * 60 * 1000;

const END_REASONS: SessionEndReason[] = ['SIGN_OUT', 'IDLE', 'GSPRO_EXIT', 'CANCELLED'];

/**
 * POST /api/bay-app/session — who is signed in at a bay kiosk (kiosk 1.5+).
 *
 *   { action: 'sign-in', deviceId, phone, minutes? }
 *        -> { step: 'duration', member, options, next }      the bay is free: ask how long
 *        -> { step: 'ready', session, booking, players }     signed in (send `minutes` to reserve a free bay)
 *        Refusals carry a `code`: MEMBER_NOT_FOUND, MEMBERSHIP_INACTIVE, RESERVED,
 *        ALREADY_SIGNED_IN, RESERVATION_SOON, BAY_TAKEN, BAY_DISABLED, SIGN_IN_OFF.
 *   { action: 'sign-out', deviceId, reason: 'SIGN_OUT' | 'IDLE' | 'GSPRO_EXIT' | 'CANCELLED' }
 *        -> { ok, ended, released }
 *   { action: 'add-member', deviceId, phone }   -> { added, players }
 *   { action: 'add-guest', deviceId, count? }   -> { invoiceId, feeCents, count, charged, players }
 *        `count` guests (default 1) at the guest fee each, on one invoice.
 *   { action: 'extend', deviceId, minutes }     -> { ok, addedMinutes, booking }          (kiosk 1.5.7+)
 *        Adds time to the reservation being played. Refused with EXTENSION_UNAVAILABLE (and the
 *        `options` that can still be added) when that much room is no longer there.
 *   { action: 'bay-check', deviceId, answers: { clean, dirtyItems, leftBehind, leftItems, leftOther,
 *        workingOrder, brokenItems } }          -> { ok, id, duplicate }                  (kiosk 1.5.7+)
 *        The three questions asked after sign-in. See services/bay-check.service.ts.
 *
 * See services/bay-session.service.ts for the rules.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const deviceId = String(body.deviceId ?? '').trim();
    const action = String(body.action ?? '');
    if (!deviceId) return NextResponse.json({ error: 'deviceId required' }, { status: 400 });

    if (action === 'sign-in') {
      const gate = ipWindowAllowed('bay-session-sign-in', deviceId, SIGN_IN_MAX_PER_DEVICE, SIGN_IN_WINDOW_MS);
      if (!gate.ok) {
        return NextResponse.json({ error: `Too many sign-in attempts on this bay. Try again in ${gate.retryInSeconds}s.`, code: 'THROTTLED' }, { status: 429 });
      }
      const minutes = body.minutes === undefined || body.minutes === null || body.minutes === '' ? null : Number(body.minutes);
      return NextResponse.json(await signIn({ deviceId, phone: String(body.phone ?? ''), minutes }));
    }
    if (action === 'sign-out') {
      const raw = String(body.reason ?? '').toUpperCase() as SessionEndReason;
      return NextResponse.json(await signOut({ deviceId, reason: END_REASONS.includes(raw) ? raw : 'SIGN_OUT' }));
    }
    if (action === 'add-member') {
      return NextResponse.json(await addMember({ deviceId, phone: String(body.phone ?? '') }));
    }
    if (action === 'add-guest') {
      const count = body.count === undefined || body.count === null || body.count === '' ? null : Number(body.count);
      return NextResponse.json(await addGuest({ deviceId, count }));
    }
    if (action === 'extend') {
      return NextResponse.json(await extendReservation({ deviceId, minutes: Number(body.minutes) }));
    }
    if (action === 'bay-check') {
      return NextResponse.json(await submitBayCheck({ deviceId, answers: body.answers }));
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (e) {
    if (e instanceof BaySessionError) return NextResponse.json({ error: e.message, code: e.code, ...(e.data ?? {}) }, { status: e.status });
    console.error('[bay-app/session]', e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Server error' }, { status: 500 });
  }
}
