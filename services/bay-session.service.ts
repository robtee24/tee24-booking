// services/bay-session.service.ts
//
// Who is signed in at a bay kiosk (kiosk 1.5+).
//
// A player signs in with a phone number, either when they press Play or when
// the kiosk locks for a reservation. The server decides who they are:
//
//   admin    A phone number on the admin list. Unlocks anything, no guest limit,
//            and is not held to the one-kiosk rule.
//   holder   The reservation running on this bay is theirs (the phone number on
//            it, or the member it belongs to). They are checked in.
//   member   The bay is free and they have an active membership or pass. They
//            pick how long they want and the bay is reserved for them from now.
//
// Anyone else is refused: no member with that number, a membership that is not
// active, or a bay that is reserved for someone else.
//
// Rules this file owns:
//   - A member can be signed in on one kiosk at a time (as the player who signed
//     in, or as a member added to another bay).
//   - Holders of a plan with `bayUnlimitedGuests` (the PGA membership) and
//     admins have no guest limit.
//   - When a session ends (Sign Out, the inactivity close, GSPro closing) the
//     reservation it was playing on ends too, so the bay is free for the next
//     person. An admin's or an added member's session never ends someone
//     else's reservation.
//   - A session outlives its reservation for as long as the kiosk reports GSPro
//     running, so the guest check keeps working when a player runs over.
//
// The server clock decides everything; the kiosk's clock is never trusted.

import crypto from "crypto";
import { getPrisma } from "@/lib/db";
import { toE164 } from "@/lib/phone";
import { emitMemberEvent } from "@/lib/events";
import { kioskSwitches } from "@/lib/kiosk-switches";
import { findMemberByPhone } from "@/services/mobile-auth.service";
import { getBookingAccess, GUEST_PLAY_FEE_CENTS, UNAUTHORIZED_GUEST_FEE_CENTS } from "@/services/mobile-booking-access.service";
import { addCompanionByPhone, BayPlayersError, getPlayerAllowance } from "@/services/bay-players.service";
import { WALK_IN_NOTICE_MINUTES, walkInDurations, walkInMaxMinutes } from "@/services/bay-walkin.service";

/** A session with no running reservation stays alive this long after the kiosk last reported GSPro running. */
export const SESSION_ACTIVE_GRACE_MS = 3 * 60_000;
/** How often a poll may write `lastActiveAt`. */
export const SESSION_TOUCH_EVERY_MS = 60_000;
/**
 * Players a bay holds at the kiosk, the signed-in member included: the number of player slots in a
 * GSPro local match. The member app books against its own, smaller figure (`BAY_PARTY_LIMIT`).
 */
export const BAY_MAX_PLAYERS = 8;

