// services/bay-check.service.ts
//
// The three questions the bay kiosk asks after sign-in (kiosk 1.5.7+): is the
// bay clean, was anything left behind, does everything work. The rules for the
// answers, the wording of the texts and of the staff notifications are in
// lib/bay-check.ts; this file finds the people involved and does the sending.
//
//   - Every answer that reports a problem raises a notification for staff.
//   - A bay left dirty: the group that had it before is asked by text to pick
//     up after themselves next time, but only for what they could have picked
//     up (trash, cans, nicotine pouches, broken tees).
//   - Something left behind: the group before is told by text.
//
// "The group before" is the last reservation on the bay that was checked in
// and belongs to someone else, as long as it ended within the past day. A
// group is texted once about a dirty bay and once about something left behind.
// A text that falls due at night waits until 9 AM, unless that group only just
// left (lib/bay-check.ts bayCheckTextDueAt); the ones that wait are sent by the
// automation-tick cron job.

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { adminNotify } from "@/lib/admin-notify";
import { adminRoutes } from "@/lib/admin/routes";
import { keepAlive } from "@/lib/background";
import { bayCheckNotices, bayCheckTextDueAt, dirtyText, hasProblem, leftBehindText, parseBayCheck, type BayCheckAnswers } from "@/lib/bay-check";
import { isSamePerson } from "@/lib/booking-person";
import { deliverMemberMessage } from "@/lib/notify";
import { toE164 } from "@/lib/phone";
import { BaySessionError, getLiveSession } from "@/services/bay-session.service";

/** How far back "the group before" may have left. */
export const PREVIOUS_GROUP_WINDOW_MS = 24 * 3_600_000;
/** A text that has waited longer than this is dropped rather than sent late. */
export const TEXT_STALE_MS = 36 * 3_600_000;

const initial = (s: string | null | undefined) => (s ?? "").trim().charAt(0).toUpperCase();
const clock = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at);

function firstPhone(raw: string | null | undefined): string | null {
  for (const part of (raw ?? "").split(",")) {
    const digits = part.replace(/\D/g, "");
    if (digits.length < 10) continue;
    try {
      return toE164(part.trim());
    } catch {
      // not a phone number
    }
  }
  return null;
}

type PreviousGroup = { bookingId: string; memberId: string | null; memberLocationId: string | null; firstName: string; display: string; phone: string | null; end: Date };

/**
 * The group that had the bay before this reservation, or null: nobody in the
 * past day, or the last people on it were the ones reporting.
 */
async function findPreviousGroup(input: {
  locationId: string;
  bayNumber: number;
  bookingId: string | null;
  before: Date;
  reporter: { memberId: string | null; phone: string | null };
  now: Date;
}): Promise<PreviousGroup | null> {
  const prisma = getPrisma();
  const prev = await prisma.booking.findFirst({
    where: {
      locationId: input.locationId,
      bayNumber: input.bayNumber,
      canceledAt: null,
      checkedInAt: { not: null },
      start: { lt: input.before },
      end: { gt: new Date(input.now.getTime() - PREVIOUS_GROUP_WINDOW_MS) },
      ...(input.bookingId ? { id: { not: input.bookingId } } : {}),
    },
    select: { id: true, memberId: true, firstName: true, lastName: true, phone: true, end: true },
    orderBy: { start: "desc" },
  });
  if (!prev) return null;
  // They were the last ones on the bay themselves (signed out and came back): nobody else to tell.
  if (isSamePerson(input.reporter, { memberId: prev.memberId, phone: prev.phone })) return null;

  const member = prev.memberId ? await prisma.member.findUnique({ where: { id: prev.memberId }, select: { firstName: true, lastName: true, phone: true, locationId: true } }) : null;
  // A reservation made at the kiosk before names were kept says "Walk-in": use the member's own name.
  const placeholder = !prev.firstName.trim() || prev.firstName.trim().toLowerCase() === "walk-in";
  const firstName = placeholder ? (member?.firstName ?? "") : prev.firstName;
  const lastName = placeholder ? (member?.lastName ?? "") : prev.lastName;
  return {
    bookingId: prev.id,
    memberId: prev.memberId,
    memberLocationId: member?.locationId ?? null,
    firstName,
    display: `${firstName.trim() || "A walk-in"}${initial(lastName) ? ` ${initial(lastName)}.` : ""}`,
    phone: firstPhone(prev.phone) ?? firstPhone(member?.phone),
    end: prev.end,
  };
}

/**
 * Save the answers, tell staff about every problem, and text the group before
 * when that is owed. Answering twice for one sign-in or one reservation saves
 * and sends nothing the second time.
 */
