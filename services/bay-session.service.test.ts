import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------- A small in-memory stand-in for the tables the service touches ----------

type Row = Record<string, unknown>;
const tables = {
  booking: [] as Row[],
  baySession: [] as Row[],
  bookingCompanion: [] as Row[],
  admin: [] as Row[],
  member: [] as Row[],
  visit: [] as Row[],
  bayCheckReport: [] as Row[],
};
let registrations: Record<string, Row> = {};
let bayDisabled = false;
let seq = 0;

/** Just enough of Prisma's `where`: equality, null, in, not, date ranges and OR. */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === "OR") {
      if (!(cond as Row[]).some((w) => matches(row, w))) return false;
      continue;
    }
    const v = row[key];
    if (cond === null) {
      if (v != null) return false;
    } else if (cond instanceof Date) {
      if (!(v instanceof Date) || v.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === "object") {
      const c = cond as { in?: unknown[]; not?: unknown; lt?: Date; lte?: Date; gt?: Date; gte?: Date; endsWith?: string; equals?: string };
      if (c.in && !c.in.includes(v)) return false;
      if (c.endsWith != null && !(typeof v === "string" && v.endsWith(c.endsWith))) return false;
      if (c.equals != null && !(typeof v === "string" && v.toLowerCase() === c.equals.toLowerCase())) return false;
      if ("not" in c && v === c.not) return false;
      const t = v instanceof Date ? v.getTime() : null;
      if (c.lt && !(t != null && t < c.lt.getTime())) return false;
      if (c.lte && !(t != null && t <= c.lte.getTime())) return false;
      if (c.gt && !(t != null && t > c.gt.getTime())) return false;
      if (c.gte && !(t != null && t >= c.gte.getTime())) return false;
    } else if (v !== cond) return false;
  }
  return true;
}

function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === "object" && !(v instanceof Date) && "increment" in (v as Row)) row[k] = ((row[k] as number) ?? 0) + ((v as { increment: number }).increment);
    else row[k] = v;
  }
}

const byStart = (order: Row | undefined) => (a: Row, b: Row) => {
  const [field, dir] = Object.entries(order ?? { start: "asc" })[0];
  const d = (a[field] as Date).getTime() - (b[field] as Date).getTime();
  return dir === "desc" ? -d : d;
};

/** A booking as the service reads it, with the members added to it. */
const withCompanions = (b: Row | undefined) =>
  b
    ? {
        ...b,
        companions: tables.bookingCompanion
          .filter((c) => c.bookingId === b.id)
          .map((c) => ({ ...c, member: tables.member.find((m) => m.id === c.memberId) })),
      }
    : null;

const db = {
  bayAppRegistration: { findUnique: vi.fn(async ({ where }: { where: { deviceId: string } }) => registrations[where.deviceId] ?? null) },
  bay: { findUnique: vi.fn(async () => ({ disabled: bayDisabled })), findFirst: vi.fn(async () => ({ id: "bay-row" })) },
  admin: { findUnique: vi.fn(async ({ where }: { where: Row }) => tables.admin.find((a) => matches(a, where)) ?? null) },
  member: {
    findUnique: vi.fn(async ({ where }: { where: Row }) => tables.member.find((m) => matches(m, where)) ?? null),
    findFirst: vi.fn(async () => null),
  },
  booking: {
    findFirst: vi.fn(async ({ where, orderBy }: { where: Row; orderBy?: Row }) => withCompanions(tables.booking.filter((b) => matches(b, where)).sort(byStart(orderBy))[0])),
    findUnique: vi.fn(async ({ where }: { where: Row }) => withCompanions(tables.booking.find((b) => matches(b, where)))),
    findMany: vi.fn(async ({ where }: { where: Row }) => tables.booking.filter((b) => matches(b, where))),
    create: vi.fn(async ({ data }: { data: Row }) => {
      const row = { id: `bk${++seq}`, canceledAt: null, guestCount: 0, paidGuestCount: 0, guestFeeCents: 0, guestInvoiceId: null, ...data };
      tables.booking.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = tables.booking.find((b) => matches(b, where))!;
      apply(row, data);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const rows = tables.booking.filter((b) => matches(b, where));
      rows.forEach((r) => apply(r, data));
      return { count: rows.length };
    }),
  },
  baySession: {
    findFirst: vi.fn(async ({ where }: { where: Row }) => tables.baySession.filter((s) => matches(s, where)).sort(byStart({ startedAt: "desc" }))[0] ?? null),
    findMany: vi.fn(async ({ where }: { where: Row }) => tables.baySession.filter((s) => matches(s, where))),
    create: vi.fn(async ({ data }: { data: Row }) => {
      const row = { id: `s${++seq}`, endedAt: null, endReason: null, ...data };
      tables.baySession.push(row);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const rows = tables.baySession.filter((s) => matches(s, where));
      rows.forEach((r) => apply(r, data));
      return { count: rows.length };
    }),
  },
  bookingCompanion: {
    findMany: vi.fn(async ({ where }: { where: Row }) => tables.bookingCompanion.filter((c) => matches(c, where))),
    upsert: vi.fn(async ({ where, create, update }: { where: { bookingId_memberId: Row }; create: Row; update: Row }) => {
      const hit = tables.bookingCompanion.find((c) => matches(c, where.bookingId_memberId));
      if (hit) return apply(hit, update);
      tables.bookingCompanion.push({ id: `c${++seq}`, createdAt: NOW, ...create });
    }),
  },
  bayCheckReport: { findFirst: vi.fn(async ({ where }: { where: Row }) => tables.bayCheckReport.find((r) => matches(r, where)) ?? null) },
  location: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ name: where.id === "loc2" ? "Tee24 Clarksville" : "Tee24 Louisville", timezone: "America/Chicago" })) },
  visit: {
    findFirst: vi.fn(async ({ where }: { where: Row }) => [...tables.visit].filter((v) => matches(v, where)).sort(byStart({ enteredAt: "asc" }))[0] ?? null),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = tables.visit.find((v) => matches(v, where))!;
      apply(row, data);
      return row;
    }),
    create: vi.fn(async ({ data }: { data: Row }) => {
      const row = { id: `v${++seq}`, ...data };
      tables.visit.push(row);
      return row;
    }),
  },
};
vi.mock("@/lib/db", () => ({ getPrisma: () => db }));
vi.mock("@/lib/events", () => ({ emitMemberEvent: vi.fn() }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: vi.fn() }));
const auditLog = vi.fn();
vi.mock("@/lib/audit", () => ({ audit: (entry: unknown) => auditLog(entry) }));

/** Phone (last 10 digits) -> member, the way findMemberByPhone answers. */
const phoneBook: Record<string, string> = {};
vi.mock("@/services/mobile-auth.service", () => ({
  findMemberByPhone: vi.fn(async (e164: string) => {
    const id = phoneBook[e164.replace(/\D/g, "").slice(-10)];
    return id ? tables.member.find((m) => m.id === id) : null;
  }),
}));

