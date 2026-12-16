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
import { bayCheckNotices, bayCheckTextDueAt, dirtyText, hasProblem, leftBehindText, parseBayCheck, surveyFlags, type BayCheckAnswers } from "@/lib/bay-check";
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

  for (const n of bayCheckNotices({ answers, bayNumber: reg.bayNumber, reporter: reporterName, when: clock(now, timeZone), previous: previous?.display ?? null, dirtyTexted, leftTexted })) {
    void adminNotify({
      organizationId: reg.location.organizationId,
      locationId: reg.locationId,
      kind: n.kind,
      severity: n.severity,
      title: n.title,
      body: n.body,
      // Where it is flagged until someone marks it handled.
      link: adminRoutes.survey(report.id),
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

// ---------- Notifications -> Surveys ----------

/** Any answer that needs an action: the bay was not clean, something was left behind, something is not working. */
const FLAGGED: Prisma.BayCheckReportWhereInput = { OR: [{ clean: false }, { leftBehind: true }, { workingOrder: false }] };

export type SurveyText = {
  kind: "CLEANING" | "LEFT_BEHIND";
  /** sent: handed to the phone company · failed: it was refused · waiting: held until `at` · none: no text was owed or possible */
  status: "sent" | "failed" | "waiting" | "none";
  at: string | null;
};

/**
 * The bay surveys of the given locations, newest first: every flagged one that
 * has not been handled yet, plus the most recent `take` of any kind.
 */
export async function listBaySurveys(locationIds: string[], take = 200) {
  if (!locationIds.length) return [];
  const prisma = getPrisma();
  const include = { location: { select: { slug: true, name: true, timezone: true } } } as const;
  const [open, recent] = await Promise.all([
    prisma.bayCheckReport.findMany({ where: { locationId: { in: locationIds }, handledAt: null, ...FLAGGED }, orderBy: { createdAt: "desc" }, take: 300, include }),
    prisma.bayCheckReport.findMany({ where: { locationId: { in: locationIds } }, orderBy: { createdAt: "desc" }, take, include }),
  ]);
  const byId = new Map([...open, ...recent].map((r) => [r.id, r]));
  const rows = [...byId.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const ids = <T,>(pick: (r: (typeof rows)[number]) => T | null) => [...new Set(rows.map(pick).filter((x): x is T => x != null))];
  const bookingIds = ids((r) => r.bookingId).concat(ids((r) => r.previousBookingId));
  const texts = ids((r) => r.dirtyText).concat(ids((r) => r.leftText));
  const [bookings, admins, messages] = await Promise.all([
    bookingIds.length ? prisma.booking.findMany({ where: { id: { in: bookingIds } }, select: { id: true, memberId: true, firstName: true, lastName: true, phone: true, start: true, end: true } }) : [],
    ids((r) => r.handledById).length ? prisma.admin.findMany({ where: { id: { in: ids((r) => r.handledById) } }, select: { id: true, name: true } }) : [],
    // What became of each text: the message log has one row per send, with the same words.
    texts.length
      ? prisma.message.findMany({
          where: { source: { in: ["bay.check-dirty", "bay.check-left-behind"] }, locationId: { in: locationIds }, body: { in: texts } },
          select: { body: true, status: true, source: true, locationId: true },
          orderBy: { createdAt: "asc" },
        })
      : [],
  ]);
  const bMap = new Map(bookings.map((b) => [b.id, b]));
  const memberIds = [...new Set([...rows.map((r) => r.memberId), ...bookings.map((b) => b.memberId)].filter((x): x is string => !!x))];
  const members = memberIds.length ? await prisma.member.findMany({ where: { id: { in: memberIds } }, select: { id: true, firstName: true, lastName: true, phone: true, locationId: true, location: { select: { slug: true } } } }) : [];
  const mMap = new Map(members.map((m) => [m.id, m]));
  const aMap = new Map(admins.map((a) => [a.id, a.name]));
  const failed = new Map(messages.map((m) => [`${m.locationId}|${m.source}|${m.body}`, m.status === "FAILED" || m.status === "BOUNCED"]));

  /** A link to the member's profile only where this admin can open it. */
  const memberRef = (id: string | null | undefined) => {
    const m = id ? mMap.get(id) : null;
    return m && locationIds.includes(m.locationId) ? { id: m.id, slug: m.location.slug } : null;
  };
  const person = (bookingId: string | null, memberId: string | null) => {
    const b = bookingId ? bMap.get(bookingId) : null;
    const m = mMap.get(memberId ?? b?.memberId ?? "");
    // A reservation made at the kiosk before names were kept says "Walk-in": use the member's own name.
    const placeholder = !b || !b.firstName.trim() || b.firstName.trim().toLowerCase() === "walk-in";
    const name = (placeholder && m ? `${m.firstName} ${m.lastName}` : b ? `${b.firstName} ${b.lastName}` : "").trim();
    return { name, phone: firstPhone(b?.phone) ?? firstPhone(m?.phone), member: memberRef(memberId ?? b?.memberId), start: b?.start.toISOString() ?? null, end: b?.end.toISOString() ?? null };
  };

  return rows.map((r) => {
    const flags = surveyFlags(r);
    const text = (kind: SurveyText["kind"], body: string | null, dueAt: Date | null, sentAt: Date | null, source: string): SurveyText => {
      if (!body) return { kind, status: "none", at: null };
      if (!sentAt) return { kind, status: "waiting", at: dueAt?.toISOString() ?? null };
      return { kind, status: failed.get(`${r.locationId}|${source}|${body}`) ? "failed" : "sent", at: sentAt.toISOString() };
    };
    const reporter = person(r.bookingId, r.memberId);
    return {
      id: r.id,
      location: r.location,
      bayNumber: r.bayNumber,
      createdAt: r.createdAt.toISOString(),
      reporter: { ...reporter, name: reporter.name || r.reporterName || "Someone" },
      flags,
      /** The group that had the bay before, when the survey could tell. Only looked for when the bay was dirty or something was left. */
      previous: r.previousBookingId && bMap.get(r.previousBookingId) ? person(r.previousBookingId, null) : null,
      texts: [
        ...(r.clean ? [] : [text("CLEANING", r.dirtyText, r.dirtyTextDueAt, r.dirtyTextSentAt, "bay.check-dirty")]),
        ...(r.leftBehind ? [text("LEFT_BEHIND", r.leftText, r.leftTextDueAt, r.leftTextSentAt, "bay.check-left-behind")] : []),
      ],
      handledAt: r.handledAt?.toISOString() ?? null,
      handledBy: r.handledById ? (aMap.get(r.handledById) ?? "An admin") : null,
      handledNote: r.handledNote,
    };
  });
}

export type BaySurveyItem = Awaited<ReturnType<typeof listBaySurveys>>[number];

/** How many flagged surveys are still waiting for someone. Shown on the Survey tab. */
export async function countOpenBaySurveys(locationIds: string[]): Promise<number> {
  if (!locationIds.length) return 0;
  return getPrisma().bayCheckReport.count({ where: { locationId: { in: locationIds }, handledAt: null, ...FLAGGED } });
}

/** The figures at the top of the Survey tab. */
export async function baySurveyStats(locationIds: string[], now = new Date()) {
  const empty = { total: 0, week: 0, weekFlagged: 0, open: 0, openCleaning: 0, openLeftBehind: 0, openDamage: 0 };
  if (!locationIds.length) return empty;
  const prisma = getPrisma();
  const where = { locationId: { in: locationIds } };
  const since = new Date(now.getTime() - 7 * 24 * 3_600_000);
  const openWhere = { ...where, handledAt: null };
  const [total, week, weekFlagged, open, openCleaning, openLeftBehind, openDamage] = await Promise.all([
    prisma.bayCheckReport.count({ where }),
    prisma.bayCheckReport.count({ where: { ...where, createdAt: { gt: since } } }),
    prisma.bayCheckReport.count({ where: { ...where, createdAt: { gt: since }, ...FLAGGED } }),
    prisma.bayCheckReport.count({ where: { ...openWhere, ...FLAGGED } }),
    prisma.bayCheckReport.count({ where: { ...openWhere, clean: false } }),
    prisma.bayCheckReport.count({ where: { ...openWhere, leftBehind: true } }),
    prisma.bayCheckReport.count({ where: { ...openWhere, workingOrder: false } }),
  ]);
  return { total, week, weekFlagged, open, openCleaning, openLeftBehind, openDamage };
}

/** Staff dealt with a flagged survey (or, with `handled: false`, it needs looking at again). */
export async function setBaySurveyHandled(id: string, input: { handled: boolean; adminId: string; note: string | null }, now = new Date()) {
  await getPrisma().bayCheckReport.update({
    where: { id },
    data: input.handled ? { handledAt: now, handledById: input.adminId, handledNote: input.note } : { handledAt: null, handledById: null },
  });
  return { ok: true };
}
