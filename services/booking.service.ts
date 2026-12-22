// services/booking.service.ts
import { getPrisma } from "@/lib/db";
import crypto from "crypto";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { sendEmail } from "@/lib/sendEmail";
import { deliverMemberMessage } from "@/lib/notify";
import { renderTemplate, formatDate, formatTime } from "@/lib/template";
import { getAvailableBaysAtExactWindow, isSpecificBayAvailableAtExactWindow } from "./availability.service";
import {
  activeBookingLimitMessage,
  consecutiveBookingMessage,
  durationOutOfRangeMessage,
  simultaneousBookingMessage,
} from "@/lib/booking-rules";
import { checkBookingLimits, identifyByFrom, personConditions } from "@/lib/booking-person";
import { audit } from "@/lib/audit";
import { buildTemplateVars } from "@/lib/template-vars";
import { cancellationTextSetting, NO_SHOW_CANCELLATION_TEXT, shouldSendCancellationText, type CancelVia, type CreatedVia } from "@/lib/booking-cancellation";

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC + ADMIN: CREATE BOOKING (unified + now supports admin bay selection)
// ─────────────────────────────────────────────────────────────────────────────
export type CreateBookingInput = {
  startLocal: string; // e.g. "2025-12-10T14:30:00"
  endLocal: string; // e.g. "2025-12-10T15:30:00"
  locationId?: string;
  locationSlug?: string;
  bayId?: string | null;
  bayNumber?: number | null;
  firstName: string;
  lastName?: string;
  email?: string | null;
  phone?: string | null;
  partyKind?: "SINGLE" | "GROUP";
  handedness?: "RH" | "LH";
  source: "PUBLIC" | "ADMIN";
  /** Member who made the booking (member app / portal). */
  memberId?: string | null;
  /** Member app offers 30 minutes through 3 hours even when a club's admin step is coarser. */
  durationBounds?: { min: number; max: number };
};

/**
 * Everything that decides whether a booking can be made, without making it:
 * the time window, the bay (auto-assigned or chosen), and the per-guest limits.
 * Throws the same member-facing errors createBooking does.
 */