type Access = { eligible: boolean; included: number; unlimited: boolean };
const access: Record<string, Access> = {};
vi.mock("@/services/mobile-booking-access.service", () => ({
  GUEST_PLAY_FEE_CENTS: 2500,
  UNAUTHORIZED_GUEST_FEE_CENTS: 5000,
  getBookingAccess: vi.fn(async (memberId: string) => {
    const a = access[memberId] ?? { eligible: false, included: 0, unlimited: false };
    return { eligible: a.eligible, reason: a.eligible ? "ACTIVE" : "NO_MEMBERSHIP", title: a.eligible ? "The Gilmore" : "No active membership", message: "Only active members and pass holders can reserve bays.", guests: { included: a.included, unlimited: a.unlimited } };
  }),
}));

const billing = { createInvoice: vi.fn(), chargeInvoiceWithDefaultCard: vi.fn() };
vi.mock("@/services/billing.service", () => billing);

import { addGuest, addMember, extendReservation, extensionOfferFor, getLiveSession, sessionAndExtensionForStatus, sessionIsLive, signIn, signOut, SESSION_ACTIVE_GRACE_MS } from "./bay-session.service";

// ---------- Fixtures ----------

const NOW = new Date("2026-12-11T20:00:20.000Z");
const at = (minutesFromNow: number) => new Date(Date.UTC(2026, 11, 11, 20, 0, 0) + minutesFromNow * 60_000);
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

const ANNA = "9315550101"; // member, covers herself only
const BEN = "9315550102"; // member with one included guest
const PGA = "9315550103"; // PGA membership: no guest limit
const LAPSED = "9315550104"; // a member record with no active membership
const STAFF = "9315550199"; // admin
const STRANGER = "9315550000";

function register(deviceId: string, bayNumber: number, location: Row = {}, appVersion: string | null = "1.5.1") {
  registrations[deviceId] = {
    locationId: "loc1",
    bayNumber,
    appVersion,
    location: { timezone: "America/Chicago", organizationId: "org1", bayAppEnabled: true, bayAppWalkInBooking: true, maxBookingMinutes: 180, ...location },
  };
}

function member(id: string, phone: string, firstName: string, lastName: string, a: Access) {
  tables.member.push({ id, firstName, lastName, email: `${firstName.toLowerCase()}@example.com`, organizationId: "org1" });
  phoneBook[phone] = id;
  access[id] = a;
}

function reservation(row: Row) {
  const b = { canceledAt: null, checkedInAt: null, memberId: null, phone: "", lastName: "", guestCount: 0, paidGuestCount: 0, guestFeeCents: 0, guestInvoiceId: null, locationId: "loc1", bayNumber: 11, ...row };
  tables.booking.push(b);
  return b;
}

const session = (id: string) => tables.baySession.find((s) => s.id === id)!;
const booking = (id: string) => tables.booking.find((b) => b.id === id)!;

async function play(phone: string, minutes = 60, deviceId = "dev11", when = NOW) {
  const r = await signIn({ deviceId, phone, minutes }, when);
  if (r.step !== "ready") throw new Error(`expected ready, got ${r.step}`);
  return r;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const t of Object.values(tables)) t.length = 0;
  for (const k of Object.keys(phoneBook)) delete phoneBook[k];
  for (const k of Object.keys(access)) delete access[k];
  registrations = {};
  bayDisabled = false;
  seq = 0;
  register("dev11", 11);
  register("dev12", 12);
  member("m-anna", ANNA, "Anna", "Reyes", { eligible: true, included: 0, unlimited: false });
  member("m-ben", BEN, "Ben", "Ortiz", { eligible: true, included: 1, unlimited: false });
  member("m-pga", PGA, "Matt", "Snyder", { eligible: true, included: 0, unlimited: true });
  member("m-lapsed", LAPSED, "Lee", "Park", { eligible: false, included: 0, unlimited: false });
  tables.admin.push({ id: "a1", phone: `+1${STAFF}`, name: "Robert Gilliam", role: "FULL", locations: [] });
  billing.createInvoice.mockImplementation(async () => ({ id: `inv${++seq}` }));
  billing.chargeInvoiceWithDefaultCard.mockResolvedValue({});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

// ---------- Tests ----------

describe("sessionIsLive", () => {
  const s = { endedAt: null, lastActiveAt: NOW };
  it("is live while its reservation is running, however long ago the kiosk reported in", () => {
    expect(sessionIsLive({ ...s, lastActiveAt: later(-120) }, { end: later(5), canceledAt: null }, NOW)).toBe(true);
  });
  it("outlives the reservation only while the kiosk keeps reporting GSPro running", () => {
    const ended = { end: later(-30), canceledAt: null };
    expect(sessionIsLive({ ...s, lastActiveAt: later(-1) }, ended, NOW)).toBe(true);
    expect(sessionIsLive({ ...s, lastActiveAt: new Date(NOW.getTime() - SESSION_ACTIVE_GRACE_MS) }, ended, NOW)).toBe(false);
    expect(sessionIsLive({ ...s, lastActiveAt: later(-10) }, null, NOW)).toBe(false);
  });
  it("is over once signed out, and a cancelled reservation does not hold it open", () => {
    expect(sessionIsLive({ ...s, endedAt: NOW }, { end: later(5), canceledAt: null }, NOW)).toBe(false);
    expect(sessionIsLive({ ...s, lastActiveAt: later(-10) }, { end: later(5), canceledAt: NOW }, NOW)).toBe(false);
  });
});

