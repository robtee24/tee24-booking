// services/member-activity.service.ts
//
// One member's activity in a single timeline, newest first:
//   • check-ins     — Visit rows (door, Tee24 app, bay kiosk, added by staff)
//   • reservations  — Booking rows: when it was booked, and when it was cancelled
//   • door          — DoorUnlock rows: every unlock, plus attempts the app refused
//
// Reservations made before members had accounts carry no member id, so they are
// matched the way the door check-in does it: by the member's email or phone.
import { getPrisma } from "@/lib/db";
import { cancellationActivity } from "@/lib/booking-cancellation";
import type { Prisma } from "@prisma/client";

export type ActivityKind = "check-in" | "reservation" | "door";
export type ActivityFilter = "all" | ActivityKind;

export type ActivityItem = {
  id: string;
  kind: ActivityKind;
  /** When it happened (ISO). */
  at: string;
  title: string;
  /** Short facts shown under the title, already formatted in the facility's time zone. */
  details: string[];
  location: string | null;
  tone: "default" | "muted" | "warn";
};

export type ActivityPage = {
  items: ActivityItem[];
  /** Pass back as `before` to load older activity; null when there is none. */
  nextBefore: string | null;
  totals: { checkIns: number; reservations: number; doorUnlocks: number };
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const VISIT_TYPE: Record<string, string> = {
  RESERVATION: "Reservation",
  WALK_IN: "Walk-in",
  DAY_PASS: "Day pass",
  CLASS: "Class",
  MANUAL: "Added by staff",
};
const VISIT_SOURCE: Record<string, string> = {
  KISI: "Door unlock",
  MOBILE_APP: "Tee24 app",
  BAY_APP: "Bay kiosk",
  MANUAL: "Added by staff",
  GYMDESK: "GymDesk",
};
const DENIED_REASON: Record<string, string> = {
  MEMBERSHIP_CANCELLED: "Membership cancelled",
  NO_MEMBERSHIP: "No active membership",
  FROZEN: "Membership frozen",
  PENDING: "Membership pending",
  ACCESS_DISABLED: "Door access is turned off",
  QUOTA_EXCEEDED: "Visit limit reached",
  OUT_OF_RANGE: "Too far from the facility",
  LOCATION_REQUIRED: "Phone location was off",
  LOCATION_INACCURATE: "Phone location wasn't accurate enough",
  GEOFENCE_UNCONFIGURED: "Facility not set up for app unlocks",
  NO_DOORS: "No door assigned to the facility",
  // Refusals reported by Kisi (its own app / reader)
  NOT_AT_READER: "Phone wasn't held to the door reader",
  NOT_PRIMARY_DEVICE: "Signed in to Kisi on a different phone",
  DOOR_UNAVAILABLE: "Door hardware was offline",
  NO_KISI_ACCESS: "No door access in Kisi",
  BLUETOOTH_OFF: "Bluetooth was off",
  LOCATION_UNKNOWN: "Phone location couldn't be determined",
  KISI_REFUSED: "Refused by Kisi",
};

/** "TOO_FAR_AWAY" → "Too far away" for codes we have no wording for. */
export function deniedReasonLabel(code: string | null | undefined): string {
  if (!code) return "Not allowed";
  return DENIED_REASON[code] ?? code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, " ");
}