async function resolveBooking(input: CreateBookingInput) {
  const {
    startLocal,
    endLocal,
    locationId: locationIdInput,
    locationSlug,
    bayId,
    bayNumber: bayNumberInput,
    email,
    phone,
    partyKind = "GROUP",
    handedness,
    source,
    durationBounds,
  } = input;

  // 1. Parse local times
  const cleanStart = startLocal.replace(/Z$/i, "").replace(/\.\d+$/, "");
  const cleanEnd = endLocal.replace(/Z$/i, "").replace(/\.\d+$/, "");
  const localStart = new Date(cleanStart);
  const localEnd = new Date(cleanEnd);
  if (isNaN(localStart.getTime()) || isNaN(localEnd.getTime()))
    throw new Error("Invalid date format");
  if (localEnd <= localStart) throw new Error("End must be after start");

  // 2. Resolve location + timezone
  let locationId = locationIdInput;
  if (!locationId && locationSlug) {
    const loc = await getPrisma().location.findUnique({
      where: { slug: locationSlug },
      select: { id: true },
    });
    if (!loc) throw new Error("Location not found");
    locationId = loc.id;
  }
  if (!locationId) throw new Error("Location required");

  const location = await getPrisma().location.findUnique({
    where: { id: locationId },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      minBookingMinutes: true,
      maxBookingMinutes: true,
      maxActiveBookingsPerGuest: true,
      maxSimultaneousBookings: true,
      activeBookingIdentifyBy: true,
      maxConsecutiveBookingsPerGuest: true,
      notifications: {
        where: { kind: "CONFIRMATION", channel: { in: ["EMAIL", "TEXT"] }, enabled: true },
        select: { channel: true, template: true },
      },
    },
  });
  if (!location?.timezone) throw new Error("Location has no timezone");

  const startUTC = fromZonedTime(localStart, location.timezone);
  const endUTC = fromZonedTime(localEnd, location.timezone);
  const durationMin = Math.round((endUTC.getTime() - startUTC.getTime()) / 60_000);
  const minMin = durationBounds?.min ?? location.minBookingMinutes ?? 60;
  const maxMin = durationBounds?.max ?? location.maxBookingMinutes ?? 180;
  if (source !== "ADMIN" && (durationMin < minMin || durationMin > maxMin)) {
    throw new Error(durationOutOfRangeMessage(minMin, maxMin));
  }

  // 3. Resolve bay — now supports admin picking specific bay
  let finalBayNumber: number;

  if (bayId) {
    const bay = await getPrisma().bay.findUnique({
      where: { id: bayId },
      select: { number: true, locationId: true },
    });
    if (!bay || bay.locationId !== locationId) throw new Error("Invalid bay");
    finalBayNumber = bay.number!;
  } 
  else if (bayNumberInput != null && source === "PUBLIC") {
    // A guest or member picked a different bay: it has to be one their party may
    // use (see lib/bay-rules) and still be free for the whole window.
    if (!location.slug) throw new Error("locationSlug required for public bookings");
    const avail = await getAvailableBaysAtExactWindow({
      locationSlug: location.slug,
      startUTC,
      endUTC,
      kind: partyKind,
      hand: handedness,
    });
    if (avail.availableCount === 0) throw new Error("No bay available at this time");
    if (!avail.freeBayNumbers.includes(Number(bayNumberInput))) {
      throw new Error(`Bay ${bayNumberInput} is not available at this time. Pick another bay.`);
    }
    finalBayNumber = Number(bayNumberInput);
  }
  else if (bayNumberInput != null) {
    // Admin (or internal) specifying exact bay number
    const bay = await getPrisma().bay.findUnique({
      where: { locationId_number: { locationId, number: bayNumberInput } },
    });
    if (!bay) throw new Error(`Bay ${bayNumberInput} not found`);
    finalBayNumber = bay.number!;
  } 
  else if (source === "PUBLIC") {
    // Public: auto-assign first available
    if (!location.slug) throw new Error("locationSlug required for public bookings");
    const avail = await getAvailableBaysAtExactWindow({
      locationSlug: location.slug,
      startUTC,
      endUTC,
      kind: partyKind,
      hand: handedness,
    });
    if (avail.availableCount === 0) {
      throw new Error("No bay available at this time");
    }
    finalBayNumber = avail.freeBayNumbers[0];
  } 
  else if (source === "ADMIN") {
    // Admin must specify bayNumber or bayId
    throw new Error("Admin booking requires bayNumber or bayId");
  }
  else {
    throw new Error("Invalid source");
  }

  // 4. For ADMIN: if they specified a bay, verify it's actually free and eligible
  if (source === "ADMIN" && bayNumberInput != null) {
    const isFree = await isSpecificBayAvailableAtExactWindow({
      locationId,
      bayNumber: finalBayNumber,
      startUTC,
      endUTC,
    });

    if (!isFree) {
      throw new Error(`Bay ${finalBayNumber} is not available at this time`);
    }
  }

  // 5. Final defense-in-depth conflict check (works for both public + admin)
  const conflict = await getPrisma().booking.findFirst({
    where: {
      locationId,
      bayNumber: finalBayNumber,
      canceledAt: null,
      start: { lt: endUTC }, 
      end: { gt: startUTC },
    },
    select: { firstName: true, lastName: true, start: true, end: true },
  });

  if (conflict) {
    const name = `${conflict.firstName} ${conflict.lastName}`.trim() || "Someone";
    throw new Error(`Bay ${finalBayNumber} is already booked by ${name}`);
  }

  // 6. Guest / member limits (staff bookings skip these)
  await enforceGuestLimits({
    location,
    memberId: input.memberId ?? null,
    guestEmail: email?.toLowerCase().trim() ?? null,
    guestPhone: phone?.trim() ?? null,
    startUTC,
    endUTC,
    isAdmin: source === "ADMIN",
  });

  return { location, locationId, startUTC, endUTC, finalBayNumber };
}

/** Would this booking go through right now? Resolves to the bay it would get. Creates nothing. */
export async function previewBooking(input: CreateBookingInput): Promise<{ bayNumber: number; start: Date; end: Date }> {
  const r = await resolveBooking(input);
  return { bayNumber: r.finalBayNumber, start: r.startUTC, end: r.endUTC };
}