describe("signIn on a free bay", () => {
  it("refuses a number that is not a member, and a member with no active membership", async () => {
    await expect(signIn({ deviceId: "dev11", phone: STRANGER }, NOW)).rejects.toMatchObject({ status: 404, code: "MEMBER_NOT_FOUND" });
    await expect(signIn({ deviceId: "dev11", phone: LAPSED }, NOW)).rejects.toMatchObject({ status: 403, code: "MEMBERSHIP_INACTIVE", data: { firstName: "Lee" } });
    await expect(signIn({ deviceId: "dev11", phone: "555" }, NOW)).rejects.toMatchObject({ status: 400, code: "INVALID_PHONE" });
    expect(tables.booking).toHaveLength(0);
    expect(tables.baySession).toHaveLength(0);
  });

  it("is off unless the location has sign-in or the locks switched on", async () => {
    register("dev11", 11, { bayAppEnabled: false, bayAppWalkInBooking: false });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "SIGN_IN_OFF" });
    // Locks only: there is no reservation to unlock, and Play does not reserve the bay.
    register("dev11", 11, { bayAppEnabled: true, bayAppWalkInBooking: false });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "SIGN_IN_OFF" });
    await expect(signIn({ deviceId: "nope", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 404, code: "DEVICE_NOT_REGISTERED" });
  });

  it("is off for a kiosk older than 1.5.1 even with the location's switches on", async () => {
    for (const v of ["1.5.0", "1.4.7", null]) {
      register("dev11", 11, {}, v);
      await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "SIGN_IN_OFF" });
    }
    register("dev11", 11, {}, "1.5.1");
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).resolves.toMatchObject({ step: "duration" });
    expect(tables.baySession).toHaveLength(0);
  });

  it("asks an active member how long they want, without reserving anything yet", async () => {
    const r = await signIn({ deviceId: "dev11", phone: `(931) 555-0101` }, NOW);
    if (r.step !== "duration") throw new Error(`expected duration, got ${r.step}`);
    expect(r.member).toEqual({ firstName: "Anna", lastInitial: "R" });
    expect(r.options.map((o) => o.minutes)).toEqual([30, 60, 90, 120, 150, 180]);
    expect(r.options[0].end).toBe(at(30).toISOString());
    expect(r.next).toBeNull();
    expect(tables.booking).toHaveLength(0);
    expect(tables.baySession).toHaveLength(0);
  });

  it("reserves the bay from now in the member's name, checked in, and signs them in", async () => {
    const r = await play(BEN, 90);
    const b = booking(r.booking!.id);
    expect(b).toMatchObject({ locationId: "loc1", bayNumber: 11, memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", email: "ben@example.com", phone: `+1${BEN}`, checkedInAt: NOW });
    expect(b.start).toEqual(at(0));
    expect(b.end).toEqual(at(90));
    expect(r.created).toBe(true);
    expect(r.session).toMatchObject({ kind: "MEMBER", firstName: "Ben", lastInitial: "O", unlimitedGuests: false, bookingId: b.id });
    expect(session(r.session.id)).toMatchObject({ bookingRole: "CREATED", memberId: "m-ben", deviceId: "dev11", bayNumber: 11 });
    // Ben plus the one guest his membership includes.
    expect(r.players).toMatchObject({ allowedPlayers: 2, includedGuests: 1, unlimited: false, guestFeeCents: 2500, unauthorizedGuestFeeCents: 5000, canAddGuest: true });
    expect(tables.visit).toHaveLength(1);
    expect(tables.visit[0]).toMatchObject({ memberId: "m-ben", bookingId: b.id, type: "WALK_IN", source: "BAY_APP" });
  });

  it("never runs into the next reservation", async () => {
    reservation({ id: "nx", firstName: "Chris", lastName: "Brown", phone: "+19315550777", start: at(105), end: at(165) });
    const plan = await signIn({ deviceId: "dev11", phone: ANNA }, NOW);
    if (plan.step !== "duration") throw new Error("expected duration");
    expect(plan.options.map((o) => o.minutes)).toEqual([30, 60, 90, 105]);
    expect(plan.next).toMatchObject({ id: "nx", firstName: "Chris", lastInitial: "B" });
    await expect(signIn({ deviceId: "dev11", phone: ANNA, minutes: 180 }, NOW)).rejects.toMatchObject({ status: 400, code: "INVALID_DURATION" });
    const r = await play(ANNA, 105);
    expect(booking(r.booking!.id).end).toEqual(at(105));
  });

  it("refuses when someone else's reservation is about to start", async () => {
    reservation({ id: "nx", firstName: "Chris", lastName: "Brown", phone: "+19315550777", start: later(0.5), end: at(60) });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "RESERVATION_SOON" });
  });

  it("lets a member in early on their own reservation instead of making a second one", async () => {
    reservation({ id: "mine", memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: at(20), end: at(80) });
    const r = await signIn({ deviceId: "dev11", phone: ANNA }, NOW);
    if (r.step !== "ready") throw new Error("expected ready");
    expect(r.created).toBe(false);
    expect(r.booking).toMatchObject({ id: "mine", checkedInAt: NOW.toISOString() });
    expect(tables.booking).toHaveLength(1);
    expect(session(r.session.id)).toMatchObject({ bookingRole: "HOLDER", bookingId: "mine" });
  });

  it("refuses a closed bay", async () => {
    bayDisabled = true;
    await expect(signIn({ deviceId: "dev11", phone: ANNA, minutes: 60 }, NOW)).rejects.toMatchObject({ status: 409, code: "BAY_DISABLED" });
  });
});

