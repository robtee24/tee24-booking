/**
 * Member-app bay reservations — thin wrapper over the public booking flow that
 * fills the guest fields from the member record and links `memberId`.
 */
import { getPrisma } from "@/lib/db";
import { getAvailability } from "@/services/availability.service";
import { cancelBooking, createBooking } from "@/services/booking.service";
import { createInvoice, writeOffInvoice } from "@/services/billing.service";
import { getBookingAccess, GUEST_PLAY_FEE_CENTS, MAX_EXTRA_GUESTS } from "@/services/mobile-booking-access.service";
import { MobileError } from "@/services/mobile-auth.service";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

export type MobileBookingView = {
  id: string;
  start: string;
  end: string;
  bayNumber: number;
  status: "UPCOMING" | "IN_PROGRESS" | "PAST" | "CANCELLED";
  checkedInAt: string | null;
  guestCount: number;
  paidGuestCount: number;
  guestFeeCents: number;
  location: { id: string; slug: string; name: string; timezone: string };
};

type BookingRow = { id: string; start: Date; end: Date; bayNumber: number; canceledAt: Date | null; checkedInAt: Date | null; guestCount: number; paidGuestCount: number; guestFeeCents: number; Location: { id: string; slug: string; name: string; timezone: string } };
const BOOKING_SELECT = { id: true, start: true, end: true, bayNumber: true, canceledAt: true, checkedInAt: true, guestCount: true, paidGuestCount: true, guestFeeCents: true, Location: { select: { id: true, slug: true, name: true, timezone: true } } } as const;

function viewOf(b: BookingRow, now = new Date()): MobileBookingView {
  const status = b.canceledAt ? "CANCELLED" : b.end < now ? "PAST" : b.start <= now ? "IN_PROGRESS" : "UPCOMING";
  return {
    id: b.id,
    start: b.start.toISOString(),
    end: b.end.toISOString(),
    bayNumber: b.bayNumber,
    status,
    checkedInAt: b.checkedInAt?.toISOString() ?? null,
    guestCount: b.guestCount,
    paidGuestCount: b.paidGuestCount,
    guestFeeCents: b.guestFeeCents,
    location: b.Location,
  };
}

export async function listMemberBookings(memberId: string) {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { email: true, phone: true } });
  const digits = (member?.phone ?? "").replace(/\D/g, "").slice(-10);
  const since = new Date(Date.now() - 90 * 86_400_000);
  const rows = await prisma.booking.findMany({
    where: {
      OR: [
        { memberId },
        ...(member?.email ? [{ email: { equals: member.email, mode: "insensitive" as const } }] : []),
        ...(digits.length === 10 ? [{ phone: { contains: digits } }] : []),
      ],
      end: { gte: since },
    },
    orderBy: { start: "asc" },
    select: BOOKING_SELECT,
  });
  const now = new Date();
  const views = rows.map((r) => viewOf(r, now));
  return {
    upcoming: views.filter((v) => v.status === "UPCOMING" || v.status === "IN_PROGRESS"),
    past: views.filter((v) => v.status === "PAST" || v.status === "CANCELLED").reverse().slice(0, 30),
  };
}

/** Member app session lengths: six tiles from 30 minutes through 3 hours. */
export const MEMBER_DURATIONS = [30, 60, 90, 120, 150, 180] as const;

export async function getMobileAvailability(input: { locationSlug: string; date: string; kind: "SINGLE" | "GROUP"; hand?: "RH" | "LH" }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new MobileError("Invalid date", 400, "BAD_REQUEST");
  // Free bays come back in assignment order so the app can show "Bay 4" and offer a different one.
  const result = await getAvailability({ ...input, includeSlots: true, includeFreeBays: true, durations: [...MEMBER_DURATIONS] });
  const location = await getPrisma().location.findUnique({ where: { slug: input.locationSlug }, select: { timezone: true } });
  const timezone = location?.timezone ?? "America/New_York";
  return { ...result, freeBaysByTime: freeBaysByTime(result.freeBaysBySlot ?? {}, timezone), timezone, minBookingMinutes: MEMBER_DURATIONS[0], maxBookingMinutes: MEMBER_DURATIONS[MEMBER_DURATIONS.length - 1] };
}

