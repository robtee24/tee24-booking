import { NextResponse } from 'next/server';
import { getPrisma } from '@/lib/db';
import { cancelsOnNoShow } from '@/lib/booking-cancellation';
import { kioskHeartbeatDue, parseUpdateBlocked, recordKioskHeartbeat } from '@/lib/kiosk-heartbeat';
import { kioskSwitches } from '@/lib/kiosk-switches';
import { remoteInfoForKiosk, normalizeNodeId } from '@/lib/remote/meshcentral';
import { getPlayerAllowance } from '@/services/bay-players.service';
import { sessionAndExtensionForStatus, type ExtensionOffer, type SessionView } from '@/services/bay-session.service';
import { GUEST_PLAY_FEE_CENTS } from '@/services/mobile-booking-access.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/bay-app/status?deviceId=...&v=<appVersion>&nodeId=<mesh node id>&playing=<1|0>&ub=<version|empty>
 *
 * `ub` (kiosk 1.5.3+): the update the kiosk has downloaded but Windows will not let it
 * install, empty for none. Recorded on the registration for the admin's bay list.
 *
 * Core polling endpoint for the bay kiosk. Returns:
 *  - location kiosk settings
 *  - bay info (number, name, launch monitor, setup notes)
 *  - currentBooking  (active now; the kiosk shows the unlock modal until checked in)
 *  - nextBooking     (starts within the warning window; the kiosk shows the "upcoming" modal)
 *  - nextReservation (the next reservation on this bay within a day; the in-game strip counts down to it)
 *  - session         (who is signed in on this kiosk, kiosk 1.5+; `playing=1` keeps it alive
 *                     after its reservation has ended while GSPro is still running)
 *  - extension       (kiosk 1.5.7+: in the last minutes of the signed-in session's reservation, the
 *                     time that can be added to it; the kiosk asks "would you like to extend?")
 *  - serverNow       (so the kiosk never trusts the PC clock for countdowns)
 *
 * Also records a heartbeat (lastSeenAt / appVersion) on the registration so admins
 * can see which kiosks are online.
 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const deviceId = (searchParams.get('deviceId') ?? '').trim();
    const appVersion = (searchParams.get('v') ?? '').trim() || null;
    const remoteNodeId = normalizeNodeId(searchParams.get('nodeId') ?? '');

    if (!deviceId) {
      return NextResponse.json({ error: 'deviceId required' }, { status: 400 });
    }

    const prisma = getPrisma();

    const registration = await prisma.bayAppRegistration.findUnique({
      where: { deviceId },
      include: {
        location: {
          select: {
            id: true,
            name: true,
            slug: true,
            timezone: true,
            phone: true,
            bayAppEnabled: true,
            bayAppUnlockMinutes: true,
            bayAppWarningMinutes: true,
            bayAppAutoCancelOnTimeout: true,
            bayAppGuestEnforcement: true,
            bayAppWalkInBooking: true,
            passAccessUrl: true,
          },
        },
      },
    });

    if (!registration) {
      return NextResponse.json({ error: 'Device not registered' }, { status: 404 });
    }

    const { bayNumber, locationId } = registration;
    // The kiosk switches only apply to kiosks on 1.5.1 or later; an older one sees them all off.
    const location = kioskSwitches(registration.location, appVersion ?? registration.appVersion);
    const now = new Date();

    // Heartbeat. Waited for (below) so it is finished before the response goes out — a write
    // left running after the response can be paused mid-way and hold the row. It cannot
    // slow the poll down: it never waits on a lock, and a failure is only logged.
    const seen = { now, appVersion, remoteNodeId, updateBlocked: parseUpdateBlocked(searchParams.get('ub')) };
    const heartbeat = kioskHeartbeatDue(registration, seen)
      ? recordKioskHeartbeat(deviceId, seen).catch((e) => {
          console.warn('[bay-app/status] heartbeat failed', e);
          return false;
        })
      : Promise.resolve(false);

    const warningEnd = new Date(now.getTime() + location.bayAppWarningMinutes * 60 * 1000);

    // What the in-game countdown runs to: the next reservations on this bay, however far off (within a day).
    const laterEnd = new Date(now.getTime() + 24 * 3_600_000);

    const [currentBooking, nextBooking, bay, , later] = await Promise.all([
      prisma.booking.findFirst({
        where: { locationId, bayNumber, canceledAt: null, start: { lte: now }, end: { gt: now } },
        select: { id: true, firstName: true, lastName: true, start: true, end: true, checkedInAt: true, createdVia: true },
        orderBy: { start: 'asc' },
      }),
      prisma.booking.findFirst({
        where: { locationId, bayNumber, canceledAt: null, start: { gt: now, lte: warningEnd } },
        select: { id: true, firstName: true, lastName: true, start: true, end: true },
        orderBy: { start: 'asc' },
      }),
      prisma.bay.findUnique({
        where: { locationId_number: { locationId, number: bayNumber } },
        select: { id: true, number: true, name: true, launchMonitor: true, setupNotes: true, disabled: true },
      }),
      heartbeat,
      prisma.booking.findMany({
        where: { locationId, bayNumber, canceledAt: null, start: { gt: now, lte: laterEnd } },
        select: { id: true, firstName: true, lastName: true, start: true, end: true },
        orderBy: { start: 'asc' },
        take: 2,
      }),
    ]);

    // Who is signed in on this kiosk. Only looked up where sign-in or the locks are
    // switched on, so the poll costs nothing extra everywhere else. A failure here
    // never breaks the poll: the kiosk then sees nobody signed in.
    let session: SessionView | null = null;
    let extension: ExtensionOffer | null = null;
    if (location.bayAppEnabled || location.bayAppWalkInBooking) {
      try {
        ({ session, extension } = await sessionAndExtensionForStatus(deviceId, { playing: searchParams.get('playing') === '1', now }));
      } catch (e) {
        console.warn('[bay-app/status] session lookup failed', e);
      }
    }

    // Player allowance (member + guests) so the kiosk can compare against the
    // players GSPro shows. Never let a failure here break the poll. When the
    // location has guest enforcement off we send no allowance at all — the kiosk
    // treats a missing allowance as "not enforced" and never shows the players modal.
    // The same goes for an admin or a PGA membership holder signed in on the
    // reservation: no limit, so no allowance.
    const allowanceFor = async (bookingId: string) => {
      try {
        const a = await getPlayerAllowance(bookingId);
        if (a.unlimited) return null;
        return {
          allowedPlayers: a.allowedPlayers,
          includedGuests: a.booker.includedGuests,
          bookedGuests: a.booker.bookedGuests,
          companions: a.companions.map((c) => ({ firstName: c.firstName, lastInitial: c.lastInitial, includedGuests: c.includedGuests })),
          unauthorizedGuestFeeCents: a.unauthorizedGuestFeeCents,
        };
      } catch (e) {
        console.warn('[bay-app/status] player allowance failed', e);
        return null;
      }
    };
    const enforce = location.bayAppGuestEnforcement;
    const sessionOnCurrent = !!session && session.bookingId === currentBooking?.id;
    const players = currentBooking && enforce && !(sessionOnCurrent && session!.unlimitedGuests) ? await allowanceFor(currentBooking.id) : null;
    // Still playing on a reservation that is not the one running now (it ended, or
    // has not started): the kiosk keeps checking players against that one.
    const sessionPlayers = session?.bookingId && !sessionOnCurrent && enforce && !session.unlimitedGuests ? await allowanceFor(session.bookingId) : null;
    // The next reservation that is not the signed-in member's own (they may have signed in early for theirs).
    const nextReservation = later.find((b) => b.id !== session?.bookingId) ?? null;

    return NextResponse.json({
      serverNow: now.toISOString(),
      remote: remoteInfoForKiosk(),
      remoteNodeId: remoteNodeId ?? registration.remoteNodeId ?? null,
      location: {
        id: location.id,
        name: location.name,
        slug: location.slug,
        timezone: location.timezone,
        phone: location.phone,
        bayAppEnabled: location.bayAppEnabled,
        bayAppUnlockMinutes: location.bayAppUnlockMinutes,
        bayAppWarningMinutes: location.bayAppWarningMinutes,
        // The kiosk only uses this for the line under the lock screen's countdown ("until this
        // reservation is cancelled" or "left to sign in"). A staff-made reservation is never
        // cancelled for no check-in (cancel-timeout refuses), so the lock must not say it will be.
        bayAppAutoCancelOnTimeout: location.bayAppAutoCancelOnTimeout && (!currentBooking || cancelsOnNoShow(currentBooking)),
        bayAppGuestEnforcement: location.bayAppGuestEnforcement,
        // Play asks for a phone number (kiosk 1.5+). Same switch as the older walk-in question.
        bayAppSignIn: location.bayAppWalkInBooking,
        passAccessUrl: location.passAccessUrl,
      },
      // guestFeeCents: what "add a guest" costs at the kiosk, for the button on the too-many-players modal.
      session: session ? { ...session, players: sessionPlayers, guestFeeCents: GUEST_PLAY_FEE_CENTS } : null,
      // Kiosk 1.5.7+: "You have 5 minutes left, would you like to extend?" Null outside the last minutes
      // of the reservation being played, and when there is no room to add time.
      extension,
      bay: bay
        ? {
            id: bay.id,
            number: bay.number,
            name: bay.name,
            launchMonitor: bay.launchMonitor,
            setupNotes: bay.setupNotes,
            disabled: bay.disabled,
          }
        : { id: null, number: bayNumber, name: null, launchMonitor: 'IDRA', setupNotes: null, disabled: false },
      // Never send the guest's phone number to the bay PC — only the last 4 for a hint.
      currentBooking: currentBooking
        ? {
            id: currentBooking.id,
            firstName: currentBooking.firstName,
            lastInitial: (currentBooking.lastName ?? '').trim().charAt(0).toUpperCase(),
            start: currentBooking.start.toISOString(),
            end: currentBooking.end.toISOString(),
            checkedInAt: currentBooking.checkedInAt ? currentBooking.checkedInAt.toISOString() : null,
            players,
          }
        : null,
      nextBooking: nextBooking
        ? {
            id: nextBooking.id,
            firstName: nextBooking.firstName,
            lastInitial: (nextBooking.lastName ?? '').trim().charAt(0).toUpperCase(),
            start: nextBooking.start.toISOString(),
            end: nextBooking.end.toISOString(),
          }
        : null,
      // Kiosk 1.5+: the strip counts down to this. Unlike nextBooking it is not limited to the warning window.
      nextReservation: nextReservation
        ? {
            id: nextReservation.id,
            firstName: nextReservation.firstName,
            lastInitial: (nextReservation.lastName ?? '').trim().charAt(0).toUpperCase(),
            start: nextReservation.start.toISOString(),
            end: nextReservation.end.toISOString(),
          }
        : null,
    });
  } catch (e: unknown) {
    console.error('[bay-app/status]', e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Server error' }, { status: 500 });
  }
}