describe("signIn on a reserved bay", () => {
  it("checks in the holder by the phone number on the reservation, member or not", async () => {
    reservation({ id: "cur", firstName: "Chris", lastName: "Brown", phone: "(931) 555-0777", start: at(0), end: at(60) });
    const r = await signIn({ deviceId: "dev11", phone: "9315550777" }, NOW);
    if (r.step !== "ready") throw new Error("expected ready");
    expect(booking("cur").checkedInAt).toEqual(NOW);
    expect(r.session).toMatchObject({ kind: "GUEST", firstName: "Chris", lastInitial: "B" });
    // No member on the reservation: nothing to check players against.
    expect(r.players).toMatchObject({ allowedPlayers: null, canAddGuest: false });
  });

  it("checks in the member the reservation belongs to even with a lapsed membership", async () => {
    reservation({ id: "cur", memberId: "m-lapsed", firstName: "Lee", lastName: "Park", phone: "+19315559999", start: at(0), end: at(60) });
    const r = await signIn({ deviceId: "dev11", phone: LAPSED }, NOW);
    expect(r).toMatchObject({ step: "ready", session: { kind: "MEMBER", firstName: "Lee" } });
  });

  it("refuses anyone else, and tells them who has the bay", async () => {
    reservation({ id: "cur", memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
    await expect(signIn({ deviceId: "dev11", phone: ANNA, minutes: 60 }, NOW)).rejects.toMatchObject({ status: 403, code: "RESERVED", data: { booking: { id: "cur", firstName: "Ben", lastInitial: "O" } } });
    await expect(signIn({ deviceId: "dev11", phone: STRANGER }, NOW)).rejects.toMatchObject({ code: "RESERVED" });
    expect(booking("cur").checkedInAt).toBeNull();
    expect(tables.baySession).toHaveLength(0);
  });

  it("lets a member who was added to the bay back in, once the holder has unlocked it", async () => {
    reservation({ id: "cur", memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
    tables.bookingCompanion.push({ id: "c0", bookingId: "cur", memberId: "m-anna", includedGuests: 0, unlimitedGuests: false, createdAt: NOW });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ code: "RESERVED" });
    booking("cur").checkedInAt = NOW;
    const r = await signIn({ deviceId: "dev11", phone: ANNA }, NOW);
    if (r.step !== "ready") throw new Error("expected ready");
    expect(session(r.session.id)).toMatchObject({ bookingRole: "COMPANION", memberId: "m-anna" });
  });
});

describe("admins and the PGA membership", () => {
  it("an admin unlocks someone else's reservation with no guest limit", async () => {
    reservation({ id: "cur", memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
    const r = await signIn({ deviceId: "dev11", phone: STAFF }, NOW);
    if (r.step !== "ready") throw new Error("expected ready");
    expect(r.session).toMatchObject({ kind: "ADMIN", firstName: "Robert", lastInitial: "G", unlimitedGuests: true, bookingId: "cur" });
    expect(r.players).toMatchObject({ allowedPlayers: null, unlimited: true, canAddGuest: false });
    expect(booking("cur").checkedInAt).toEqual(NOW);
    expect(session(r.session.id)).toMatchObject({ bookingRole: "STAFF", adminId: "a1", memberId: null });
  });

  it("an admin plays on a free bay without reserving it or picking a time", async () => {
    const r = await signIn({ deviceId: "dev11", phone: STAFF }, NOW);
    expect(r).toMatchObject({ step: "ready", booking: null, players: null, session: { kind: "ADMIN", unlimitedGuests: true, bookingId: null } });
    expect(tables.booking).toHaveLength(0);
  });

  it("an admin without access to this location is treated like anyone else", async () => {
    tables.admin[0].role = "SCOPED";
    await expect(signIn({ deviceId: "dev11", phone: STAFF }, NOW)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    tables.admin[0].locations = [{ locationId: "loc1" }];
    expect(await signIn({ deviceId: "dev11", phone: STAFF }, NOW)).toMatchObject({ step: "ready", session: { kind: "ADMIN" } });
  });

  it("a PGA membership holder signs in like a member but has no guest limit", async () => {
    const r = await play(PGA, 60);
    expect(r.session).toMatchObject({ kind: "PGA", firstName: "Matt", unlimitedGuests: true });
    expect(r.players).toMatchObject({ allowedPlayers: null, unlimited: true, canAddGuest: false });
    expect(booking(r.booking!.id)).toMatchObject({ memberId: "m-pga" });
  });
});

describe("one kiosk at a time", () => {
  it("refuses a member who is signed in on another bay until they sign out there", async () => {
    await play(ANNA, 60, "dev11");
    await expect(signIn({ deviceId: "dev12", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "ALREADY_SIGNED_IN", data: { bayNumber: 11 } });
    await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, later(5));
    expect(await signIn({ deviceId: "dev12", phone: ANNA }, later(5))).toMatchObject({ step: "duration" });
  });

  it("holds the rule on their own reservation too", async () => {
    await play(ANNA, 60, "dev11");
    reservation({ id: "second", bayNumber: 12, memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: at(0), end: at(60) });
    await expect(signIn({ deviceId: "dev12", phone: ANNA }, NOW)).rejects.toMatchObject({ code: "ALREADY_SIGNED_IN" });
    expect(booking("second").checkedInAt).toBeNull();
  });

  it("counts a member who was added to another bay", async () => {
    await play(BEN, 60, "dev11");
    await addMember({ deviceId: "dev11", phone: ANNA }, NOW);
    await expect(signIn({ deviceId: "dev12", phone: ANNA }, NOW)).rejects.toMatchObject({ code: "ALREADY_SIGNED_IN", data: { bayNumber: 11 } });
  });

  it("does not let a member who is playing elsewhere be added to this bay", async () => {
    await play(ANNA, 60, "dev12");
    await play(BEN, 60, "dev11");
    await expect(addMember({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "ALREADY_SIGNED_IN", data: { bayNumber: 12 } });
    expect(tables.bookingCompanion).toHaveLength(0);
  });

  it("lets the same member back in on the same kiosk", async () => {
    const first = await play(ANNA, 60);
    // GSPro closed without Sign Out reaching the server: the reservation is still theirs.
    const again = await signIn({ deviceId: "dev11", phone: ANNA }, later(10));
    if (again.step !== "ready") throw new Error("expected ready");
    expect(again.booking!.id).toBe(first.booking!.id);
    expect(session(first.session.id)).toMatchObject({ endReason: "REPLACED" });
    expect(tables.booking).toHaveLength(1);
  });

  it("does not hold admins to it", async () => {
    await signIn({ deviceId: "dev11", phone: STAFF }, NOW);
    expect(await signIn({ deviceId: "dev12", phone: STAFF }, NOW)).toMatchObject({ step: "ready" });
  });

  it("forgets a session nobody is using any more", async () => {
    const r = await play(ANNA, 30, "dev11");
    // Their half hour ended and the kiosk has not reported GSPro running since.
    expect(await signIn({ deviceId: "dev12", phone: ANNA }, later(45))).toMatchObject({ step: "duration" });
    expect(await getLiveSession("dev11", { now: later(45) })).toBeNull();
    expect(session(r.session.id)).toMatchObject({ endReason: "EXPIRED" });
  });
});

describe("a session that runs past its reservation", () => {
  it("stays in use while the kiosk reports GSPro running", async () => {
    const r = await play(ANNA, 30);
    for (const m of [10, 20, 29, 31, 33, 35, 37, 39]) expect(await getLiveSession("dev11", { playing: true, now: later(m) })).not.toBeNull();
    // A poll that says GSPro is not running does not end it straight away...
    expect(await getLiveSession("dev11", { playing: false, now: later(40) })).not.toBeNull();
    await expect(signIn({ deviceId: "dev12", phone: ANNA }, later(40))).rejects.toMatchObject({ code: "ALREADY_SIGNED_IN" });
    // ...but it lapses once the kiosk has been quiet for a few minutes.
    expect(await getLiveSession("dev11", { playing: false, now: later(43) })).toBeNull();
    expect(session(r.session.id).endedAt).toEqual(later(43));
  });
});

describe("signOut", () => {
  it("ends the reservation the sign-in made, so the bay is free again", async () => {
    const r = await play(ANNA, 120);
    expect(await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, later(40))).toMatchObject({ ended: 1, released: 1 });
    expect(booking(r.booking!.id).end).toEqual(later(40));
    expect(session(r.session.id)).toMatchObject({ endedAt: later(40), endReason: "SIGN_OUT" });
    expect(await signIn({ deviceId: "dev11", phone: BEN }, later(41))).toMatchObject({ step: "duration" });
  });

  it("does the same for the inactivity close and for GSPro closing, and for a reservation made in advance", async () => {
    for (const reason of ["IDLE", "GSPRO_EXIT"] as const) {
      const id = `adv-${reason}`;
      reservation({ id, bayNumber: 12, memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
      await signIn({ deviceId: "dev12", phone: BEN }, NOW);
      expect(await signOut({ deviceId: "dev12", reason }, later(15))).toMatchObject({ released: 1 });
      expect(booking(id).end).toEqual(later(15));
      booking(id).canceledAt = NOW; // out of the way for the next round
    }
  });

  it("leaves a reservation that has not started yet", async () => {
    reservation({ id: "mine", memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: at(20), end: at(80) });
    await signIn({ deviceId: "dev11", phone: ANNA }, NOW);
    expect(await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, later(5))).toMatchObject({ ended: 1, released: 0 });
    expect(booking("mine").end).toEqual(at(80));
  });

  it("never ends someone else's reservation when an admin or an added member leaves", async () => {
    reservation({ id: "cur", memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
    await signIn({ deviceId: "dev11", phone: STAFF }, NOW);
    expect(await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, later(5))).toMatchObject({ ended: 1, released: 0 });
    tables.bookingCompanion.push({ id: "c0", bookingId: "cur", memberId: "m-anna", includedGuests: 0, unlimitedGuests: false, createdAt: NOW });
    await signIn({ deviceId: "dev11", phone: ANNA }, later(6));
    expect(await signOut({ deviceId: "dev11", reason: "IDLE" }, later(20))).toMatchObject({ ended: 1, released: 0 });
    expect(booking("cur").end).toEqual(at(60));
  });

  it("is harmless when nobody is signed in", async () => {
    expect(await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, NOW)).toEqual({ ok: true, ended: 0, released: 0 });
  });

  it("tells the kiosk whose reservation it is, so the sign-out confirmation can say what is cancelled", async () => {
    const made = await play(ANNA, 60);
    expect(made.session).toMatchObject({ bookingId: made.booking!.id, bookingRole: "CREATED" });
    reservation({ id: "held", bayNumber: 12, memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
    const held = await signIn({ deviceId: "dev12", phone: BEN }, NOW);
    expect(held).toMatchObject({ step: "ready", session: { bookingId: "held", bookingRole: "HOLDER" } });
    const staff = await signIn({ deviceId: "dev12", phone: STAFF }, later(1));
    expect(staff).toMatchObject({ step: "ready", session: { bookingId: "held", bookingRole: "STAFF" } });
  });
});

describe("addMember", () => {
  it("adds the other member's own allowance to the bay", async () => {
    const r = await play(ANNA, 60);
    expect(r.players!.allowedPlayers).toBe(1);
    const added = await addMember({ deviceId: "dev11", phone: BEN }, NOW);
    expect(added.added).toMatchObject({ firstName: "Ben", lastInitial: "O", includedGuests: 1 });
    // Anna + Ben + Ben's included guest.
    expect(added.players).toMatchObject({ allowedPlayers: 3, companions: [{ firstName: "Ben", lastInitial: "O", includedGuests: 1 }] });
  });

  it("lifts the limit when the added member holds the PGA membership", async () => {
    await play(ANNA, 60);
    expect((await addMember({ deviceId: "dev11", phone: PGA }, NOW)).players).toMatchObject({ allowedPlayers: null, unlimited: true });
  });

  it("refuses a stranger, an inactive member, the player themselves, and a bay with nobody signed in", async () => {
    await expect(addMember({ deviceId: "dev11", phone: BEN }, NOW)).rejects.toMatchObject({ status: 409, code: "NOT_SIGNED_IN" });
    await play(ANNA, 60);
    await expect(addMember({ deviceId: "dev11", phone: STRANGER }, NOW)).rejects.toMatchObject({ status: 404, code: "MEMBER_NOT_FOUND" });
    await expect(addMember({ deviceId: "dev11", phone: LAPSED }, NOW)).rejects.toMatchObject({ status: 403, code: "MEMBER_NOT_ACTIVE" });
    await expect(addMember({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "IS_BOOKER" });
    await expect(addMember({ deviceId: "dev11", phone: "12" }, NOW)).rejects.toMatchObject({ status: 400, code: "INVALID_PHONE" });
  });
});

describe("addGuest", () => {
  it("bills the signed-in member $25 and raises the bay's allowance by one", async () => {
    const r = await play(BEN, 60); // Ben + 1 included guest
    const g = await addGuest({ deviceId: "dev11" }, NOW);
    expect(g).toMatchObject({ feeCents: 2500, charged: true, players: { allowedPlayers: 3, paidGuests: 1 } });
    expect(billing.createInvoice).toHaveBeenCalledTimes(1);
    expect(billing.createInvoice.mock.calls[0][0]).toMatchObject({ memberId: "m-ben", locationId: "loc1", organizationId: "org1", dueDate: NOW, lines: [{ quantity: 1, unitCents: 2500 }] });
    expect(billing.chargeInvoiceWithDefaultCard).toHaveBeenCalledWith(g.invoiceId);
    expect(booking(r.booking!.id)).toMatchObject({ guestCount: 2, paidGuestCount: 1, guestFeeCents: 2500, guestInvoiceId: g.invoiceId });

    const again = await addGuest({ deviceId: "dev11" }, NOW);
    expect(again.players).toMatchObject({ allowedPlayers: 4, paidGuests: 2 });
    // The first invoice stays linked to the reservation; the second is its own invoice.
    expect(booking(r.booking!.id)).toMatchObject({ guestCount: 3, paidGuestCount: 2, guestFeeCents: 5000, guestInvoiceId: g.invoiceId });
    expect(billing.createInvoice).toHaveBeenCalledTimes(2);
  });

  it("bills $25 for each guest when several are added at once, on one invoice", async () => {
    const r = await play(ANNA, 60); // Anna alone
    const g = await addGuest({ deviceId: "dev11", count: 2 }, NOW);
    expect(g).toMatchObject({ feeCents: 5000, count: 2, charged: true, players: { allowedPlayers: 3, paidGuests: 2 } });
    expect(billing.createInvoice).toHaveBeenCalledTimes(1);
    expect(billing.createInvoice.mock.calls[0][0]).toMatchObject({ memberId: "m-anna", lines: [{ quantity: 2, unitCents: 2500 }] });
    expect(booking(r.booking!.id)).toMatchObject({ guestCount: 2, paidGuestCount: 2, guestFeeCents: 5000, guestInvoiceId: g.invoiceId });
  });

  it("charges nothing when more guests are asked for than the bay has room for", async () => {
    const r = await play(ANNA, 60);
    await expect(addGuest({ deviceId: "dev11", count: 8 }, NOW)).rejects.toMatchObject({ status: 409, code: "BAY_FULL", data: { room: 7 } });
    await expect(addGuest({ deviceId: "dev11", count: 0 }, NOW)).rejects.toMatchObject({ status: 400, code: "INVALID_COUNT" });
    expect(billing.createInvoice).not.toHaveBeenCalled();
    expect(booking(r.booking!.id)).toMatchObject({ guestCount: 0, paidGuestCount: 0, guestFeeCents: 0 });
    expect(await addGuest({ deviceId: "dev11", count: 7 }, NOW)).toMatchObject({ feeCents: 17500, players: { allowedPlayers: 8, canAddGuest: false } });
  });

  it("still adds the guest when there is no card to charge: the invoice stays on the account", async () => {
    await play(ANNA, 60);
    billing.chargeInvoiceWithDefaultCard.mockRejectedValue(new Error("No card on file"));
    expect(await addGuest({ deviceId: "dev11" }, NOW)).toMatchObject({ charged: false, players: { allowedPlayers: 2 } });
  });

  it("changes nothing when the invoice cannot be created", async () => {
    const r = await play(ANNA, 60);
    billing.createInvoice.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(addGuest({ deviceId: "dev11" }, NOW)).rejects.toMatchObject({ status: 502, code: "INVOICE_FAILED" });
    expect(booking(r.booking!.id)).toMatchObject({ guestCount: 0, paidGuestCount: 0, guestFeeCents: 0 });
  });

  it("stops at eight players on a bay (GSPro's player slots)", async () => {
    await play(ANNA, 60);
    for (let i = 0; i < 7; i++) await addGuest({ deviceId: "dev11" }, NOW);
    await expect(addGuest({ deviceId: "dev11" }, NOW)).rejects.toMatchObject({ status: 409, code: "BAY_FULL" });
    expect(billing.createInvoice).toHaveBeenCalledTimes(7);
  });

  it("is refused where no limit applies or nobody is signed in", async () => {
    await expect(addGuest({ deviceId: "dev11" }, NOW)).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });
    await play(PGA, 60);
    await expect(addGuest({ deviceId: "dev11" }, NOW)).rejects.toMatchObject({ status: 409, code: "NOT_NEEDED" });
    await signIn({ deviceId: "dev12", phone: STAFF }, NOW);
    await expect(addGuest({ deviceId: "dev12" }, NOW)).rejects.toMatchObject({ code: "NO_RESERVATION" });
    expect(billing.createInvoice).not.toHaveBeenCalled();
  });
});

describe("one kiosk at a time: everyone but staff", () => {
  it("holds a reservation holder who is not a member to it, by the phone number on the reservation", async () => {
    reservation({ id: "one", bayNumber: 11, firstName: "Chris", lastName: "Brown", phone: "(931) 555-0777", start: at(0), end: at(60) });
    reservation({ id: "two", bayNumber: 12, firstName: "Chris", lastName: "Brown", phone: "+19315550777", start: at(0), end: at(60) });
    await signIn({ deviceId: "dev11", phone: "9315550777" }, NOW);
    await expect(signIn({ deviceId: "dev12", phone: "9315550777" }, NOW)).rejects.toMatchObject({ status: 409, code: "ALREADY_SIGNED_IN", data: { bayNumber: 11 } });
    expect(booking("two").checkedInAt).toBeNull();
    await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, later(5));
    expect(await signIn({ deviceId: "dev12", phone: "9315550777" }, later(5))).toMatchObject({ step: "ready" });
  });

  it("holds the PGA membership to it as well", async () => {
    await play(PGA, 60, "dev11");
    await expect(signIn({ deviceId: "dev12", phone: PGA }, NOW)).rejects.toMatchObject({ code: "ALREADY_SIGNED_IN" });
  });

  it("undoes a sign-in when the same number got in on another kiosk in the same moment", async () => {
    // The check before the sign-in sees nobody; the other kiosk's session lands while this one is being created.
    db.baySession.create.mockImplementationOnce(async ({ data }: { data: Row }) => {
      const row = { id: `s${++seq}`, endedAt: null, endReason: null, ...data };
      tables.baySession.push(row);
      tables.baySession.push({ id: "other", endedAt: null, endReason: null, locationId: "loc1", bayNumber: 12, deviceId: "dev12", bookingId: null, bookingRole: null, memberId: "m-anna", adminId: null, kind: "MEMBER", startedAt: NOW, lastActiveAt: NOW });
      return row;
    });
    await expect(signIn({ deviceId: "dev11", phone: ANNA, minutes: 60 }, NOW)).rejects.toMatchObject({ status: 409, code: "ALREADY_SIGNED_IN", data: { bayNumber: 12 } });
    const mine = tables.baySession.find((s) => s.deviceId === "dev11")!;
    expect(mine).toMatchObject({ endedAt: NOW, endReason: "CANCELLED" });
    // The bay it reserved a moment earlier is free again.
    expect(tables.booking).toHaveLength(1);
    expect(tables.booking[0].canceledAt).toEqual(NOW);
  });
});

describe("one reservation at a time", () => {
  it("refuses Play on a free bay while their reservation is running on another bay", async () => {
    reservation({ id: "mine", bayNumber: 12, memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: "(931) 555-0101", start: at(-10), end: at(50) });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ status: 409, code: "OWN_RESERVATION", data: { bayNumber: 12, sameLocation: true } });
    await expect(signIn({ deviceId: "dev11", phone: ANNA, minutes: 60 }, NOW)).rejects.toMatchObject({ code: "OWN_RESERVATION", message: "You have Bay 12 reserved until 2:50 PM. You can only play one bay at a time." });
    expect(tables.booking).toHaveLength(1);
    expect(tables.baySession).toHaveLength(0);
  });

  it("finds that reservation by phone number when it is not linked to the member record", async () => {
    reservation({ id: "old", bayNumber: 12, firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: at(-10), end: at(50) });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ code: "OWN_RESERVATION" });
  });

  it("counts a reservation at another club, and says where", async () => {
    reservation({ id: "away", locationId: "loc2", bayNumber: 3, memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: at(-10), end: at(50) });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ code: "OWN_RESERVATION", message: "You have Bay 3 at Tee24 Clarksville reserved until 2:50 PM. You can only play one bay at a time.", data: { sameLocation: false } });
  });

  it("lets them play here only up to their next reservation on another bay", async () => {
    reservation({ id: "mine", bayNumber: 12, memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: at(75), end: at(135) });
    const plan = await signIn({ deviceId: "dev11", phone: ANNA }, NOW);
    if (plan.step !== "duration") throw new Error("expected duration");
    expect(plan.options.map((o) => o.minutes)).toEqual([30, 60, 75]);
    await expect(signIn({ deviceId: "dev11", phone: ANNA, minutes: 120 }, NOW)).rejects.toMatchObject({ code: "INVALID_DURATION" });
    const r = await play(ANNA, 75);
    expect(booking(r.booking!.id).end).toEqual(at(75));
  });

  it("sends them to their own bay when that reservation is about to start", async () => {
    reservation({ id: "mine", bayNumber: 12, memberId: "m-anna", firstName: "Anna", lastName: "Reyes", phone: `+1${ANNA}`, start: later(0.5), end: at(60) });
    await expect(signIn({ deviceId: "dev11", phone: ANNA }, NOW)).rejects.toMatchObject({ code: "OWN_RESERVATION", message: "Your reservation on Bay 12 starts at 2:00 PM. You can only play one bay at a time." });
  });

  it("leaves other people's reservations out of it", async () => {
    reservation({ id: "bens", bayNumber: 12, memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(-10), end: at(50) });
    const plan = await signIn({ deviceId: "dev11", phone: ANNA }, NOW);
    expect(plan).toMatchObject({ step: "duration" });
    if (plan.step === "duration") expect(plan.options).toHaveLength(6);
  });
});