export async function createBooking(input: CreateBookingInput) {
  const { firstName, lastName, email, phone, memberId } = input;
  const { location, locationId, startUTC, endUTC, finalBayNumber } = await resolveBooking(input);

  // 7. Create booking
  const token = crypto.randomBytes(16).toString("hex");
  const booking = await getPrisma().booking.create({
    data: {
      locationId,
      bayNumber: finalBayNumber,
      start: startUTC,
      end: endUTC,
      firstName,
      lastName: lastName ?? "",
      email: email?.toLowerCase().trim() ?? "",
      phone: phone?.trim() ?? "",
      managementToken: token,
      memberId: memberId ?? null,
      // Staff-made reservations are marked so the bay kiosk never cancels them for no check-in.
      createdVia: input.source === "ADMIN" ? ("ADMIN" satisfies CreatedVia) : null,
    },
    select: {
      id: true,
      bayNumber: true,
      start: true,
      end: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      managementToken: true,
    },
  });

  // 8. Send confirmations
  await sendConfirmations({
    booking,
    locationName: location.name ?? "",
    notifications: location.notifications,
  });

  const manageUrl = `${
    process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000"
  }/manage/${booking.id}?token=${token}`;

  return {
    id: booking.id,
    locationName: location.name ?? "",
    bayNumber: booking.bayNumber,
    start: booking.start,
    end: booking.end,
    firstName: booking.firstName,
    lastName: booking.lastName,
    email: booking.email,
    phone: booking.phone,
    manageUrl,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN-SAFE UPDATE (uses same availability logic)
// ─────────────────────────────────────────────────────────────────────────────
export type AdminUpdateBookingInput = {
  bookingId: string;
  startLocal?: string;
  endLocal?: string;
  bayId?: string;
  firstName?: string;
  lastName?: string;
  email?: string | null;
  phone?: string | null;
};

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN-SAFE UPDATE (uses same availability logic)
// ─────────────────────────────────────────────────────────────────────────────
export async function adminUpdateBooking(input: AdminUpdateBookingInput) {
  const { bookingId, startLocal, endLocal, bayId, firstName, lastName, email, phone } = input;
  const booking = await getPrisma().booking.findUnique({
    where: { id: bookingId },
    include: {
      Location: {
        select: {
          id: true, slug: true, timezone: true, name: true,
          notifications: {
            where: { kind: "CHANGE", enabled: true },
            select: { channel: true, template: true },
          },
        },
      },
    },
  });
  if (!booking) throw new Error("Booking not found");
  if (booking.canceledAt) throw new Error("Cannot update canceled booking");
  const location = booking.Location;
  const timezone = location.timezone;
  let startUTC = booking.start;
  let endUTC = booking.end;
  let finalBayNumber = booking.bayNumber;
  if (startLocal && endLocal) {
    const localStart = new Date(startLocal.replace(/Z$$ /i, "").replace(/\.\d+ $$/, ""));
    const localEnd = new Date(endLocal.replace(/Z$$ /i, "").replace(/\.\d+ $$/, ""));
    if (isNaN(localStart.getTime()) || isNaN(localEnd.getTime()))
      throw new Error("Invalid date format");
    if (localEnd <= localStart) throw new Error("End must be after start");
    startUTC = fromZonedTime(localStart, timezone);
    endUTC = fromZonedTime(localEnd, timezone);
  }
  if (bayId) {
    const bay = await getPrisma().bay.findUnique({
      where: { id: bayId },
      select: { number: true, locationId: true },
    });
    if (!bay || bay.locationId !== location.id) throw new Error("Invalid bay");
    finalBayNumber = bay.number!;
  }
  // Use direct bay availability check when time or bay changed
  if (startUTC !== booking.start || endUTC !== booking.end || finalBayNumber !== booking.bayNumber) {
    const isFree = await isSpecificBayAvailableAtExactWindow({
      locationId: location.id,
      bayNumber: finalBayNumber,
      startUTC,
      endUTC,
      ignoreBookingId: bookingId,
    });

    if (!isFree) {
      throw new Error("Bay not available at this time");
    }
  }
  // Final overlap check (excluding self)
  const conflict = await getPrisma().booking.findFirst({
    where: {
      locationId: location.id,
      bayNumber: finalBayNumber,
      canceledAt: null,
      id: { not: bookingId },
      AND: [{ start: { lt: endUTC } }, { end: { gt: startUTC } }],
    },
  });
  if (conflict) {
    throw new Error("Updated time overlaps with existing booking");
  }
  const updated = await getPrisma().booking.update({
    where: { id: bookingId },
    data: {
      ...(startUTC !== booking.start && { start: startUTC }),
      ...(endUTC !== booking.end && { end: endUTC }),
      ...(finalBayNumber !== booking.bayNumber && { bayNumber: finalBayNumber }),
      ...(firstName !== undefined && { firstName }),
      ...(lastName !== undefined && { lastName: lastName ?? "" }),
      ...(email !== undefined && { email: email?.toLowerCase().trim() ?? "" }),
      ...(phone !== undefined && { phone: phone?.trim() ?? "" }),
    },
  });

  // Send change notification for future bookings only
  const isFutureBooking = updated.end > new Date();
  if (isFutureBooking && location.notifications.length > 0) {
    await sendChangeNotifications({
      booking: updated,
      locationName: location.name ?? "",
      notifications: location.notifications,
    });
  }

  return updated;
}

// ─────────────────────────────────────────────────────────────────────────────
// CANCEL & ADMIN DAY VIEW
// ─────────────────────────────────────────────────────────────────────────────
/** Who is cancelling: how, and the staff member or member doing it when one is signed in. */
export type CancelBookingBy = { via: Exclude<CancelVia, "KIOSK_TIMEOUT" | "KIOSK_SIGN_IN">; adminId?: string | null; memberId?: string | null };

/**
 * Cancel a reservation. Records who did it (on the booking and in the audit
 * log) and texts the person who held it that it is cancelled.
 */
export async function cancelBooking(bookingId: string, by: CancelBookingBy) {
  const prisma = getPrisma();
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true, locationId: true, bayNumber: true, start: true, end: true, firstName: true, lastName: true,
      email: true, phone: true, managementToken: true, memberId: true, canceledAt: true,
      Location: {
        select: {
          name: true, slug: true, organizationId: true,
          notifications: { where: { kind: "CANCELLATION", channel: "TEXT" }, select: { enabled: true, template: true }, take: 1 },
        },
      },
    },
  });
  if (!booking) throw new Error("Booking not found");
  if (booking.canceledAt) throw new Error("Booking already canceled");

  const now = new Date();
  const adminId = by.via === "ADMIN" ? by.adminId ?? null : null;
  // Only the request that actually cancels it records and texts: a double tap does both once.
  const { count } = await prisma.booking.updateMany({
    where: { id: bookingId, canceledAt: null },
    data: { canceledAt: now, canceledVia: by.via, canceledByAdminId: adminId },
  });
  if (count === 0) throw new Error("Booking already canceled");

  const { Location: location, ...row } = booking;
  const memberId = by.memberId ?? (by.via === "MEMBER_APP" ? booking.memberId : null);
  void audit({
    organizationId: location.organizationId,
    actorId: adminId ?? memberId,
    actorRole: by.via === "ADMIN" ? "ADMIN" : by.via === "MEMBER_APP" ? "MEMBER" : "GUEST",
    action: "booking.cancel",
    entityType: "Booking",
    entityId: booking.id,
    metadata: {
      via: by.via,
      locationId: booking.locationId,
      bayNumber: booking.bayNumber,
      start: booking.start.toISOString(),
      end: booking.end.toISOString(),
      name: `${booking.firstName} ${booking.lastName}`.trim(),
      bookingMemberId: booking.memberId,
    },
  });

  const text = cancellationTextSetting(location.notifications[0]);
  if (text.enabled && shouldSendCancellationText({ via: by.via, end: booking.end, now })) {
    await sendCancellationText({ booking: row, locationName: location.name ?? "", locationSlug: location.slug, template: text.template });
  }

  return { ...row, canceledAt: now, canceledVia: by.via, canceledByAdminId: adminId };
}