export async function submitBayCheck(input: { deviceId: string; answers: unknown }, now = new Date()) {
  const prisma = getPrisma();
  const answers = parseBayCheck(input.answers);
  if (!answers) throw new BaySessionError(400, "INVALID_ANSWERS", "Answer all three questions.");

  const reg = await prisma.bayAppRegistration.findUnique({
    where: { deviceId: input.deviceId },
    select: { locationId: true, bayNumber: true, location: { select: { slug: true, timezone: true, organizationId: true } } },
  });
  if (!reg) throw new BaySessionError(404, "DEVICE_NOT_REGISTERED", "Device not registered");
  const live = await getLiveSession(input.deviceId, { now });
  if (!live) throw new BaySessionError(409, "NOT_SIGNED_IN", "Nobody is signed in on this bay. Sign in first.");
  const { session, booking } = live;

  const already = await prisma.bayCheckReport.findFirst({
    where: { OR: [{ sessionId: session.id }, ...(session.bookingId ? [{ bookingId: session.bookingId }] : [])] },
    select: { id: true },
  });
  if (already) return { ok: true, id: already.id, duplicate: true };

  const timeZone = reg.location.timezone || "America/New_York";
  const reporterName = `${session.firstName}${session.lastInitial ? ` ${session.lastInitial}.` : ""}`.trim();
  const tellPrevious = !answers.clean || answers.leftBehind;
  const previous = tellPrevious
    ? await findPreviousGroup({
        locationId: reg.locationId,
        bayNumber: reg.bayNumber,
        bookingId: session.bookingId,
        before: booking?.start ?? now,
        reporter: { memberId: session.memberId ?? booking?.memberId ?? null, phone: booking?.phone ?? null },
        now,
      })
    : null;

  // One text of each kind per group, however many times the bay is reported after them.
  const told = previous
    ? await prisma.bayCheckReport.findMany({ where: { previousBookingId: previous.bookingId }, select: { dirtyText: true, leftText: true } })
    : [];
  const toldDirty = told.some((r) => r.dirtyText);
  const toldLeft = told.some((r) => r.leftText);

  const dueAt = previous ? bayCheckTextDueAt({ now, previousEnd: previous.end, timeZone }) : null;
  const held = !!dueAt && dueAt.getTime() > now.getTime();
  const whenSent = held ? `A text will go to them at ${clock(dueAt!, timeZone)}` : "They were sent a text";

  let dirty: string | null = null;
  let dirtyTexted = "";
  if (!answers.clean) {
    const text = previous ? dirtyText({ firstName: previous.firstName, bayNumber: reg.bayNumber, items: answers.dirtyItems }) : null;
    if (!previous) dirtyTexted = "No text was sent.";
    else if (!text) dirtyTexted = "No text was sent: nothing they could have picked up was ticked.";
    else if (!previous.phone) dirtyTexted = "No text was sent: there is no phone number on their reservation.";
    else if (toldDirty) dirtyTexted = "They were already texted about this, so no second text was sent.";
    else {
      dirty = text;
      dirtyTexted = `${whenSent} asking them to pick up after themselves.`;
    }
  }
  let left: string | null = null;
  let leftTexted = "";
  if (answers.leftBehind) {
    if (!previous) leftTexted = "No text was sent.";
    else if (!previous.phone) leftTexted = "No text was sent: there is no phone number on their reservation.";
    else if (toldLeft) leftTexted = "They were already texted about this, so no second text was sent.";
    else {
      left = leftBehindText({ firstName: previous.firstName, bayNumber: reg.bayNumber, items: answers.leftItems });
      leftTexted = `${whenSent} letting them know.`;
    }
  }

  let report: { id: string };
  try {
    report = await prisma.bayCheckReport.create({
      data: {
        locationId: reg.locationId,
        bayNumber: reg.bayNumber,
        deviceId: input.deviceId,
        sessionId: session.id,
        bookingId: session.bookingId,
        memberId: session.memberId,
        reporterName,
        previousBookingId: previous?.bookingId ?? null,
        clean: answers.clean,
        dirtyItems: answers.dirtyItems,
        leftBehind: answers.leftBehind,
        leftItems: answers.leftItems,
        leftOther: answers.leftOther,
        workingOrder: answers.workingOrder,
        brokenItems: answers.brokenItems,
        dirtyText: dirty,
        dirtyTextDueAt: dirty ? dueAt : null,
        leftText: left,
        leftTextDueAt: left ? dueAt : null,
      },
      select: { id: true },
    });
  } catch (e) {
    // The same sign-in answering twice at once: the first one counts.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const first = await prisma.bayCheckReport.findUnique({ where: { sessionId: session.id }, select: { id: true } });
      if (first) return { ok: true, id: first.id, duplicate: true };
    }
    throw e;
  }

  if (hasProblem(answers)) {
    console.log(`[bay-check] bay ${reg.bayNumber} (${reg.location.slug}): ${[!answers.clean && "not clean", answers.leftBehind && "left behind", !answers.workingOrder && "not working"].filter(Boolean).join(", ")} (report ${report.id})`);
  }

  // Texts that are due now go out without keeping the kiosk waiting; the rest are sent by the cron job.
  if ((dirty || left) && !held) void keepAlive(sendBayCheckTexts(report.id, now));

  // The member's profile, when the group before is a member of this club.
  const memberLink = previous?.memberId && previous.memberLocationId === reg.locationId ? adminRoutes.loc.members.detail(reg.location.slug, previous.memberId) : undefined;
  for (const n of bayCheckNotices({ answers, bayNumber: reg.bayNumber, reporter: reporterName, when: clock(now, timeZone), previous: previous?.display ?? null, dirtyTexted, leftTexted })) {
    void adminNotify({
      organizationId: reg.location.organizationId,
      locationId: reg.locationId,
      kind: n.kind,
      severity: n.severity,
      title: n.title,
      body: n.body,
      link: n.kind === "bay.check-not-working" ? adminRoutes.loc.troubleshoot(reg.location.slug) : memberLink,
      data: {
        reportId: report.id,
        bayNumber: reg.bayNumber,
        bookingId: session.bookingId,
        memberId: session.memberId,
        previousBookingId: previous?.bookingId ?? null,
        previousMemberId: previous?.memberId ?? null,
        ...answersData(answers),
      },
    });
  }

  return { ok: true, id: report.id, duplicate: false };
}