describe("a bay sign-in is a check-in, one per calendar day", () => {
  // NOW is 2:00 PM on Dec 11 at the club (America/Chicago).
  const doorVisit = (memberId: string, enteredAt: Date, more: Row = {}) => {
    const v = { id: `door-${tables.visit.length}`, memberId, locationId: "loc1", bayId: null, bookingId: null, type: "WALK_IN", source: "KISI", enteredAt, unlockCount: 1, ...more };
    tables.visit.push(v);
    return v;
  };
  const visitsOf = (memberId: string) => tables.visit.filter((v) => v.memberId === memberId);

  it("adds the sign-in to the visit from opening the door that day", async () => {
    const door = doorVisit("m-anna", later(-5));
    const r = await play(ANNA, 60);
    expect(visitsOf("m-anna")).toHaveLength(1);
    // The door visit now shows which bay and reservation they went on to.
    expect(door).toMatchObject({ source: "KISI", bayId: "bay-row", bookingId: r.booking!.id, enteredAt: later(-5), unlockCount: 1 });
  });

  it("counts a morning door open and an afternoon sign-in as one check-in", async () => {
    doorVisit("m-anna", new Date("2026-12-11T06:30:00Z")); // 12:30 AM that day at the club
    await play(ANNA, 60);
    expect(visitsOf("m-anna")).toHaveLength(1);
  });

  it("starts a new check-in on a new calendar day", async () => {
    doorVisit("m-anna", new Date("2026-12-11T05:30:00Z")); // 11:30 PM the night before at the club
    await play(ANNA, 60);
    expect(visitsOf("m-anna")).toHaveLength(2);
    expect(visitsOf("m-anna")[1]).toMatchObject({ source: "BAY_APP", type: "WALK_IN", enteredAt: NOW });
  });

  it("is the check-in when they never opened the door, and stays one however many bays they use", async () => {
    await play(ANNA, 30, "dev11");
    await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, later(20));
    await play(ANNA, 30, "dev12", later(25));
    expect(visitsOf("m-anna")).toHaveLength(1);
    expect(visitsOf("m-anna")[0]).toMatchObject({ source: "BAY_APP", enteredAt: NOW });
    expect(tables.booking).toHaveLength(2);
  });

  it("does not count a visit to another club as this club's check-in", async () => {
    doorVisit("m-anna", later(-90), { locationId: "loc2" });
    await play(ANNA, 60);
    expect(visitsOf("m-anna")).toHaveLength(2);
  });

  it("checks in a holder who signs in after the door already marked the reservation checked in", async () => {
    reservation({ id: "cur", memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60), checkedInAt: later(-3) });
    await signIn({ deviceId: "dev11", phone: BEN }, NOW);
    expect(visitsOf("m-ben")).toHaveLength(1);
    expect(booking("cur").checkedInAt).toEqual(later(-3));
  });

  it("checks in each member on the bay: one who signs in after the holder, and one who is added", async () => {
    reservation({ id: "cur", memberId: "m-ben", firstName: "Ben", lastName: "Ortiz", phone: `+1${BEN}`, start: at(0), end: at(60) });
    await signIn({ deviceId: "dev11", phone: BEN }, NOW);
    await addMember({ deviceId: "dev11", phone: ANNA }, later(1));
    expect(visitsOf("m-anna")).toHaveLength(1);
    expect(visitsOf("m-anna")[0]).toMatchObject({ source: "BAY_APP", bookingId: "cur", enteredAt: later(1) });
    // Anna signs in on the same bay later: still her one check-in.
    await signIn({ deviceId: "dev11", phone: ANNA }, later(10));
    expect(visitsOf("m-anna")).toHaveLength(1);
    expect(visitsOf("m-ben")).toHaveLength(1);
  });

  it("keeps one visit per reservation for a holder who is not a member", async () => {
    reservation({ id: "cur", firstName: "Chris", lastName: "Brown", phone: "+19315550777", start: at(0), end: at(60) });
    await signIn({ deviceId: "dev11", phone: "9315550777" }, NOW);
    await signIn({ deviceId: "dev11", phone: "9315550777" }, later(10));
    expect(tables.visit).toHaveLength(1);
    expect(tables.visit[0]).toMatchObject({ memberId: null, bookingId: "cur", source: "BAY_APP" });
  });
});