/** Every way the same US number is stored: "+15025551234", "5025551234", "(502) 555-1234", "15025551234". */
export function phoneVariants(raw: string | null | undefined): string[] {
  const digits = (raw ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (ten.length !== 10) return raw?.trim() ? [raw.trim()] : [];
  const out = [`+1${ten}`, ten, `1${ten}`, `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`, `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`];
  if (raw?.trim() && !out.includes(raw.trim())) out.push(raw.trim());
  return out;
}

/** Bookings that belong to this member: linked by id, or made with their email / phone. */
export function memberBookingWhere(member: { id: string; email: string | null; phone: string | null }): Prisma.BookingWhereInput {
  const email = member.email?.trim();
  // Emails are stored lowercase on both sides; an exact match keeps the lookup on the index.
  const emails = email ? [...new Set([email, email.toLowerCase()])] : [];
  const phones = phoneVariants(member.phone);
  return {
    OR: [
      { memberId: member.id },
      // An unlinked booking counts when the contact details are this member's.
      ...(emails.length ? [{ memberId: null, email: { in: emails } }] : []),
      ...(phones.length ? [{ memberId: null, phone: { in: phones } }] : []),
    ],
  };
}

function fmtDay(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(d);
}
function fmtClock(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
}
/** "Sat, Dec 12, 2026, 3:00 – 4:00 PM" in the facility's time zone. */
export function reservationSlot(start: Date, end: Date, timeZone: string): string {
  const a = fmtClock(start, timeZone);
  const b = fmtClock(end, timeZone);
  const sameHalf = a.slice(-2) === b.slice(-2);
  return `${fmtDay(start, timeZone)}, ${sameHalf ? a.slice(0, -3) : a} – ${b}`;
}

/**
 * Newest `limit` items older than `before`, merged across the three sources.
 * Items that share the cut-off instant are all kept, so paging by time never
 * skips one.
 */
export function mergeNewestFirst(lists: ActivityItem[][], limit: number): { items: ActivityItem[]; nextBefore: string | null } {
  // Same instant: the check-in reads above the unlock that caused it.
  const rank: Record<ActivityKind, number> = { "check-in": 0, reservation: 1, door: 2 };
  const all = lists.flat().sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : rank[x.kind] - rank[y.kind] || (x.id < y.id ? -1 : 1)));
  if (all.length <= limit) return { items: all, nextBefore: null };
  let end = limit;
  while (end < all.length && all[end].at === all[limit - 1].at) end++;
  const items = all.slice(0, end);
  return { items, nextBefore: end < all.length ? items[items.length - 1].at : null };
}