/** "Your reservation has been cancelled for …" to the phone on the booking. Never throws: the cancellation stands either way. */
async function sendCancellationText({
  booking,
  locationName,
  locationSlug,
  template,
}: {
  booking: { id: string; locationId: string; bayNumber: number; start: Date; end: Date; firstName: string; lastName: string; email: string; phone: string; managementToken: string; memberId: string | null };
  locationName: string;
  locationSlug: string;
  template: string;
}) {
  try {
    const phones = booking.phone
      .split(",")
      .map((s) => normalizePhone(s.trim()))
      .filter((p): p is string => !!p);
    if (phones.length === 0) return;

    const vars = buildTemplateVars({
      bookingId: booking.id,
      managementToken: booking.managementToken,
      startISO: booking.start.toISOString(),
      endISO: booking.end.toISOString(),
      firstName: booking.firstName,
      lastName: booking.lastName,
      email: booking.email,
      phone: booking.phone,
      bayNumber: booking.bayNumber,
      locationName,
      locationSlug,
    });
    const text = renderTemplate(template, vars).trim();
    if (!text) return;
    await sendBookingText({ booking, phones, text, title: `Reservation cancelled — ${locationName}`, source: "booking.cancelled" });
  } catch (e) {
    console.error("[booking] cancellation text failed:", e);
  }
}