// ---------- More time (kiosk 1.5.7+) ----------

describe("the offer of more time", () => {
  // Anna plays 60 minutes from 20:00. `at(n)` is n minutes after 20:00.
  const offerAt = async (minute: number) => sessionAndExtensionForStatus("dev11", { playing: true, now: at(minute) });

  it("is not sent until the last minutes of the reservation", async () => {
    await play(ANNA, 60);
    expect((await offerAt(30)).extension).toBeNull();
    expect((await offerAt(52)).extension).toBeNull();
    const { session: s, extension } = await offerAt(53);
    expect(s?.firstName).toBe("Anna");
    expect(extension).toMatchObject({ end: at(60).toISOString(), promptAt: at(55).toISOString(), next: null });
    expect(extension!.options[0]).toEqual({ minutes: 15, end: at(75).toISOString() });
    expect(extension!.options).toHaveLength(12);
    expect(extension!.options[11]).toEqual({ minutes: 180, end: at(240).toISOString() });
  });

  it("goes up to three hours even on a reservation that is already three hours long", async () => {
    await play(ANNA, 180);
    const { extension } = await offerAt(176);
    expect(extension!.options.map((o) => o.minutes)).toContain(180);
  });

  it("stops at the next reservation on the bay, and says whose it is without their details", async () => {
    await play(ANNA, 60);
    reservation({ id: "next", firstName: "Sam", lastName: "Kim", phone: "+19315550150", start: at(100), end: at(160) });
    const { extension } = await offerAt(56);
    expect(extension!.options.map((o) => o.minutes)).toEqual([15, 30, 40]);
    expect(extension!.next).toEqual({ id: "next", firstName: "Sam", lastInitial: "K", start: at(100).toISOString(), end: at(160).toISOString(), checkedInAt: null });
  });

  it("is not made when a reservation follows straight away", async () => {
    await play(ANNA, 60);
    reservation({ id: "next", firstName: "Sam", lastName: "Kim", phone: "+19315550150", start: at(60), end: at(120) });
    expect((await offerAt(56)).extension).toBeNull();
    reservation({ id: "soon", firstName: "Sam", lastName: "Kim", phone: "+19315550150", start: at(70), end: at(120) });
    expect((await offerAt(57)).extension).toBeNull();
  });

  it("ignores a cancelled reservation after theirs", async () => {
    await play(ANNA, 60);
    reservation({ id: "gone", firstName: "Sam", lastName: "Kim", phone: "+19315550150", start: at(60), end: at(120), canceledAt: at(10) });
    expect((await offerAt(56)).extension!.options).toHaveLength(12);
  });

  it("stops at their own next reservation on another bay", async () => {
    await play(ANNA, 60);
    reservation({ id: "own", firstName: "Anna", lastName: "Reyes", memberId: "m-anna", phone: `+1${ANNA}`, bayNumber: 12, start: at(90), end: at(150) });
    expect((await offerAt(56)).extension!.options.map((o) => o.minutes)).toEqual([15, 30]);
  });

  it("is made on a reservation booked ahead as well as one made at the kiosk", async () => {
    reservation({ id: "res", firstName: "Ben", lastName: "Ortiz", memberId: "m-ben", phone: `+1${BEN}`, start: at(0), end: at(120) });
    await signIn({ deviceId: "dev11", phone: BEN }, NOW);
    expect((await offerAt(60)).extension).toBeNull();
    expect((await offerAt(116)).extension).toMatchObject({ bookingId: "res", promptAt: at(115).toISOString() });
  });

  it("is not made with nobody signed in, or once the reservation has ended", async () => {
    expect(await extensionOfferFor(null, at(56))).toBeNull();
    await play(ANNA, 60);
    expect((await offerAt(61)).extension).toBeNull();
  });
});