export class BaySessionError extends Error {
  status: number;
  code: string;
  data?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export type SessionKind = "MEMBER" | "PGA" | "ADMIN" | "GUEST";
export type BookingRole = "CREATED" | "HOLDER" | "COMPANION" | "STAFF";
export type SessionEndReason = "SIGN_OUT" | "IDLE" | "GSPRO_EXIT" | "CANCELLED" | "REPLACED" | "EXPIRED";

/** What the bay PC is allowed to see of a reservation: never contact details. */
export type SessionBooking = { id: string; firstName: string; lastInitial: string; start: string; end: string; checkedInAt: string | null };

export type SessionView = {
  id: string;
  kind: SessionKind;
  firstName: string;
  lastInitial: string;
  unlimitedGuests: boolean;
  bookingId: string | null;
  startedAt: string;
};

export type SessionPlayers = {
  /** null = no limit applies (admin, PGA, or a reservation with no member on it) */
  allowedPlayers: number | null;
  unlimited: boolean;
  includedGuests: number;
  bookedGuests: number;
  paidGuests: number;
  companions: { firstName: string; lastInitial: string; includedGuests: number }[];
  guestFeeCents: number;
  unauthorizedGuestFeeCents: number;
  /** The signed-in member can pay for another guest here */
  canAddGuest: boolean;
};

export type SignInResult =
  | {
      step: "duration";
      member: { firstName: string; lastInitial: string };
      options: { minutes: number; end: string }[];
      next: SessionBooking | null;
      serverNow: string;
      timezone: string;
    }
  | {
      step: "ready";
      session: SessionView;
      booking: SessionBooking | null;
      players: SessionPlayers | null;
      /** The bay was reserved by this sign-in */
      created: boolean;
      serverNow: string;
      timezone: string;
    };

type SessionRow = {
  id: string;
  locationId: string;
  bayNumber: number;
  deviceId: string;
  bookingId: string | null;
  bookingRole: string | null;
  memberId: string | null;
  adminId: string | null;
  kind: string;
  firstName: string;
  lastInitial: string;
  unlimitedGuests: boolean;
  startedAt: Date;
  lastActiveAt: Date;
  endedAt: Date | null;
};

type BookingRow = {
  id: string;
  memberId: string | null;
  phone: string;
  firstName: string;
  lastName: string;
  start: Date;
  end: Date;
  checkedInAt: Date | null;
  canceledAt: Date | null;
};

const BOOKING_SELECT = { id: true, memberId: true, phone: true, firstName: true, lastName: true, start: true, end: true, checkedInAt: true, canceledAt: true } as const;

const initial = (s: string | null | undefined) => (s ?? "").trim().charAt(0).toUpperCase();
const last10 = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").slice(-10);

function publicBooking(b: BookingRow, checkedInAt: Date | null = b.checkedInAt): SessionBooking {
  return { id: b.id, firstName: b.firstName, lastInitial: initial(b.lastName), start: b.start.toISOString(), end: b.end.toISOString(), checkedInAt: checkedInAt ? checkedInAt.toISOString() : null };
}

function view(s: SessionRow): SessionView {
  return { id: s.id, kind: s.kind as SessionKind, firstName: s.firstName, lastInitial: s.lastInitial, unlimitedGuests: s.unlimitedGuests, bookingId: s.bookingId, startedAt: s.startedAt.toISOString() };
}

/** Is this session still in use? Its reservation is running, or the kiosk said GSPro was running a moment ago. */
export function sessionIsLive(
  s: { endedAt: Date | null; lastActiveAt: Date },
  booking: { end: Date; canceledAt: Date | null } | null | undefined,
  now: Date,
): boolean {
  if (s.endedAt) return false;
  if (booking && !booking.canceledAt && booking.end.getTime() > now.getTime()) return true;
  return now.getTime() - s.lastActiveAt.getTime() < SESSION_ACTIVE_GRACE_MS;
}

async function registrationFor(deviceId: string) {
  const reg = await getPrisma().bayAppRegistration.findUnique({
    where: { deviceId },
    select: {
      locationId: true,
      bayNumber: true,
      appVersion: true,
      location: { select: { timezone: true, organizationId: true, bayAppEnabled: true, bayAppWalkInBooking: true, maxBookingMinutes: true } },
    },
  });
  if (!reg) throw new BaySessionError(404, "DEVICE_NOT_REGISTERED", "Device not registered");
  // Sign-in and the locks only apply to kiosks on 1.5.1 or later (the version from the kiosk's last status poll).
  return { ...reg, location: kioskSwitches(reg.location, reg.appVersion) };
}

type Registration = Awaited<ReturnType<typeof registrationFor>>;

// ---------- Reading the session ----------

/**
 * The session in use on this kiosk, or null. `playing` is what the kiosk says
 * about GSPro on this poll; when it is running the session is kept alive.
 * A session that has lapsed is closed here so it stops counting anywhere.
 */
export async function getLiveSession(deviceId: string, opts: { playing?: boolean; now?: Date } = {}): Promise<{ session: SessionRow; booking: BookingRow | null } | null> {
  const prisma = getPrisma();
  const now = opts.now ?? new Date();
  const session = await prisma.baySession.findFirst({ where: { deviceId, endedAt: null }, orderBy: { startedAt: "desc" } });
  if (!session) return null;
  const booking = session.bookingId ? await prisma.booking.findUnique({ where: { id: session.bookingId }, select: BOOKING_SELECT }) : null;

  if (opts.playing && now.getTime() - session.lastActiveAt.getTime() >= SESSION_TOUCH_EVERY_MS) {
    await prisma.baySession.updateMany({ where: { id: session.id, endedAt: null }, data: { lastActiveAt: now } });
    session.lastActiveAt = now;
  }
  if (opts.playing || sessionIsLive(session, booking, now)) return { session, booking };

  await prisma.baySession.updateMany({ where: { id: session.id, endedAt: null }, data: { endedAt: now, endReason: "EXPIRED" } });
  return null;
}

async function playersFor(session: SessionRow, bookingId: string | null): Promise<SessionPlayers | null> {
  if (!bookingId) return null;
  const a = await getPlayerAllowance(bookingId);
  const unlimited = session.unlimitedGuests || a.unlimited;
  const allowedPlayers = unlimited ? null : a.allowedPlayers;
  return {
    allowedPlayers,
    unlimited,
    includedGuests: a.booker.includedGuests,
    bookedGuests: a.booker.bookedGuests,
    paidGuests: a.booker.paidGuests,
    companions: a.companions.map((c) => ({ firstName: c.firstName, lastInitial: c.lastInitial, includedGuests: c.includedGuests })),
    guestFeeCents: GUEST_PLAY_FEE_CENTS,
    unauthorizedGuestFeeCents: UNAUTHORIZED_GUEST_FEE_CENTS,
    canAddGuest: allowedPlayers != null && !!session.memberId && allowedPlayers < BAY_MAX_PLAYERS,
  };
}

/** For the status poll: the session on this kiosk, or null. */
export async function sessionForStatus(deviceId: string, opts: { playing?: boolean; now?: Date } = {}): Promise<SessionView | null> {
  const live = await getLiveSession(deviceId, opts);
  return live ? view(live.session) : null;
}

// ---------- One kiosk at a time ----------

/**
 * Refuse when this member is in use on another kiosk: signed in there, or
 * added as a member to the reservation being played there.
 */
async function assertNotElsewhere(memberId: string, deviceId: string, now: Date, who: "you" | "them") {
  const prisma = getPrisma();
  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  const added = await prisma.bookingCompanion.findMany({ where: { memberId, createdAt: { gt: dayAgo } }, select: { bookingId: true } });
  const addedTo = added.map((c) => c.bookingId);
  const open = await prisma.baySession.findMany({
    where: { endedAt: null, deviceId: { not: deviceId }, OR: [{ memberId }, ...(addedTo.length ? [{ bookingId: { in: addedTo } }] : [])] },
    select: { id: true, bayNumber: true, bookingId: true, lastActiveAt: true, endedAt: true },
    orderBy: { startedAt: "desc" },
    take: 20,
  });
  if (!open.length) return;
  const ids = [...new Set(open.map((s) => s.bookingId).filter((x): x is string => !!x))];
  const bookings = ids.length ? await prisma.booking.findMany({ where: { id: { in: ids } }, select: { id: true, end: true, canceledAt: true } }) : [];
  const byId = new Map(bookings.map((b) => [b.id, b]));
  for (const s of open) {
    if (!sessionIsLive(s, s.bookingId ? byId.get(s.bookingId) : null, now)) continue;
    throw new BaySessionError(
      409,
      "ALREADY_SIGNED_IN",
      who === "you"
        ? `You are already signed in on Bay ${s.bayNumber}. Press Sign Out there first.`
        : `That member is already playing on Bay ${s.bayNumber}. A member can only be on one bay at a time.`,
      { bayNumber: s.bayNumber },
    );
  }
}

// ---------- Sign in ----------

async function startSession(
  reg: Registration,
  deviceId: string,
  now: Date,
  data: { kind: SessionKind; bookingId: string | null; bookingRole: BookingRole | null; memberId: string | null; adminId: string | null; firstName: string; lastInitial: string; unlimitedGuests: boolean },
): Promise<SessionRow> {
  const prisma = getPrisma();
  // One session per kiosk. Whoever was here before is replaced; their reservation is left alone.
  await prisma.baySession.updateMany({ where: { deviceId, endedAt: null }, data: { endedAt: now, endReason: "REPLACED" } });
  return prisma.baySession.create({
    data: { locationId: reg.locationId, bayNumber: reg.bayNumber, deviceId, startedAt: now, lastActiveAt: now, ...data },
  });
}

/** Mark a reservation checked in (once) and record the visit. Returns the check-in time. */
async function checkIn(booking: BookingRow, reg: Registration, now: Date, memberId: string | null, type: "RESERVATION" | "WALK_IN"): Promise<Date> {
  if (booking.checkedInAt) return booking.checkedInAt;
  await getPrisma().booking.updateMany({ where: { id: booking.id, checkedInAt: null }, data: { checkedInAt: now } });
  try {
    await recordBayAppVisit({ bookingId: booking.id, locationId: reg.locationId, bayNumber: reg.bayNumber, phone: booking.phone, enteredAt: now, memberId, type });
  } catch (e) {
    console.warn("[bay-session] visit record failed", e);
  }
  return now;
}

export async function signIn(input: { deviceId: string; phone: string; minutes?: number | null }, now = new Date()): Promise<SignInResult> {
  const prisma = getPrisma();
  const reg = await registrationFor(input.deviceId);
  const { locationId, bayNumber, location } = reg;
  if (!location.bayAppEnabled && !location.bayAppWalkInBooking) {
    throw new BaySessionError(409, "SIGN_IN_OFF", "Sign-in at the bay is turned off for this location.");
  }

  let phone: string;
  try {
    phone = toE164(input.phone);
  } catch {
    throw new BaySessionError(400, "INVALID_PHONE", "Enter a 10-digit phone number.");
  }
  if (last10(phone).length !== 10) throw new BaySessionError(400, "INVALID_PHONE", "Enter a 10-digit phone number.");

  const serverNow = now.toISOString();
  const timezone = location.timezone || "America/New_York";
  const ready = async (session: SessionRow, booking: BookingRow | null, checkedInAt: Date | null, created: boolean): Promise<SignInResult> => {
    let players: SessionPlayers | null = null;
    try {
      players = await playersFor(session, booking?.id ?? null);
    } catch (e) {
      console.warn("[bay-session] player allowance failed", e);
    }
    return { step: "ready", session: view(session), booking: booking ? publicBooking(booking, checkedInAt) : null, players, created, serverNow, timezone };
  };

  const [current, admin] = await Promise.all([
    prisma.booking.findFirst({
      where: { locationId, bayNumber, canceledAt: null, start: { lte: now }, end: { gt: now } },
      select: { ...BOOKING_SELECT, companions: { select: { memberId: true } } },
      orderBy: { start: "asc" },
    }),
    prisma.admin.findUnique({ where: { phone }, select: { id: true, name: true, role: true, locations: { select: { locationId: true } } } }),
  ]);

  // 1. Staff. Unlocks a reservation for whoever is standing there, or plays on a free bay.
  if (admin && (admin.role === "ROOT" || admin.role === "FULL" || admin.locations.some((l) => l.locationId === locationId))) {
    const checkedInAt = current ? await checkIn(current, reg, now, current.memberId, "RESERVATION") : null;
    const name = (admin.name ?? "").trim().split(/\s+/);
    const session = await startSession(reg, input.deviceId, now, {
      kind: "ADMIN",
      bookingId: current?.id ?? null,
      bookingRole: current ? "STAFF" : null,
      memberId: null,
      adminId: admin.id,
      firstName: name[0] || "Staff",
      lastInitial: initial(name.length > 1 ? name[name.length - 1] : ""),
      unlimitedGuests: true,
    });
    console.log(`[bay-session] admin ${admin.id} signed in on bay ${bayNumber} (device ${input.deviceId})`);
    return ready(session, current, checkedInAt, false);
  }

  const member = await findMemberByPhone(phone);

  // 2. A reservation is running on this bay: only the people on it get in.
  if (current) {
    const isHolder = last10(current.phone) === last10(phone) || (!!member && member.id === current.memberId);
    const isCompanion = !!member && current.companions.some((c) => c.memberId === member.id);
    if (!isHolder && !(isCompanion && current.checkedInAt)) {
      throw new BaySessionError(403, "RESERVED", `This bay is reserved for ${current.firstName} ${initial(current.lastName)}. Enter the phone number on that reservation.`, {
        booking: publicBooking(current),
      });
    }
    // The member the reservation belongs to, when the phone on it is not theirs (booked for them by someone else).
    const memberId = isHolder ? (current.memberId ?? member?.id ?? null) : member!.id;
    if (memberId) await assertNotElsewhere(memberId, input.deviceId, now, "you");
    const access = memberId ? await getBookingAccess(memberId) : null;
    const unlimited = access?.guests.unlimited === true;
    const checkedInAt = await checkIn(current, reg, now, memberId, "RESERVATION");
    const session = await startSession(reg, input.deviceId, now, {
      kind: unlimited ? "PGA" : memberId ? "MEMBER" : "GUEST",
      bookingId: current.id,
      bookingRole: isHolder ? "HOLDER" : "COMPANION",
      memberId,
      adminId: null,
      firstName: isHolder ? current.firstName : member!.firstName,
      lastInitial: initial(isHolder ? current.lastName : member!.lastName),
      unlimitedGuests: unlimited,
    });
    return ready(session, current, checkedInAt, false);
  }

  // 3. The bay is free: an active member reserves it from now.
  if (!location.bayAppWalkInBooking) throw new BaySessionError(409, "SIGN_IN_OFF", "Sign-in at the bay is turned off for this location.");
  if (!member) {
    throw new BaySessionError(404, "MEMBER_NOT_FOUND", "We couldn't find a Tee24 membership with that phone number.");
  }
  const access = await getBookingAccess(member.id, now);
  if (!access.eligible) {
    throw new BaySessionError(403, "MEMBERSHIP_INACTIVE", access.title || "No active membership", { reason: access.reason, detail: access.message, firstName: member.firstName });
  }
  await assertNotElsewhere(member.id, input.deviceId, now, "you");

  const maxMinutes = walkInMaxMinutes(location.maxBookingMinutes);
  // Start on the minute, so the end times shown to the player are round.
  const start = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const horizon = new Date(start.getTime() + maxMinutes * 60_000);
  const [bay, next] = await Promise.all([
    prisma.bay.findUnique({ where: { locationId_number: { locationId, number: bayNumber } }, select: { disabled: true } }),
    prisma.booking.findFirst({ where: { locationId, bayNumber, canceledAt: null, start: { gt: now, lt: horizon } }, select: BOOKING_SELECT, orderBy: { start: "asc" } }),
  ]);
  if (bay?.disabled) throw new BaySessionError(409, "BAY_DISABLED", "This bay is closed right now. Please use another bay.");

  const unlimited = access.guests.unlimited;
  const kind: SessionKind = unlimited ? "PGA" : "MEMBER";
  const who = { memberId: member.id, adminId: null, firstName: member.firstName, lastInitial: initial(member.lastName), unlimitedGuests: unlimited };

  // Their own reservation starts within the half hour: let them in early on it.
  if (next && (next.memberId === member.id || last10(next.phone) === last10(phone)) && next.start.getTime() - now.getTime() <= WALK_IN_NOTICE_MINUTES * 60_000) {
    const checkedInAt = await checkIn(next, reg, now, member.id, "RESERVATION");
    const session = await startSession(reg, input.deviceId, now, { kind, bookingId: next.id, bookingRole: "HOLDER", ...who });
    return ready(session, next, checkedInAt, false);
  }

  const gapMinutes = next ? Math.floor((next.start.getTime() - start.getTime()) / 60_000) : maxMinutes;
  const cap = Math.min(maxMinutes, gapMinutes);
  const options = walkInDurations(cap).map((minutes) => ({ minutes, end: new Date(start.getTime() + minutes * 60_000).toISOString() }));
  if (!options.length) {
    throw new BaySessionError(409, "RESERVATION_SOON", `${next!.firstName} ${initial(next!.lastName)}. has this bay reserved and is about to start.`, { booking: publicBooking(next!) });
  }

  if (input.minutes == null) {
    return { step: "duration", member: { firstName: member.firstName, lastInitial: initial(member.lastName) }, options, next: next ? publicBooking(next) : null, serverNow, timezone };
  }

  const minutes = Math.floor(Number(input.minutes));
  if (!Number.isFinite(minutes) || minutes < 1) throw new BaySessionError(400, "INVALID_DURATION", "Choose how long you would like to play.");
  if (minutes > cap) throw new BaySessionError(400, "INVALID_DURATION", `The longest you can play right now is ${cap} minutes.`);
  let end = new Date(start.getTime() + minutes * 60_000);
  if (next && end.getTime() > next.start.getTime()) end = next.start;

  // Same defense-in-depth overlap check createBooking does, right before the insert.
  const conflict = await prisma.booking.findFirst({ where: { locationId, bayNumber, canceledAt: null, start: { lt: end }, end: { gt: start } }, select: { id: true } });
  if (conflict) throw new BaySessionError(409, "BAY_TAKEN", "This bay was just reserved by someone else.");

  const contact = await prisma.member.findUnique({ where: { id: member.id }, select: { email: true } });
  const booking = await prisma.booking.create({
    data: {
      locationId,
      bayNumber,
      start,
      end,
      firstName: member.firstName,
      lastName: member.lastName,
      email: contact?.email ?? "",
      phone,
      memberId: member.id,
      managementToken: crypto.randomBytes(16).toString("hex"),
      checkedInAt: now,
    },
    select: BOOKING_SELECT,
  });
  try {
    await recordBayAppVisit({ bookingId: booking.id, locationId, bayNumber, phone, enteredAt: now, memberId: member.id, type: "WALK_IN" });
  } catch (e) {
    console.warn("[bay-session] visit record failed", e);
  }
  const session = await startSession(reg, input.deviceId, now, { kind, bookingId: booking.id, bookingRole: "CREATED", ...who });
  console.log(`[bay-session] booking ${booking.id}: bay ${bayNumber}, ${minutes} min, member ${member.id} (device ${input.deviceId})`);
  return ready(session, booking, now, true);
}

// ---------- Sign out ----------

/**
 * End the session on this kiosk. The reservation it was playing on ends now as
 * well, so the bay is free again, unless the session belonged to an admin or to
 * a member who was only added to someone else's reservation.
 */
export async function signOut(input: { deviceId: string; reason: SessionEndReason }, now = new Date()) {
  const prisma = getPrisma();
  const open = await prisma.baySession.findMany({ where: { deviceId: input.deviceId, endedAt: null }, select: { id: true, bookingId: true, bookingRole: true } });
  if (!open.length) return { ok: true, ended: 0, released: 0 };
  await prisma.baySession.updateMany({ where: { id: { in: open.map((s) => s.id) }, endedAt: null }, data: { endedAt: now, endReason: input.reason } });

  let released = 0;
  if (input.reason !== "REPLACED" && input.reason !== "EXPIRED") {
    const ids = open.filter((s) => s.bookingId && (s.bookingRole === "CREATED" || s.bookingRole === "HOLDER")).map((s) => s.bookingId!);
    if (ids.length) {
      // Only a reservation that is running: one that has not started yet is still theirs to come back to.
      const r = await prisma.booking.updateMany({ where: { id: { in: ids }, canceledAt: null, start: { lte: now }, end: { gt: now } }, data: { end: now } });
      released = r.count;
    }
  }
  console.log(`[bay-session] device ${input.deviceId}: ${open.length} session(s) ended (${input.reason}), ${released} reservation(s) released`);
  return { ok: true, ended: open.length, released };
}

// ---------- More players ----------

async function requireSession(deviceId: string, now: Date) {
  const live = await getLiveSession(deviceId, { now });
  if (!live) throw new BaySessionError(409, "NOT_SIGNED_IN", "Nobody is signed in on this bay. Sign in first.");
  if (!live.session.bookingId || !live.booking || live.booking.canceledAt) throw new BaySessionError(409, "NO_RESERVATION", "There is no reservation on this bay to add players to.");
  return { session: live.session, booking: live.booking };
}

/** "Add another member": a second member's phone number adds their own allowance to this bay. */
export async function addMember(input: { deviceId: string; phone: string }, now = new Date()) {
  const { session, booking } = await requireSession(input.deviceId, now);
  const digits = last10(input.phone);
  if (digits.length !== 10) throw new BaySessionError(400, "INVALID_PHONE", "Enter a 10-digit phone number.");
  const other = await findMemberByPhone(`+1${digits}`);
  if (other) await assertNotElsewhere(other.id, input.deviceId, now, "them");
  try {
    const result = await addCompanionByPhone(booking.id, digits);
    return { added: result.added, players: await playersFor(session, booking.id) };
  } catch (e) {
    if (e instanceof BayPlayersError) throw new BaySessionError(e.status, e.code, e.message);
    throw e;
  }
}

/**
 * "Add a guest": more playing guests on this bay, billed to the signed-in
 * member at the guest fee each. `count` is how many (default one): the
 * too-many-players modal asks for every player who is not covered at once.
 */
export async function addGuest(input: { deviceId: string; count?: number | null }, now = new Date()) {
  const prisma = getPrisma();
  const reg = await registrationFor(input.deviceId);
  const { session, booking } = await requireSession(input.deviceId, now);
  if (!session.memberId) throw new BaySessionError(409, "NO_MEMBER", "A member needs to be signed in to add a guest.");
  const count = input.count == null ? 1 : Math.floor(Number(input.count));
  if (!Number.isFinite(count) || count < 1) throw new BaySessionError(400, "INVALID_COUNT", "Say how many guests to add.");
  const before = await playersFor(session, booking.id);
  if (!before || before.allowedPlayers == null) throw new BaySessionError(409, "NOT_NEEDED", "There is no guest limit on this bay.");
  const room = BAY_MAX_PLAYERS - before.allowedPlayers;
  if (!before.canAddGuest || room < 1) throw new BaySessionError(409, "BAY_FULL", `A bay holds ${BAY_MAX_PLAYERS} players.`);
  // Never charge for part of what was asked: the kiosk showed a price for `count` guests.
  if (count > room) {
    throw new BaySessionError(409, "BAY_FULL", `A bay holds ${BAY_MAX_PLAYERS} players, so only ${room} more ${room === 1 ? "guest" : "guests"} can be added. Remove a player in GSPro first.`, { room });
  }

  const member = await prisma.member.findUnique({ where: { id: session.memberId }, select: { organizationId: true } });
  if (!member) throw new BaySessionError(404, "MEMBER_NOT_FOUND", "Member not found");

  const fee = GUEST_PLAY_FEE_CENTS;
  const total = fee * count;
  const timezone = reg.location.timezone || "America/New_York";
  const when = now.toLocaleString("en-US", { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  // Loaded here so the status poll, which only reads sessions, does not pull in billing.
  const { createInvoice, chargeInvoiceWithDefaultCard } = await import("@/services/billing.service");
  let invoiceId: string;
  try {
    const inv = await createInvoice({
      organizationId: member.organizationId ?? reg.location.organizationId,
      locationId: reg.locationId,
      memberId: session.memberId,
      description: `Playing guest fee${count > 1 ? ` (${count} guests)` : ""} — Bay ${reg.bayNumber}, ${when}`,
      dueDate: now,
      lines: [{ description: `Playing guest (${when})`, quantity: count, unitCents: fee }],
      adminNotes: `Added at the bay kiosk (Bay ${reg.bayNumber}, reservation ${booking.id}, session ${session.id}).`,
    });
    invoiceId = inv.id;
  } catch (e) {
    console.error("[bay-session] guest invoice failed", e);
    throw new BaySessionError(502, "INVOICE_FAILED", "We couldn't add the guest right now. Please try again.");
  }

  // The guest counts from here on, whatever happens to the charge: the invoice is on the account.
  const fresh = await prisma.booking.findUnique({ where: { id: booking.id }, select: { guestCount: true, guestInvoiceId: true } });
  await prisma.booking.update({
    where: { id: booking.id },
    data: {
      guestCount: Math.max(fresh?.guestCount ?? 0, before.includedGuests) + count,
      paidGuestCount: { increment: count },
      guestFeeCents: { increment: total },
      ...(fresh?.guestInvoiceId ? {} : { guestInvoiceId: invoiceId }),
    },
  });

  let charged = false;
  try {
    await chargeInvoiceWithDefaultCard(invoiceId);
    charged = true;
  } catch (e) {
    // No card on file, or the card was declined: the invoice stays open and is collected like any other.
    console.warn(`[bay-session] guest invoice ${invoiceId} not charged at the bay: ${e instanceof Error ? e.message : e}`);
  }
  return { invoiceId, feeCents: total, count, charged, players: await playersFor(session, booking.id) };
}

// ---------- Attendance ----------

/** Record an attendance Visit for a check-in at the bay (once per booking). */
export async function recordBayAppVisit(opts: { bookingId: string; locationId: string; bayNumber: number; phone: string; enteredAt: Date; memberId?: string | null; type?: "RESERVATION" | "WALK_IN" }) {
  const prisma = getPrisma();
  const existing = await prisma.visit.findFirst({ where: { bookingId: opts.bookingId, source: "BAY_APP" }, select: { id: true } });
  if (existing) return;

  let memberId = opts.memberId ?? null;
  if (!memberId) {
    const booking = await prisma.booking.findUnique({ where: { id: opts.bookingId }, select: { memberId: true, email: true } });
    memberId = booking?.memberId ?? null;
    if (!memberId) {
      const digits = last10(opts.phone);
      const member = await prisma.member.findFirst({
        where: {
          locationId: opts.locationId,
          status: { not: "MERGED" },
          OR: [...(booking?.email ? [{ email: booking.email.toLowerCase() }] : []), ...(digits.length === 10 ? [{ phone: { contains: digits } }] : [])],
        },
        select: { id: true },
      });
      memberId = member?.id ?? null;
    }
  }
  const type = opts.type ?? "RESERVATION";
  const bay = await prisma.bay.findFirst({ where: { locationId: opts.locationId, number: opts.bayNumber }, select: { id: true } });
  const visit = await prisma.visit.create({
    data: { memberId, locationId: opts.locationId, bayId: bay?.id ?? null, bookingId: opts.bookingId, type, source: "BAY_APP", enteredAt: opts.enteredAt, unlockCount: 1 },
  });
  if (memberId) {
    void emitMemberEvent("visit.checked-in", { memberId, locationId: opts.locationId, refs: { visitId: visit.id }, vars: { visitType: type, source: "BAY_APP" } });
  }
}