/**
 * "Your reservation was cancelled because no one checked in": sent when the
 * bay kiosk cancels a reservation at the end of its unlock window. It goes to
 * the phone on the reservation the same way the other reservation messages do
 * (a member with the app and notifications on gets it there instead of as a
 * text). Never throws: the cancellation stands either way.
 */
export async function sendNoShowCancellationText(bookingId: string, unlockMinutes: number): Promise<void> {
  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true, locationId: true, bayNumber: true, start: true, end: true, firstName: true, lastName: true,
        email: true, phone: true, managementToken: true, memberId: true,
        Location: { select: { name: true, slug: true } },
      },
    });
    if (!booking) return;
    const phones = booking.phone
      .split(",")
      .map((s) => normalizePhone(s.trim()))
      .filter((p): p is string => !!p);
    if (phones.length === 0) {
      console.warn(`[booking] no-show cancellation of ${bookingId}: no phone number to text`);
      return;
    }
    const locationName = booking.Location.name ?? "";
    const vars = buildTemplateVars({
      bookingId: booking.id,
      managementToken: booking.managementToken,
      startISO: booking.start.toISOString(),
      endISO: booking.end.toISOString(),
      firstName: booking.firstName,
      lastName: booking.lastName,
      email: booking.email,
      phone: booking.phone,
      bayNumber: booking.bayNumber,
      locationName,
      locationSlug: booking.Location.slug,
    });
    const text = renderTemplate(NO_SHOW_CANCELLATION_TEXT, { ...vars, minutes: unlockMinutes }).trim();
    await sendBookingText({ booking, phones, text, title: `Reservation cancelled — ${locationName}`, source: "booking.cancelled" });
  } catch (e) {
    console.error("[booking] no-show cancellation text failed:", e);
  }
}

// Admin day view
export type AdminDayBooking = {
  id: string;
  bayId: string | null;
  bayNumber: number;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  start: string;
  end: string;
};

export type AdminDayView = {
  date: string;
  locationId: string;
  locationName: string;
  timezone: string;
  minBookingMinutes: number;
  bays: { id: string; number: number }[];
  bookings: AdminDayBooking[];
};

