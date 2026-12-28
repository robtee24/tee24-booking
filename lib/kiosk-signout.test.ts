import { describe, expect, it } from "vitest";
import { minutesLeft, reservationSignOutEnds } from "../bay-app/src/renderer/shared/signout";

// The bay kiosk's sign-out confirmation (bay-app/src/renderer/shared/signout.ts):
// when it says "signing out cancels your reservation". The server's rule is
// tested in services/bay-session.service.test.ts ("signOut").

const T = (min: number) => new Date(Date.UTC(2026, 11, 28, 15, min)).toISOString();
const at = (min: number) => new Date(T(min)).getTime();
const booking = { id: "b1", start: T(0), end: T(60) };

describe("reservationSignOutEnds", () => {
  it("is the reservation they are playing on, for the person who made it at the kiosk or who holds it", () => {
    expect(reservationSignOutEnds({ kind: "MEMBER", bookingId: "b1", bookingRole: "CREATED" }, booking, at(20))).toBe(booking);
    expect(reservationSignOutEnds({ kind: "HOLDER", bookingId: "b1", bookingRole: "HOLDER" }, booking, at(20))).toBe(booking);
  });

  it("is nothing for staff, and for a member who was added to someone else's bay", () => {
    expect(reservationSignOutEnds({ kind: "ADMIN", bookingId: "b1", bookingRole: "STAFF" }, booking, at(20))).toBeNull();
    expect(reservationSignOutEnds({ kind: "MEMBER", bookingId: "b1", bookingRole: "COMPANION" }, booking, at(20))).toBeNull();
    expect(reservationSignOutEnds({ kind: "ADMIN", bookingId: null, bookingRole: "STAFF" }, null, at(20))).toBeNull();
  });

  it("is nothing before the reservation starts and once it has ended", () => {
    const s = { kind: "MEMBER", bookingId: "b1", bookingRole: "HOLDER" };
    expect(reservationSignOutEnds(s, booking, at(-5))).toBeNull();
    expect(reservationSignOutEnds(s, booking, at(0))).toBe(booking);
    expect(reservationSignOutEnds(s, booking, at(59))).toBe(booking);
    expect(reservationSignOutEnds(s, booking, at(60))).toBeNull();
  });

  it("is nothing when the reservation on the bay is not theirs, or nobody is signed in", () => {
    expect(reservationSignOutEnds({ kind: "MEMBER", bookingId: "other", bookingRole: "HOLDER" }, booking, at(20))).toBeNull();
    expect(reservationSignOutEnds(null, booking, at(20))).toBeNull();
    expect(reservationSignOutEnds({ kind: "MEMBER", bookingId: "b1", bookingRole: "HOLDER" }, null, at(20))).toBeNull();
  });

  it("warns a member when an older server does not say what they are to the reservation", () => {
    expect(reservationSignOutEnds({ kind: "MEMBER", bookingId: "b1" }, booking, at(20))).toBe(booking);
  });
});

describe("minutesLeft", () => {
  it("rounds up, and never says zero", () => {
    expect(minutesLeft(booking, at(20))).toBe(40);
    expect(minutesLeft(booking, at(20) + 1000)).toBe(40);
    expect(minutesLeft(booking, at(60) - 1000)).toBe(1);
  });
});