function answersData(a: BayCheckAnswers) {
  return { clean: a.clean, dirtyItems: a.dirtyItems, leftBehind: a.leftBehind, leftItems: a.leftItems, leftOther: a.leftOther, workingOrder: a.workingOrder, brokenItems: a.brokenItems };
}

/**
 * Send the texts a report owes that are due and have not gone. Each is marked
 * sent before it is handed over, so it can never go twice. Never throws.
 */
export async function sendBayCheckTexts(reportId: string, now = new Date()): Promise<number> {
  const prisma = getPrisma();
  let sent = 0;
  try {
    const report = await prisma.bayCheckReport.findUnique({
      where: { id: reportId },
      select: { id: true, locationId: true, previousBookingId: true, dirtyText: true, dirtyTextDueAt: true, dirtyTextSentAt: true, leftText: true, leftTextDueAt: true, leftTextSentAt: true },
    });
    if (!report?.previousBookingId) return 0;
    const due = (text: string | null, dueAt: Date | null, sentAt: Date | null) => !!text && !sentAt && !!dueAt && dueAt.getTime() <= now.getTime();
    const dirtyDue = due(report.dirtyText, report.dirtyTextDueAt, report.dirtyTextSentAt);
    const leftDue = due(report.leftText, report.leftTextDueAt, report.leftTextSentAt);
    if (!dirtyDue && !leftDue) return 0;

    const prev = await prisma.booking.findUnique({ where: { id: report.previousBookingId }, select: { memberId: true, phone: true } });
    const member = prev?.memberId ? await prisma.member.findUnique({ where: { id: prev.memberId }, select: { phone: true } }) : null;
    const phone = firstPhone(prev?.phone) ?? firstPhone(member?.phone);
    if (!phone) return 0;

    const send = async (text: string, source: "bay.check-dirty" | "bay.check-left-behind") => {
      // A personal text from the owner: always a text, never an app notification.
      const r = await deliverMemberMessage({
        memberId: prev?.memberId ?? null,
        phone,
        text,
        category: "TRANSACTIONAL",
        locationId: report.locationId,
        channels: ["SMS"],
        ledger: { locationId: report.locationId, source },
      });
      if (!r.ok) console.warn(`[bay-check] ${source} text for report ${report.id} not delivered: ${r.error ?? "unknown"}`);
      else sent++;
    };
    if (dirtyDue) {
      const claim = await prisma.bayCheckReport.updateMany({ where: { id: report.id, dirtyTextSentAt: null }, data: { dirtyTextSentAt: now } });
      if (claim.count) await send(report.dirtyText!, "bay.check-dirty");
    }
    if (leftDue) {
      const claim = await prisma.bayCheckReport.updateMany({ where: { id: report.id, leftTextSentAt: null }, data: { leftTextSentAt: now } });
      if (claim.count) await send(report.leftText!, "bay.check-left-behind");
    }
  } catch (e) {
    console.error(`[bay-check] texts for report ${reportId} failed`, e);
  }
  return sent;
}

/** Cron: the texts that were held for the morning. Ones that have waited too long are left unsent. */
export async function sendDueBayCheckTexts(now = new Date()): Promise<{ reports: number; sent: number }> {
  const prisma = getPrisma();
  const since = new Date(now.getTime() - TEXT_STALE_MS);
  const rows = await prisma.bayCheckReport.findMany({
    where: {
      createdAt: { gt: since },
      OR: [
        { dirtyText: { not: null }, dirtyTextSentAt: null, dirtyTextDueAt: { lte: now } },
        { leftText: { not: null }, leftTextSentAt: null, leftTextDueAt: { lte: now } },
      ],
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  let sent = 0;
  for (const r of rows) sent += await sendBayCheckTexts(r.id, now);
  return { reports: rows.length, sent };
}