export async function getBookingsForAdminDay(
  locationSlug: string,
  dateISO: string
): Promise<AdminDayView> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) {
    throw new Error("Invalid date format. Use YYYY-MM-DD");
  }

  const location = await getPrisma().location.findUnique({
    where: { slug: locationSlug },
    select: {
      id: true,
      name: true,
      timezone: true,
      minBookingMinutes: true,
      bays: {
        select: {
          id: true,
          number: true,
          disabled: true,
        },
        orderBy: { number: "asc" },
      },
    },
  });

  if (!location) throw new Error("Location not found");
  if (!location.timezone) throw new Error("Location has no timezone");

  const tz = location.timezone;
  const dayStartLocal = new Date(`${dateISO}T00:00:00`);
  const dayEndLocal = new Date(`${dateISO}T23:59:59.999`);
  const dayStartUtc = fromZonedTime(dayStartLocal, tz);
  const dayEndUtc = fromZonedTime(dayEndLocal, tz);

  const bookings = await getPrisma().booking.findMany({
    where: {
      locationId: location.id,
      canceledAt: null,
      start: { lt: dayEndUtc },
      end: { gt: dayStartUtc },
    },
    orderBy: { start: "asc" },
    select: {
      id: true,
      bayNumber: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      start: true,
      end: true,
    },
  });

  const formatted: AdminDayBooking[] = bookings.map((b) => {
    const bay = location.bays.find((bb) => bb.number === b.bayNumber);
    return {
      id: b.id,
      bayId: bay?.id ?? null,
      bayNumber: b.bayNumber,
      firstName: b.firstName,
      lastName: b.lastName,
      email: b.email,
      phone: b.phone,
      start: b.start.toISOString(),
      end: b.end.toISOString(),
    };
  });

  return {
    date: dateISO,
    locationId: location.id,
    locationName: location.name ?? "",
    timezone: location.timezone,
    minBookingMinutes: location.minBookingMinutes ?? 60,
    bays: location.bays.map((b) => ({
      id: b.id,
      number: b.number,
      disabled: b.disabled,
    })),
    bookings: formatted,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Private helpers
// ─────────────────────────────────────────────────────────────────────────────
/**
 * The per-person rules (lib/booking-person): one bay at a time, a cap on
 * reservations held at once, a cap on back-to-back reservations.
 *
 * The person is whoever the reservation is for: their member record, email or
 * phone number, in any spelling. Their reservations at every club count, so a
 * member cannot hold Louisville and Clarksville for the same hour either.
 * Staff bookings skip the rules.
 */
async function enforceGuestLimits({
  location,
  memberId,
  guestEmail,
  guestPhone,
  startUTC,
  endUTC,
  isAdmin = false,
}: {
  location: {
    id: string;
    activeBookingIdentifyBy: string | null;
    maxActiveBookingsPerGuest: number | null;
    maxSimultaneousBookings: number | null;
    maxConsecutiveBookingsPerGuest: number | null;
  };
  memberId: string | null;
  guestEmail: string | null;
  guestPhone: string | null;
  startUTC: Date;
  endUTC: Date;
  isAdmin?: boolean;
}) {
  if (isAdmin) return;
  const who = personConditions({ memberId, email: guestEmail, phone: guestPhone }, identifyByFrom(location.activeBookingIdentifyBy));
  if (!who) return;

  const now = new Date();
  // Far enough back to see a back-to-back run that leads up to this one.
  const since = new Date(Math.min(now.getTime(), startUTC.getTime()) - 24 * 3_600_000);
  const held = await getPrisma().booking.findMany({
    where: { canceledAt: null, end: { gt: since }, OR: who },
    select: { start: true, end: true, locationId: true },
    orderBy: { start: "asc" },
    take: 200,
  });

  const breach = checkBookingLimits({
    held,
    start: startUTC,
    end: endUTC,
    locationId: location.id,
    now,
    maxActive: location.maxActiveBookingsPerGuest,
    maxSimultaneous: location.maxSimultaneousBookings,
    maxConsecutive: location.maxConsecutiveBookingsPerGuest,
  });
  if (!breach) return;
  if (breach.rule === "ACTIVE") throw new Error(activeBookingLimitMessage(breach.count, breach.max));
  if (breach.rule === "SIMULTANEOUS") throw new Error(simultaneousBookingMessage());
  throw new Error(consecutiveBookingMessage(breach.chain, breach.max));
}

async function sendConfirmations({
  booking,
  locationName,
  notifications,
}: {
  booking: any;
  locationName: string;
  notifications: any[];
}) {
  const manageUrl = `${
    process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000"
  }/manage/${booking.id}?token=${booking.managementToken}`;
  const vars = {
    firstName: booking.firstName ?? "",
    lastName: booking.lastName ?? "",
    email: booking.email ?? "",
    phone: booking.phone ?? "",
    date: formatDate(booking.start.toISOString()),
    startTime: formatTime(booking.start.toISOString()),
    endTime: formatTime(booking.end.toISOString()),
    bayNumber: booking.bayNumber ?? "—",
    locationName,
    manageUrl,
  };

  const emailTemplate = notifications.find((n) => n.channel === "EMAIL")?.template;
  const smsTemplate = notifications.find((n) => n.channel === "TEXT")?.template;

  if (emailTemplate && booking.email) {
    try {
      const html = renderTemplate(emailTemplate, vars).replace(/\n/g, "<br>");
      const subject = `Confirmed: ${locationName} — Bay ${vars.bayNumber} on ${vars.date} at ${vars.startTime}`;
      await sendEmail({ to: booking.email, subject, html, ledger: { locationId: booking.locationId ?? null, source: "booking.confirmation" } });
    } catch (e) {
      console.error("Email failed:", e);
    }
  }

  if (smsTemplate && booking.phone) {
    const phones = booking.phone
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean)
      .map(normalizePhone)
      .filter(Boolean);

    if (phones.length > 0) {
      try {
        const text = renderTemplate(smsTemplate, vars);
        await sendBookingText({ booking, phones, text, title: `Reservation confirmed — ${locationName}`, source: "booking.confirmation" });
      } catch (e) {
        console.error("SMS failed:", e);
      }
    } else {
      console.log("No valid phone numbers found in:", booking.phone);
    }
  }
}

