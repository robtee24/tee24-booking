/**
 * The message list: who gets news and offers by text and by email, and taking people off it.
 *
 * Everyone on file is on the list unless they were taken off: here by staff, by replying STOP,
 * by the unsubscribe link in an email, or in their own settings. Someone taken off a channel is
 * left out of every later send on it until they are added back (Messaging -> Remove people from
 * messages). Messages about their own account (receipts, reservation confirmations and
 * reminders) are not affected.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { MESSAGE_LIST_SOURCE, OPT_IN_FIELD, consentPatch, removalReason, sameAddressIds, type MessageChannel } from "@/lib/message-consent";
import type { Prisma } from "@prisma/client";

export type MessageListPerson = {
  id: string;
  name: string;
  email: string;
  phone: string;
  locationId: string;
  /** Member | Cancelled | Guest, as on the Messaging page. */
  group: "MEMBERS" | "CANCELLED" | "GUESTS";
  texts: boolean;
  emails: boolean;
  /** How and when they came off a channel, when that was recorded. */
  textsOff: { reason: string; at: string } | null;
  emailsOff: { reason: string; at: string } | null;
};

export type MessageListResult = {
  people: MessageListPerson[];
  /** How many matched in all; `people` holds the first of them. */
  total: number;
  /** Everyone at these locations who is off texts, email or both. */
  removedCount: number;
};

const PERSON_SELECT = { id: true, firstName: true, lastName: true, email: true, phone: true, status: true, locationId: true, optInEmailMarketing: true, optInSmsMarketing: true } as const;
const REMOVED: Prisma.MemberWhereInput = { OR: [{ optInSmsMarketing: false }, { optInEmailMarketing: false }] };
/** The most people one request may change. */
export const MESSAGE_LIST_MAX = 500;

/**
 * Search everyone at these locations by name, email or phone, or list the people who have been
 * taken off. A search needs at least two characters; the removed list needs none.
 */