describe("extendReservation", () => {
  it("moves the end of the reservation and records who did it", async () => {
    const r = await play(ANNA, 60);
    const out = await extendReservation({ deviceId: "dev11", minutes: 45 }, at(56));
    expect(out).toMatchObject({ ok: true, addedMinutes: 45, booking: { id: r.booking!.id, end: at(105).toISOString() } });
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(105).toISOString());
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "booking.extend", entityId: r.booking!.id, actorId: "m-anna", actorRole: "MEMBER" }));
    // Still signed in, and playing on the same reservation.
    expect((await getLiveSession("dev11", { now: at(100) }))?.booking?.id).toBe(r.booking!.id);
  });

  it("is not held to the three hour limit", async () => {
    const r = await play(ANNA, 180);
    await extendReservation({ deviceId: "dev11", minutes: 180 }, at(176));
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(360).toISOString());
  });

  it("asks again before the new end, and can be extended again", async () => {
    const r = await play(ANNA, 60);
    await extendReservation({ deviceId: "dev11", minutes: 15 }, at(56));
    expect((await sessionAndExtensionForStatus("dev11", { playing: true, now: at(60) })).extension).toBeNull();
    const again = (await sessionAndExtensionForStatus("dev11", { playing: true, now: at(71) })).extension;
    expect(again).toMatchObject({ bookingId: r.booking!.id, end: at(75).toISOString(), promptAt: at(70).toISOString() });
    await extendReservation({ deviceId: "dev11", minutes: 30 }, at(72));
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(105).toISOString());
  });

  it("never runs into the next reservation: only what was offered can be added", async () => {
    const r = await play(ANNA, 60);
    reservation({ id: "next", firstName: "Sam", lastName: "Kim", phone: "+19315550150", start: at(100), end: at(160) });
    await expect(extendReservation({ deviceId: "dev11", minutes: 60 }, at(56))).rejects.toMatchObject({
      status: 409,
      code: "EXTENSION_UNAVAILABLE",
      data: { options: [{ minutes: 15, end: at(75).toISOString() }, { minutes: 30, end: at(90).toISOString() }, { minutes: 40, end: at(100).toISOString() }], next: { id: "next" } },
    });
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(60).toISOString());
    // Right up to it is fine.
    await extendReservation({ deviceId: "dev11", minutes: 40 }, at(56));
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(100).toISOString());
  });

  it("refuses when a reservation was made straight after theirs since the kiosk asked", async () => {
    const r = await play(ANNA, 60);
    reservation({ id: "next", firstName: "Sam", lastName: "Kim", phone: "+19315550150", start: at(60), end: at(120) });
    await expect(extendReservation({ deviceId: "dev11", minutes: 15 }, at(57))).rejects.toMatchObject({ code: "EXTENSION_UNAVAILABLE", data: { options: [] } });
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(60).toISOString());
  });

  it("refuses odd amounts, and anything that is not a number", async () => {
    await play(ANNA, 60);
    for (const minutes of [0, -15, 7, 195, Number.NaN]) {
      await expect(extendReservation({ deviceId: "dev11", minutes }, at(56))).rejects.toMatchObject({ code: "EXTENSION_UNAVAILABLE" });
    }
  });

  it("needs someone signed in on a reservation that is still running", async () => {
    await expect(extendReservation({ deviceId: "dev11", minutes: 15 }, at(56))).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });
    await play(ANNA, 60);
    // Still playing ten minutes after the end: the reservation is over, the bay is theirs until the next one.
    await getLiveSession("dev11", { playing: true, now: at(69) });
    await expect(extendReservation({ deviceId: "dev11", minutes: 15 }, at(70))).rejects.toMatchObject({ code: "RESERVATION_ENDED" });
    await expect(extendReservation({ deviceId: "nope", minutes: 15 }, at(56))).rejects.toMatchObject({ code: "DEVICE_NOT_REGISTERED" });
  });

  it("takes an answer that arrives a moment after the end", async () => {
    const r = await play(ANNA, 60);
    // The kiosk polls every few seconds while GSPro is running.
    await getLiveSession("dev11", { playing: true, now: at(59) });
    await extendReservation({ deviceId: "dev11", minutes: 15 }, new Date(at(60).getTime() + 20_000));
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(75).toISOString());
  });

  it("gives the bay back when they sign out before the added time is up", async () => {
    const r = await play(ANNA, 60);
    await extendReservation({ deviceId: "dev11", minutes: 60 }, at(56));
    await signOut({ deviceId: "dev11", reason: "SIGN_OUT" }, at(80));
    expect((booking(r.booking!.id).end as Date).toISOString()).toBe(at(80).toISOString());
  });
});