/**
 * Free bays by session length and club start time ("60" → "18:00" → [4, 5, 6]),
 * so a client can look up a time it shows without converting time zones.
 */
export function freeBaysByTime(bySlot: Record<string, number[]>, timezone: string): Record<string, Record<string, number[]>> {
  const out: Record<string, Record<string, number[]>> = {};
  for (const [key, bays] of Object.entries(bySlot)) {
    const [iso, minutes] = key.split("|");
    const at = new Date(iso);
    if (!minutes || Number.isNaN(at.getTime())) continue;
    (out[minutes] ??= {})[formatInTimeZone(at, timezone, "HH:mm")] = bays;
  }
  return out;
}

/** Booker plus additional members plus non-member guests. */
export const BAY_PARTY_LIMIT = 5;

export type CreateMemberBookingInput = {
  locationSlug: string;
  startLocal: string;
  endLocal: string;
  partyKind: "SINGLE" | "GROUP";
  /** Which way the bay should be set up (the party's hand when a group takes a single bay). */
  handedness?: "RH" | "LH";
  /** The member's own hand. Saved to their profile the first time they book. */
  memberHandedness?: "RH" | "LH" | null;
  /** A bay the member picked instead of the one assigned. Must be free and one their party may use. */
  bayNumber?: number | null;
  guests?: number;
  additionalMembers?: number;
};

/** The hand saved on the member's profile, if they've told us. */
export async function getMemberHandedness(memberId: string): Promise<"RH" | "LH" | null> {
  const profile = await getPrisma().practiceProfile.findUnique({ where: { memberId }, select: { handedness: true } });
  return profile?.handedness === "LH" ? "LH" : profile?.handedness === "RH" ? "RH" : null;
}

/** First booking: remember which way the member plays so later bookings default to it. Never overwrites. */
export async function rememberHandednessOnce(memberId: string, hand: "RH" | "LH" | null | undefined): Promise<void> {
  if (hand !== "RH" && hand !== "LH") return;
  const prisma = getPrisma();
  const existing = await prisma.practiceProfile.findUnique({ where: { memberId }, select: { handedness: true } });
  if (existing?.handedness) return;
  if (existing) await prisma.practiceProfile.update({ where: { memberId }, data: { handedness: hand } });
  else await prisma.practiceProfile.create({ data: { memberId, handedness: hand, goals: [], issues: [], weakClubs: [], misses: [] } });
}