async function sendChangeNotifications({
  booking,
  locationName,
  notifications,
}: {
  booking: any;
  locationName: string;
  notifications: { channel: string; template: string }[];
}) {
  const manageUrl = `${
    process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000"
  }/manage/${booking.id}?token=${booking.managementToken}`;
  const vars = {
    firstName: booking.firstName ?? "",
    lastName: booking.lastName ?? "",
    email: booking.email ?? "",
    phone: booking.phone ?? "",
    date: formatDate(booking.start.toISOString()),
    startTime: formatTime(booking.start.toISOString()),
    start: formatTime(booking.start.toISOString()),
    endTime: formatTime(booking.end.toISOString()),
    end: formatTime(booking.end.toISOString()),
    bayNumber: booking.bayNumber ?? "—",
    locationName,
    manageUrl,
  };

  const emailTemplate = notifications.find((n) => n.channel === "EMAIL")?.template;
  const smsTemplate = notifications.find((n) => n.channel === "TEXT")?.template;

  if (emailTemplate && booking.email) {
    try {
      const html = renderTemplate(emailTemplate, vars).replace(/\n/g, "<br>");
      const subject = `Reservation Updated: ${locationName} — Bay ${vars.bayNumber} on ${vars.date} at ${vars.startTime}`;
      await sendEmail({ to: booking.email, subject, html, ledger: { locationId: booking.locationId ?? null, source: "booking.updated" } });
    } catch (e) {
      console.error("Change notification email failed:", e);
    }
  }

  if (smsTemplate && booking.phone) {
    const phones = booking.phone
      .split(",")
      .map((s: string) => s.trim())
      .filter(Boolean)
      .map(normalizePhone)
      .filter(Boolean);

    if (phones.length > 0) {
      try {
        const text = renderTemplate(smsTemplate, vars);
        await sendBookingText({ booking, phones, text, title: `Reservation updated — ${locationName}`, source: "booking.updated" });
      } catch (e) {
        console.error("Change notification SMS failed:", e);
      }
    }
  }
}

/**
 * Text every phone on the booking. The primary phone goes through the
 * push-or-SMS router (members with the app get a push instead of a text);
 * extra comma-separated phones are plain SMS.
 */
async function sendBookingText({
  booking,
  phones,
  text,
  title,
  source,
}: {
  booking: { id: string; memberId?: string | null; locationId?: string | null };
  phones: string[];
  text: string;
  title: string;
  source: "booking.confirmation" | "booking.updated" | "booking.reminder" | "booking.cancelled";
}) {
  const [primary, ...others] = phones;
  const data = { type: "booking", bookingId: booking.id, url: `/book/${booking.id}` };
  const results = await Promise.allSettled([
    deliverMemberMessage({
      memberId: booking.memberId ?? null,
      phone: primary,
      text,
      title,
      data,
      category: "TRANSACTIONAL",
      locationId: booking.locationId ?? null,
      ledger: { locationId: booking.locationId ?? null, source },
    }),
    ...others.map((phone) =>
      deliverMemberMessage({ phone, text, title, data, category: "TRANSACTIONAL", locationId: booking.locationId ?? null, channels: ["SMS"], ledger: { locationId: booking.locationId ?? null, source } }),
    ),
  ]);
  for (const r of results) {
    if (r.status === "rejected") console.error(`[booking] ${source} send threw:`, r.reason);
    else if (!r.value.ok && !r.value.deferredUntil) console.warn(`[booking] ${source} not delivered:`, r.value.error);
  }
}

function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");

  if (digits.length === 10) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits[0] === "1") return `+${digits}`;
  if (digits.length >= 10 && raw.startsWith("+")) return raw;

  return null;
}