export async function listMemberActivity(
  memberId: string,
  opts: { filter?: ActivityFilter; before?: Date | null; limit?: number } = {},
): Promise<ActivityPage | null> {
  const prisma = getPrisma();
  const filter = opts.filter ?? "all";
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(opts.limit ?? DEFAULT_LIMIT)));
  const before = opts.before ?? null;
  const take = limit + 1;

  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, email: true, phone: true } });
  if (!member) return null;

  const bookingWhere = memberBookingWhere(member);
  const want = (k: ActivityKind) => filter === "all" || filter === k;
  const older = before ? { lt: before } : undefined;
  const bookingSelect = { id: true, start: true, end: true, bayNumber: true, guestCount: true, createdAt: true, canceledAt: true, Location: { select: { name: true, timezone: true } } } as const;

  const [visits, booked, cancelled, joined, unlocks, checkIns, reservations, doorUnlocks] = await Promise.all([
    want("check-in")
      ? prisma.visit.findMany({
          where: { memberId, ...(older ? { enteredAt: older } : {}) },
          orderBy: { enteredAt: "desc" },
          take,
          select: {
            id: true, type: true, source: true, enteredAt: true, notes: true, bookingId: true,
            bay: { select: { number: true } },
            door: { select: { name: true } },
            location: { select: { name: true } },
          },
        })
      : [],
    want("reservation")
      ? prisma.booking.findMany({ where: { AND: [bookingWhere, older ? { createdAt: older } : {}] }, orderBy: { createdAt: "desc" }, take, select: bookingSelect })
      : [],
    want("reservation")
      ? prisma.booking.findMany({
          where: { AND: [bookingWhere, { canceledAt: older ? older : { not: null } }] },
          orderBy: { canceledAt: "desc" },
          take,
          select: { ...bookingSelect, canceledVia: true, canceledByAdmin: { select: { name: true } } },
        })
      : [],
    want("reservation")
      ? prisma.bookingCompanion.findMany({
          where: { memberId, ...(older ? { createdAt: older } : {}) },
          orderBy: { createdAt: "desc" },
          take,
          select: { id: true, createdAt: true, booking: { select: { ...bookingSelect, firstName: true, lastName: true } } },
        })
      : [],
    want("door")
      ? prisma.doorUnlock.findMany({
          where: { memberId, ...(older ? { occurredAt: older } : {}) },
          orderBy: { occurredAt: "desc" },
          take,
          select: { id: true, source: true, result: true, reason: true, occurredAt: true, locationId: true, door: { select: { name: true } } },
        })
      : [],
    prisma.visit.count({ where: { memberId } }),
    prisma.booking.count({ where: bookingWhere }),
    prisma.doorUnlock.count({ where: { memberId, result: "UNLOCKED" } }),
  ]);

  // Door rows only carry a location id; look the names up once.
  const locIds = [...new Set(unlocks.map((u) => u.locationId).filter((x): x is string => !!x))];
  const locNames = new Map((locIds.length ? await prisma.location.findMany({ where: { id: { in: locIds } }, select: { id: true, name: true } }) : []).map((l) => [l.id, l.name]));

  const slotDetails = (b: { start: Date; end: Date; bayNumber: number; guestCount: number; Location: { timezone: string } }) => [
    `Bay ${b.bayNumber}`,
    reservationSlot(b.start, b.end, b.Location.timezone),
    ...(b.guestCount > 0 ? [`${b.guestCount} guest${b.guestCount === 1 ? "" : "s"}`] : []),
  ];

  const lists: ActivityItem[][] = [
    visits.map((v) => ({
      id: `visit:${v.id}`,
      kind: "check-in" as const,
      at: v.enteredAt.toISOString(),
      title: "Checked in",
      details: [
        VISIT_SOURCE[v.source] ?? v.source,
        ...(v.type !== "MANUAL" || v.source !== "MANUAL" ? [VISIT_TYPE[v.type] ?? v.type] : []),
        ...(v.bay ? [`Bay ${v.bay.number}`] : []),
        ...(v.door ? [v.door.name] : []),
        ...(v.notes ? [v.notes] : []),
      ],
      location: v.location.name,
      tone: "default" as const,
    })),
    booked.map((b) => ({
      id: `booked:${b.id}`,
      kind: "reservation" as const,
      at: b.createdAt.toISOString(),
      title: "Booked a reservation",
      details: [...slotDetails(b), ...(b.canceledAt ? ["Later cancelled"] : [])],
      location: b.Location.name,
      tone: "default" as const,
    })),
    cancelled.map((b) => {
      // Who cancelled it: the member, staff, or the kiosk.
      const by = cancellationActivity(b.canceledVia, b.canceledByAdmin?.name);
      return {
        id: `cancelled:${b.id}`,
        kind: "reservation" as const,
        at: b.canceledAt!.toISOString(),
        title: by.title,
        details: [...slotDetails(b), ...(by.detail ? [by.detail] : [])],
        location: b.Location.name,
        tone: "muted" as const,
      };
    }),
    joined.map((c) => ({
      id: `joined:${c.id}`,
      kind: "reservation" as const,
      at: c.createdAt.toISOString(),
      title: `Joined ${[c.booking.firstName, c.booking.lastName].filter(Boolean).join(" ") || "another member"}'s reservation`,
      details: slotDetails(c.booking),
      location: c.booking.Location.name,
      tone: "default" as const,
    })),
    unlocks.map((u) => {
      const denied = u.result === "DENIED";
      return {
        id: `door:${u.id}`,
        kind: "door" as const,
        at: u.occurredAt.toISOString(),
        title: denied ? "Door unlock refused" : "Unlocked the door",
        details: [
          ...(denied ? [deniedReasonLabel(u.reason)] : []),
          ...(u.door ? [u.door.name] : []),
          u.source === "MOBILE_APP" ? "Tee24 app" : "Kisi",
        ],
        location: u.locationId ? locNames.get(u.locationId) ?? null : null,
        tone: denied ? ("warn" as const) : ("default" as const),
      };
    }),
  ];

  // A source that returned its full page may have more rows older than its last
  // one; nothing older than that point can be shown yet without leaving a gap.
  const floors = lists.filter((l) => l.length === take).map((l) => l[l.length - 1].at);
  const floor = floors.length ? floors.sort().reverse()[0] : null;
  const safe = floor ? lists.map((l) => l.filter((i) => i.at >= floor)) : lists;
  const merged = mergeNewestFirst(safe, limit);
  const last = merged.items[merged.items.length - 1];
  const nextBefore = merged.nextBefore ?? (floor && last ? last.at : null);

  return { items: merged.items, nextBefore, totals: { checkIns, reservations, doorUnlocks } };
}