// ---------- The questions about the bay (kiosk 1.5.7+) ----------

describe("asking about the state of the bay", () => {
  it("asks the member who reserves a free bay, and the holder of a reservation", async () => {
    expect((await play(ANNA, 60)).bayCheck).toBe(true);
    reservation({ id: "res", bayNumber: 12, firstName: "Ben", lastName: "Ortiz", memberId: "m-ben", phone: `+1${BEN}`, start: at(0), end: at(120) });
    const r = await signIn({ deviceId: "dev12", phone: BEN }, NOW);
    expect(r.step === "ready" && r.bayCheck).toBe(true);
  });

  it("asks once per reservation", async () => {
    reservation({ id: "res", firstName: "Ben", lastName: "Ortiz", memberId: "m-ben", phone: `+1${BEN}`, start: at(0), end: at(120) });
    tables.bayCheckReport.push({ id: "rep1", bookingId: "res" });
    const r = await signIn({ deviceId: "dev11", phone: BEN }, NOW);
    expect(r.step === "ready" && r.bayCheck).toBe(false);
  });

  it("does not ask staff, or a member added to someone else's bay", async () => {
    reservation({ id: "res", firstName: "Ben", lastName: "Ortiz", memberId: "m-ben", phone: `+1${BEN}`, start: at(0), end: at(120) });
    const staff = await signIn({ deviceId: "dev11", phone: STAFF }, NOW);
    expect(staff.step === "ready" && staff.bayCheck).toBe(false);
    tables.bookingCompanion.push({ id: "c1", bookingId: "res", memberId: "m-anna" });
    const added = await signIn({ deviceId: "dev11", phone: ANNA }, later(1));
    expect(added.step === "ready" && added.bayCheck).toBe(false);
  });
});
