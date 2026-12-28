/**
 * What the sign-out confirmation says. Kept on its own, with no imports, so the
 * website's tests can run it (lib/kiosk-signout.test.ts).
 *
 * The server decides what signing out really does (signOut in
 * services/bay-session.service.ts): it ends the reservation that is running for
 * the person who made it at the kiosk or who holds it, and leaves everything
 * else alone. This follows the same rule so the words match what happens.
 */
export type SignOutSession = { kind: string; bookingId: string | null; bookingRole?: string | null };
export type SignOutBooking = { id: string; start: string; end: string };

/**
 * The reservation that signing out would end right now, or null when it ends
 * none. Staff, and a member who was only added to someone else's bay, end
 * nobody's reservation; one that has not started yet is kept; and someone
 * playing on after their reservation ended has no time left to lose.
 */
export function reservationSignOutEnds<B extends SignOutBooking>(session: SignOutSession | null | undefined, booking: B | null | undefined, now: number): B | null {
  if (!session?.bookingId || !booking || booking.id !== session.bookingId) return null;
  if (session.kind === 'ADMIN' || session.bookingRole === 'STAFF' || session.bookingRole === 'COMPANION') return null;
  if (now < new Date(booking.start).getTime() || now >= new Date(booking.end).getTime()) return null;
  return booking;
}

/** Minutes of the reservation that are left, rounded up: what they are told they give up. */
export function minutesLeft(booking: SignOutBooking, now: number): number {
  return Math.max(1, Math.ceil((new Date(booking.end).getTime() - now) / 60_000));
}