export async function searchMessageList(input: { locationIds: string[]; q?: string; removedOnly?: boolean; limit?: number }): Promise<MessageListResult> {
  const prisma = getPrisma();
  const base: Prisma.MemberWhereInput = { locationId: { in: input.locationIds }, mergedIntoId: null };
  if (input.locationIds.length === 0) return { people: [], total: 0, removedCount: 0 };
  const removedCount = await prisma.member.count({ where: { AND: [base, REMOVED] } });

  const q = (input.q ?? "").trim().slice(0, 100);
  if (q.length < 2 && !input.removedOnly) return { people: [], total: 0, removedCount };

  const and: Prisma.MemberWhereInput[] = [base];
  if (input.removedOnly) and.push(REMOVED);
  if (q.length >= 2) {
    // Every word has to appear in the name or the email: "ann lee" finds Ann Lee and Lee-Ann Smith.
    const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const or: Prisma.MemberWhereInput[] = [
      { AND: words.map((w) => ({ OR: [{ firstName: { contains: w, mode: "insensitive" as const } }, { lastName: { contains: w, mode: "insensitive" as const } }, { email: { contains: w, mode: "insensitive" as const } }] })) },
    ];
    // Phone numbers are on file however they were typed, so they are compared digit for digit.
    const digits = q.replace(/\D/g, "");
    if (digits.length >= 4 && !/[a-z@]/i.test(q)) {
      const rows = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Member"
        WHERE "locationId" = ANY(${input.locationIds}) AND "mergedIntoId" IS NULL
          AND regexp_replace(phone, '[^0-9]', '', 'g') LIKE ${`%${digits}%`}
        LIMIT 500`;
      if (rows.length) or.push({ id: { in: rows.map((r) => r.id) } });
    }
    and.push({ OR: or });
  }

  const where: Prisma.MemberWhereInput = { AND: and };
  const limit = Math.min(Math.max(input.limit ?? 100, 1), MESSAGE_LIST_MAX);
  const [rows, total] = await Promise.all([
    prisma.member.findMany({ where, select: PERSON_SELECT, orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }], take: limit }),
    prisma.member.count({ where }),
  ]);

  const off = rows.filter((m) => !m.optInSmsMarketing || !m.optInEmailMarketing).map((m) => m.id);
  const notes = await removalNotes(off);

  return {
    total,
    removedCount,
    people: rows.map((m) => ({
      id: m.id,
      name: `${m.firstName ?? ""} ${m.lastName ?? ""}`.trim() || "(no name)",
      email: m.email ?? "",
      phone: m.phone ?? "",
      locationId: m.locationId,
      group: m.status === "CANCELLED" ? "CANCELLED" : m.status === "VISITOR" ? "GUESTS" : "MEMBERS",
      texts: m.optInSmsMarketing,
      emails: m.optInEmailMarketing,
      textsOff: m.optInSmsMarketing ? null : notes.get(`SMS:${m.id}`) ?? null,
      emailsOff: m.optInEmailMarketing ? null : notes.get(`EMAIL:${m.id}`) ?? null,
    })),
  };
}

/** For people who are off a channel: the latest record of them coming off it. */
async function removalNotes(memberIds: string[]): Promise<Map<string, { reason: string; at: string }>> {
  const notes = new Map<string, { reason: string; at: string }>();
  if (memberIds.length === 0) return notes;
  const logs = await getPrisma().auditLog.findMany({
    where: { entityType: "Member", entityId: { in: memberIds }, action: "member.update" },
    orderBy: { createdAt: "desc" },
    take: 5000,
    select: { entityId: true, after: true, metadata: true, createdAt: true, actor: { select: { name: true } } },
  });
  for (const log of logs) {
    for (const channel of ["SMS", "EMAIL"] as const) {
      const key = `${channel}:${log.entityId}`;
      if (notes.has(key)) continue;
      const reason = removalReason(channel, { after: log.after, metadata: log.metadata, actorName: log.actor?.name });
      if (reason) notes.set(key, { reason, at: log.createdAt.toISOString() });
    }
  }
  return notes;
}

/**
 * Take people off texts, email or both, or add them back.
 *
 * Applies to every record that shares the phone number (texts) or email address (email) of a
 * chosen person, so someone on file twice comes off on both. Taking someone off also stops any
 * message to them that is still waiting to go out.
 */
export async function setMessageList(input: {
  memberIds: string[];
  /** Locations this admin may message: only people there can be chosen. */
  allowedLocationIds: string[];
  channels: MessageChannel[];
  /** true = add back, false = take off. */
  onList: boolean;
  adminId: string;
  now?: Date;
}): Promise<{ people: number; changed: Record<MessageChannel, number> }> {
  const prisma = getPrisma();
  const now = input.now ?? new Date();
  const changed: Record<MessageChannel, number> = { SMS: 0, EMAIL: 0 };
  const channels = (["SMS", "EMAIL"] as const).filter((c) => input.channels.includes(c));
  const ids = [...new Set(input.memberIds)];
  if (ids.length === 0) throw new Error("Choose at least one person.");
  if (ids.length > MESSAGE_LIST_MAX) throw new Error(`Choose ${MESSAGE_LIST_MAX} people or fewer at a time.`);
  if (channels.length === 0) throw new Error("Choose texts, email or both.");

  const select = { id: true, email: true, phone: true, organizationId: true, optInSmsMarketing: true, optInEmailMarketing: true } as const;
  const chosen = await prisma.member.findMany({ where: { id: { in: ids }, locationId: { in: input.allowedLocationIds }, mergedIntoId: null }, select });
  if (chosen.length === 0) throw new Error("Those people could not be found.");
  // The same organization's other records, at whichever location they are.
  const orgIds = [...new Set(chosen.map((m) => m.organizationId))];
  const everyone = await prisma.member.findMany({ where: { mergedIntoId: null, OR: orgIds.map((organizationId) => ({ organizationId })) }, select });
  const byId = new Map(everyone.map((m) => [m.id, m]));

  for (const channel of channels) {
    const field = OPT_IN_FIELD[channel];
    const targets = sameAddressIds(chosen, everyone, channel)
      .map((id) => byId.get(id))
      .filter((m): m is (typeof everyone)[number] => !!m && m[field] !== input.onList);
    if (targets.length === 0) continue;
    const targetIds = targets.map((m) => m.id);
    await prisma.member.updateMany({ where: { id: { in: targetIds } }, data: consentPatch(channel, input.onList, MESSAGE_LIST_SOURCE, now) });
    if (!input.onList) {
      // A text can also be waiting as an app notification.
      await prisma.message.updateMany({
        where: { memberId: { in: targetIds }, channel: channel === "EMAIL" ? "EMAIL" : { in: ["SMS", "PUSH"] }, direction: "OUTBOUND", status: "QUEUED", category: "MARKETING" },
        data: { status: "UNSUBSCRIBED", scheduledFor: null },
      });
    }
    changed[channel] = targets.length;
    for (const m of targets) {
      void audit({
        organizationId: m.organizationId,
        actorId: input.adminId,
        actorRole: "ADMIN",
        action: "member.update",
        entityType: "Member",
        entityId: m.id,
        before: { [field]: !input.onList },
        after: { [field]: input.onList },
        metadata: {
          via: "message-list",
          channel,
          note: input.onList ? `Added back to ${channel === "SMS" ? "texts" : "email"} by staff` : `Taken off ${channel === "SMS" ? "texts" : "email"} by staff`,
        },
      });
    }
  }
  return { people: chosen.length, changed };
}