export async function createMemberBooking(memberId: string, input: CreateMemberBookingInput) {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { firstName: true, lastName: true, email: true, phone: true, organizationId: true } });
  if (!member) throw new MobileError("Member not found", 404, "MEMBER_NOT_FOUND");

  // Only active members / pass holders may reserve. The start is a wall-clock time at the club.
  const where = await prisma.location.findUnique({ where: { slug: input.locationSlug }, select: { timezone: true } });
  const startAt = fromZonedTime(input.startLocal.replace(/Z$/i, "").replace(/\.\d+$/, ""), where?.timezone || "America/New_York");
  const access = await getBookingAccess(memberId, Number.isNaN(startAt.getTime()) ? new Date() : startAt);
  if (!access.eligible) throw new MobileError(access.message, 402, "MEMBERSHIP_INACTIVE", { access });

  const kind = input.partyKind === "GROUP" ? "GROUP" : "SINGLE";
  const guests = Math.max(0, Math.min(20, Math.round(Number(input.guests ?? 0)) || 0));
  const additionalMembers = Math.max(0, Math.round(Number(input.additionalMembers ?? 0)) || 0);
  const included = access.guests.included;
  const maxTotal = Math.min(included + MAX_EXTRA_GUESTS[kind], BAY_PARTY_LIMIT - 1);
  if (1 + additionalMembers + guests > BAY_PARTY_LIMIT) {
    throw new MobileError(`A bay holds ${BAY_PARTY_LIMIT} people, including you.`, 400, "PARTY_TOO_LARGE", { capacity: BAY_PARTY_LIMIT });
  }
  if (guests > maxTotal) throw new MobileError(`That's more playing guests than one ${kind === "GROUP" ? "group" : "single"} bay allows (${maxTotal}).`, 400, "TOO_MANY_GUESTS", { maxGuests: maxTotal });
  const paidGuests = Math.max(0, guests - included);
  const guestFeeCents = paidGuests * GUEST_PLAY_FEE_CENTS;

  let booking: Awaited<ReturnType<typeof createBooking>>;
  try {
    booking = await createBooking({
      startLocal: input.startLocal,
      endLocal: input.endLocal,
      locationSlug: input.locationSlug,
      firstName: member.firstName,
      lastName: member.lastName,
      email: member.email,
      phone: member.phone,
      partyKind: kind,
      handedness: input.handedness ?? "RH",
      bayNumber: input.bayNumber ?? null,
      source: "PUBLIC",
      memberId,
      durationBounds: { min: MEMBER_DURATIONS[0], max: MEMBER_DURATIONS[MEMBER_DURATIONS.length - 1] },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Couldn't create the reservation";
    const code = /Pick another bay/i.test(msg) ? "BAY_TAKEN" : /No bay available|not available/i.test(msg) ? "NO_BAY_AVAILABLE" : /already have|in a row|back-to-back|at a time/i.test(msg) ? "BOOKING_LIMIT" : "BOOKING_FAILED";
    throw new MobileError(msg, 400, code);
  }

  let guestInvoiceId: string | null = null;
  if (guestFeeCents > 0) {
    const loc = await prisma.location.findUnique({ where: { slug: input.locationSlug }, select: { id: true, timezone: true } });
    if (loc) {
      const when = booking.start.toLocaleString("en-US", { timeZone: loc.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      try {
        const inv = await createInvoice({
          organizationId: member.organizationId,
          locationId: loc.id,
          memberId,
          description: `Playing guest fee — Bay ${booking.bayNumber}, ${when}`,
          dueDate: booking.start,
          lines: [{ description: `Playing guest (${when})`, quantity: paidGuests, unitCents: GUEST_PLAY_FEE_CENTS }],
          adminNotes: `Member app reservation ${booking.id}: ${guests} playing guest(s), ${included} included by plan.`,
        });
        guestInvoiceId = inv.id;
      } catch (err) {
        console.error("[mobile/bookings] guest invoice failed", err);
      }
    }
  }
  await prisma.booking.update({ where: { id: booking.id }, data: { guestCount: guests, paidGuestCount: paidGuests, guestFeeCents, guestInvoiceId } });

  // First booking: keep the member's hand on their profile so the next one defaults to it.
  const ownHand = input.memberHandedness ?? (kind === "SINGLE" && additionalMembers + guests === 0 ? input.handedness : null);
  await rememberHandednessOnce(memberId, ownHand).catch((err) => console.error("[bookings] saving handedness failed", err));

  return { ...booking, guestCount: guests, paidGuestCount: paidGuests, guestFeeCents, guestInvoiceId };
}

export async function cancelMemberBooking(memberId: string, bookingId: string) {
  const prisma = getPrisma();
  const [booking, member] = await Promise.all([
    prisma.booking.findUnique({ where: { id: bookingId }, select: { id: true, memberId: true, email: true, phone: true, canceledAt: true, start: true, guestInvoiceId: true } }),
    prisma.member.findUnique({ where: { id: memberId }, select: { email: true, phone: true } }),
  ]);
  if (!booking) throw new MobileError("Reservation not found", 404, "NOT_FOUND");
  const digits = (member?.phone ?? "").replace(/\D/g, "").slice(-10);
  const owns = booking.memberId === memberId || (member?.email && booking.email.toLowerCase() === member.email.toLowerCase()) || (digits && booking.phone.replace(/\D/g, "").endsWith(digits));
  if (!owns) throw new MobileError("That reservation isn't yours", 403, "FORBIDDEN");
  if (booking.canceledAt) throw new MobileError("Already cancelled", 410, "ALREADY_CANCELLED");
  if (booking.start < new Date()) throw new MobileError("This reservation has already started", 400, "ALREADY_STARTED");
  await cancelBooking(bookingId, { via: "MEMBER_APP", memberId });
  if (booking.guestInvoiceId) {
    const inv = await prisma.invoice.findUnique({ where: { id: booking.guestInvoiceId }, select: { status: true } });
    if (inv && ["SCHEDULED", "PAST_DUE", "FAILED"].includes(inv.status)) await writeOffInvoice(booking.guestInvoiceId, { reason: "Reservation cancelled by member" }).catch(() => null);
  }
  return { id: bookingId };
}
