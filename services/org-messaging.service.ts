/**
 * Organization messaging: build one list across locations and message it.
 *
 *  - Who: current members (picked by how often they come in), everyone who has cancelled, and guests.
 *  - Rules that are always applied: nobody who has been taken off that kind of message (by staff, by
 *    replying STOP, by unsubscribing: services/message-list.service.ts), one message per
 *    address, merged duplicate accounts and complimentary (staff and test) accounts left out.
 *  - Sending: every message is queued and goes out through the same five-minute run that delivers
 *    scheduled messages, so a list of thousands never ties up the page, and a person who opts out
 *    before their message leaves is skipped.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { escapeHtml } from "@/lib/system-templates";
import { mergeFields, sendTestToSelf } from "@/services/marketing.service";
import { USAGE_TIERS, USAGE_WINDOWS, getMemberUsage, usageTier, type UsageTier, type UsageWindow } from "@/services/member-usage.service";

export const ORG_MESSAGE_GROUPS = ["MEMBERS", "CANCELLED", "GUESTS"] as const;
export type OrgMessageGroup = (typeof ORG_MESSAGE_GROUPS)[number];
export type OrgMessageChannel = "EMAIL" | "SMS";

/** Marks the messages of an organization broadcast in the message log. */
export const ORG_BROADCAST_SOURCE = "org.broadcast";
/** Messages the five-minute run delivers each time (see sendDueScheduledMessages). */
export const BROADCAST_BATCH_SIZE = 200;
export const BROADCAST_BATCH_MINUTES = 5;

export type OrgAudienceInput = {
  locationIds: string[];
  groups: OrgMessageGroup[];
  /** Usage groups to keep among current members. */
  tiers: UsageTier[];
  windowDays: UsageWindow;
  includeFrozen: boolean;
  channel: OrgMessageChannel;
  /** People taken off the list by hand. */
  excludeIds?: string[];
};

export type Reach = "OK" | "OPTED_OUT" | "NO_ADDRESS" | "DUPLICATE" | "EXCLUDED";

export type OrgRecipient = {
  id: string;
  name: string;
  email: string;
  phone: string;
  locationId: string;
  group: OrgMessageGroup;
  status: string;
  /** Usage group, for current members. */
  tier: UsageTier | null;
  visits: number | null;
  lastVisitAt: string | null;
  reach: Reach;
};

export type OrgAudience = {
  recipients: OrgRecipient[];
  counts: {
    matched: number;
    willSend: number;
    optedOut: number;
    noAddress: number;
    duplicates: number;
    excluded: number;
    byGroup: Record<OrgMessageGroup, { matched: number; willSend: number }>;
    byLocation: Record<string, { matched: number; willSend: number }>;
    /** Current members in each usage group before the usage filter, so the picker can show sizes. */
    tierSizes: Record<UsageTier, number>;
  };
};

const GROUP_RANK: Record<OrgMessageGroup, number> = { MEMBERS: 0, CANCELLED: 1, GUESTS: 2 };
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const digits = (s: string) => s.replace(/\D/g, "");

/** Clean up whatever the browser sent into a valid filter limited to the locations this admin may message. */
export function normalizeAudienceInput(raw: unknown, allowedLocationIds: string[]): OrgAudienceInput {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const asked = list(r.locationIds);
  const locationIds = asked.length ? asked.filter((id) => allowedLocationIds.includes(id)) : [];
  const groups = list(r.groups).filter((g): g is OrgMessageGroup => (ORG_MESSAGE_GROUPS as readonly string[]).includes(g));
  const tierKeys = USAGE_TIERS.map((t) => t.key) as string[];
  const tiers = list(r.tiers).filter((t): t is UsageTier => tierKeys.includes(t));
  const windowDays = (USAGE_WINDOWS as readonly number[]).includes(Number(r.windowDays)) ? (Number(r.windowDays) as UsageWindow) : 30;
  return {
    locationIds,
    groups,
    tiers,
    windowDays,
    includeFrozen: r.includeFrozen === true,
    channel: r.channel === "SMS" ? "SMS" : "EMAIL",
    excludeIds: list(r.excludeIds).slice(0, 5000),
  };
}

type Candidate = Omit<OrgRecipient, "reach"> & { optIn: boolean };

/** Pure: apply consent, missing addresses, hand removals and one-per-address to the people who matched. */
export function resolveReach(candidates: Candidate[], channel: OrgMessageChannel, excludeIds: string[] = []): OrgRecipient[] {
  const excluded = new Set(excludeIds);
  const seen = new Set<string>();
  // Current members first, so when two records share an address the member keeps the message.
  const ordered = [...candidates].sort((a, b) => GROUP_RANK[a.group] - GROUP_RANK[b.group] || a.name.localeCompare(b.name));
  return ordered.map(({ optIn, ...c }) => {
    const address = channel === "EMAIL" ? c.email.trim().toLowerCase() : digits(c.phone).slice(-10);
    const valid = channel === "EMAIL" ? isEmail(address) : address.length === 10;
    let reach: Reach = "OK";
    if (excluded.has(c.id)) reach = "EXCLUDED";
    else if (!valid) reach = "NO_ADDRESS";
    else if (!optIn) reach = "OPTED_OUT";
    else if (seen.has(address)) reach = "DUPLICATE";
    if (reach === "OK") seen.add(address);
    return { ...c, reach };
  });
}

export async function buildOrgAudience(input: OrgAudienceInput, now = new Date()): Promise<OrgAudience> {
  const prisma = getPrisma();
  const empty = (): Record<UsageTier, number> => ({ NONE: 0, LIGHT: 0, REGULAR: 0, HEAVY: 0 });
  const counts: OrgAudience["counts"] = {
    matched: 0, willSend: 0, optedOut: 0, noAddress: 0, duplicates: 0, excluded: 0,
    byGroup: { MEMBERS: { matched: 0, willSend: 0 }, CANCELLED: { matched: 0, willSend: 0 }, GUESTS: { matched: 0, willSend: 0 } },
    byLocation: Object.fromEntries(input.locationIds.map((id) => [id, { matched: 0, willSend: 0 }])),
    tierSizes: empty(),
  };
  if (input.locationIds.length === 0) return { recipients: [], counts };

  // Usage is always worked out, so the picker can show how many members sit in each group.
  const usage = await getMemberUsage({ locationIds: input.locationIds, windowDays: input.windowDays, includeFrozen: input.includeFrozen, now });
  const usageById = new Map(usage.map((u) => [u.id, u]));
  for (const u of usage) counts.tierSizes[usageTier(u.visits, input.windowDays)]++;

  const wantTier = new Set(input.tiers);
  const memberIds = input.groups.includes("MEMBERS") ? usage.filter((u) => wantTier.has(usageTier(u.visits, input.windowDays))).map((u) => u.id) : [];
  const otherStatuses = [...(input.groups.includes("CANCELLED") ? ["CANCELLED"] : []), ...(input.groups.includes("GUESTS") ? ["VISITOR"] : [])];

  const select = { id: true, firstName: true, lastName: true, email: true, phone: true, status: true, locationId: true, optInEmailMarketing: true, optInSmsMarketing: true } as const;
  const [members, others] = await Promise.all([
    memberIds.length ? prisma.member.findMany({ where: { id: { in: memberIds } }, select }) : Promise.resolve([]),
    otherStatuses.length ? prisma.member.findMany({ where: { locationId: { in: input.locationIds }, status: { in: otherStatuses }, mergedIntoId: null }, select }) : Promise.resolve([]),
  ]);

  const candidates: Candidate[] = [];
  for (const m of [...members, ...others]) {
    if (!m.locationId) continue;
    const group: OrgMessageGroup = m.status === "CANCELLED" ? "CANCELLED" : m.status === "VISITOR" ? "GUESTS" : "MEMBERS";
    const u = group === "MEMBERS" ? usageById.get(m.id) : undefined;
    candidates.push({
      id: m.id,
      name: `${m.firstName ?? ""} ${m.lastName ?? ""}`.trim() || "(no name)",
      email: m.email ?? "",
      phone: m.phone ?? "",
      locationId: m.locationId,
      group,
      status: m.status,
      tier: u ? usageTier(u.visits, input.windowDays) : null,
      visits: u ? u.visits : null,
      lastVisitAt: u?.lastVisitAt ? new Date(u.lastVisitAt).toISOString() : null,
      optIn: input.channel === "EMAIL" ? m.optInEmailMarketing : m.optInSmsMarketing,
    });
  }

  const recipients = resolveReach(candidates, input.channel, input.excludeIds);
  for (const r of recipients) {
    counts.matched++;
    counts.byGroup[r.group].matched++;
    const loc = (counts.byLocation[r.locationId] ??= { matched: 0, willSend: 0 });
    loc.matched++;
    if (r.reach === "OK") {
      counts.willSend++;
      counts.byGroup[r.group].willSend++;
      loc.willSend++;
    } else if (r.reach === "OPTED_OUT") counts.optedOut++;
    else if (r.reach === "NO_ADDRESS") counts.noAddress++;
    else if (r.reach === "DUPLICATE") counts.duplicates++;
    else counts.excluded++;
  }
  return { recipients, counts };
}

/* ───────────────────────────── Message text ───────────────────────────── */

const looksLikeHtml = (s: string) => /<\/?[a-z][^>]*>/i.test(s);

/**
 * Email bodies are HTML. Text typed as plain paragraphs is turned into HTML here (line breaks kept, links
 * made clickable); a body that already contains HTML is left alone. Merge fields pass through untouched.
 */
export function emailTemplateHtml(body: string): string {
  if (looksLikeHtml(body)) return body;
  const linked = escapeHtml(body.trim())
    .replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}">${url}</a>`)
    // The portal address is filled in per person later, so it is not a link yet: make it one.
    .replace(/(^|[\s(])\{\s*portal_url\s*\}/g, (_m, lead: string) => `${lead}<a href="{portal_url}">{portal_url}</a>`);
  return linked
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

const SEND_SELECT = {
  id: true, firstName: true, lastName: true, email: true, phone: true, membershipType: true, referralCode: true, locationId: true, organizationId: true,
  location: { select: { name: true, slug: true, timezone: true } },
} as const;

/** Merge fields filled in for one person: what they would receive. */
export async function renderForMember(opts: { channel: OrgMessageChannel; subject?: string | null; body: string; memberId?: string | null; allowedLocationIds: string[] }) {
  const member = opts.memberId
    ? await getPrisma().member.findFirst({ where: { id: opts.memberId, locationId: { in: opts.allowedLocationIds } }, select: SEND_SELECT })
    : null;
  const sample = member ?? { firstName: "Jordan", lastName: "Sample", email: "jordan@example.com", phone: "", membershipType: "Tin Cup", referralCode: "", location: { name: "Tee24" } };
  const html = opts.channel === "EMAIL";
  return {
    name: member ? `${member.firstName} ${member.lastName}`.trim() : "Jordan Sample (example)",
    subject: opts.subject ? mergeFields(opts.subject, sample) : null,
    body: mergeFields(html ? emailTemplateHtml(opts.body) : opts.body, sample, undefined, { html }),
  };
}

/** Send the message to the admin writing it, and nobody else. */
export async function sendOrgTest(opts: { channel: OrgMessageChannel; subject?: string | null; body: string; sampleMemberId?: string | null; adminEmail: string | null; adminPhone: string | null; organizationId: string | null; allowedLocationIds: string[] }) {
  const sample = opts.sampleMemberId
    ? await getPrisma().member.findFirst({ where: { id: opts.sampleMemberId, locationId: { in: opts.allowedLocationIds } }, select: { id: true } })
    : null;
  return sendTestToSelf({
    channel: opts.channel,
    subject: opts.subject ?? null,
    body: opts.channel === "EMAIL" ? emailTemplateHtml(opts.body) : opts.body,
    adminEmail: opts.adminEmail,
    adminPhone: opts.adminPhone,
    sampleMemberId: sample?.id ?? null,
    organizationId: opts.organizationId,
  });
}

/* ───────────────────────────── Sending ───────────────────────────── */

export type BroadcastResult = { batchAt: string; queued: number; skipped: { optedOut: number; noAddress: number; duplicates: number; excluded: number }; estimateMinutes: number; startsAt: string };

/** Minutes until the last message of a broadcast of `size` has gone out. */
export const estimateMinutes = (size: number) => Math.max(BROADCAST_BATCH_MINUTES, Math.ceil(size / BROADCAST_BATCH_SIZE) * BROADCAST_BATCH_MINUTES);

/**
 * Queue one message per person on the list. The list is rebuilt here from the filter, so what is sent
 * never depends on a list held in the browser.
 */
export async function queueOrgBroadcast(opts: {
  audience: OrgAudienceInput;
  subject?: string | null;
  body: string;
  scheduledFor?: Date | null;
  actorId: string;
  organizationId: string | null;
  /** The number of people the admin saw on screen when they pressed send. */
  expected?: number | null;
  now?: Date;
}): Promise<BroadcastResult> {
  const prisma = getPrisma();
  const now = opts.now ?? new Date();
  const channel = opts.audience.channel;
  const body = opts.body.trim();
  const subject = opts.subject?.trim() || null;
  if (!body) throw new Error("Write a message first.");
  if (channel === "EMAIL" && !subject) throw new Error("An email needs a subject.");

  const { recipients, counts } = await buildOrgAudience(opts.audience, now);
  const ids = recipients.filter((r) => r.reach === "OK").map((r) => r.id);
  if (ids.length === 0) throw new Error("Nobody on this list can be sent this message.");
  // The list is live. If it no longer matches what was on screen, stop rather than send to a different crowd.
  if (opts.expected != null && Math.abs(ids.length - opts.expected) > Math.max(5, Math.round(opts.expected * 0.02))) {
    throw new Error(`The list has changed since you looked at it (it was ${opts.expected} people, it is now ${ids.length}). Check it and send again.`);
  }
  // A second press of the button must not send everything twice.
  const repeat = await prisma.message.findFirst({
    where: { source: ORG_BROADCAST_SOURCE, sentByAdminId: opts.actorId, channel, createdAt: { gte: new Date(now.getTime() - 2 * 60_000) } },
    select: { id: true },
  });
  if (repeat) throw new Error("You sent a broadcast less than two minutes ago. Wait a moment before sending another, so nothing goes out twice.");

  const members = await prisma.member.findMany({ where: { id: { in: ids } }, select: SEND_SELECT });
  const startsAt = opts.scheduledFor && opts.scheduledFor > now ? opts.scheduledFor : now;
  const html = channel === "EMAIL";
  const template = html ? emailTemplateHtml(body) : body;
  // Every message of one broadcast carries the same creation time: that is how its progress is counted later.
  const batchAt = new Date(now.getTime());

  const rows = members.map((m) => ({
    memberId: m.id,
    channel,
    direction: "OUTBOUND",
    status: "QUEUED",
    category: "MARKETING",
    subject: subject ? mergeFields(subject, m) : null,
    body: mergeFields(template, m, undefined, { html }),
    toAddress: html ? m.email : m.phone,
    sentByAdminId: opts.actorId,
    scheduledFor: startsAt,
    locationId: m.locationId,
    source: ORG_BROADCAST_SOURCE,
    createdAt: batchAt,
  }));
  let queued = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const res = await prisma.message.createMany({ data: rows.slice(i, i + 500) });
    queued += res.count;
  }

  const skipped = { optedOut: counts.optedOut, noAddress: counts.noAddress, duplicates: counts.duplicates, excluded: counts.excluded };
  await audit({
    organizationId: opts.organizationId,
    actorId: opts.actorId,
    action: "message.org-broadcast",
    entityType: "Broadcast",
    entityId: `broadcast_${batchAt.getTime()}`,
    after: {
      batchAt: batchAt.toISOString(),
      channel,
      subject,
      snippet: body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160),
      groups: opts.audience.groups,
      tiers: opts.audience.groups.includes("MEMBERS") ? opts.audience.tiers : [],
      windowDays: opts.audience.windowDays,
      includeFrozen: opts.audience.includeFrozen,
      locationIds: opts.audience.locationIds,
      queued,
      skipped,
      scheduledFor: startsAt.toISOString(),
    },
  });

  return { batchAt: batchAt.toISOString(), queued, skipped, estimateMinutes: estimateMinutes(queued), startsAt: startsAt.toISOString() };
}

export type BroadcastSummary = {
  id: string;
  batchAt: string;
  channel: OrgMessageChannel;
  subject: string | null;
  snippet: string;
  groups: OrgMessageGroup[];
  tiers: UsageTier[];
  windowDays: number | null;
  locationIds: string[];
  queued: number;
  scheduledFor: string | null;
  sentBy: string | null;
  /** Where the messages stand now. */
  progress: { sent: number; waiting: number; failed: number; unsubscribed: number };
};

/** The latest organization broadcasts, with how far each has got. */
export async function listOrgBroadcasts(opts: { locationIds: string[]; take?: number }): Promise<BroadcastSummary[]> {
  const prisma = getPrisma();
  const entries = await prisma.auditLog.findMany({ where: { action: "message.org-broadcast" }, orderBy: { createdAt: "desc" }, take: opts.take ?? 15 });
  const allowed = new Set(opts.locationIds);
  type After = Partial<Omit<BroadcastSummary, "id" | "sentBy" | "progress">>;
  const visible = entries.filter((e) => {
    const a = (e.after ?? {}) as After;
    return typeof a.batchAt === "string" && (a.locationIds ?? []).every((id) => allowed.has(id));
  });
  if (visible.length === 0) return [];

  const actorIds = [...new Set(visible.map((e) => e.actorId).filter((x): x is string => !!x))];
  const [admins, statusRows] = await Promise.all([
    actorIds.length ? prisma.admin.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    prisma.message.groupBy({
      by: ["createdAt", "status"],
      _count: { _all: true },
      where: { source: ORG_BROADCAST_SOURCE, createdAt: { in: visible.map((e) => new Date(((e.after ?? {}) as After).batchAt as string)) } },
    }),
  ]);
  const adminName = new Map(admins.map((a) => [a.id, a.name]));

  return visible.map((e) => {
    const a = (e.after ?? {}) as After;
    const progress = { sent: 0, waiting: 0, failed: 0, unsubscribed: 0 };
    for (const s of statusRows) {
      if (s.createdAt.toISOString() !== a.batchAt) continue;
      if (s.status === "QUEUED") progress.waiting += s._count._all;
      else if (s.status === "FAILED" || s.status === "BOUNCED") progress.failed += s._count._all;
      else if (s.status === "UNSUBSCRIBED") progress.unsubscribed += s._count._all;
      else progress.sent += s._count._all;
    }
    return {
      id: e.id,
      batchAt: a.batchAt as string,
      channel: a.channel === "SMS" ? "SMS" : "EMAIL",
      subject: a.subject ?? null,
      snippet: a.snippet ?? "",
      groups: a.groups ?? [],
      tiers: a.tiers ?? [],
      windowDays: a.windowDays ?? null,
      locationIds: a.locationIds ?? [],
      queued: a.queued ?? 0,
      scheduledFor: a.scheduledFor ?? null,
      sentBy: e.actorId ? adminName.get(e.actorId) ?? null : null,
      progress,
    };
  });
}

/** Stop a broadcast: messages that have not gone out yet are removed from the queue. */
export async function cancelOrgBroadcast(opts: { batchAt: string; actorId: string; organizationId: string | null }): Promise<number> {
  const at = new Date(opts.batchAt);
  if (Number.isNaN(at.getTime())) throw new Error("Unknown broadcast.");
  const res = await getPrisma().message.updateMany({
    where: { source: ORG_BROADCAST_SOURCE, createdAt: at, status: "QUEUED" },
    data: { status: "FAILED", providerError: "Stopped by an admin before sending", scheduledFor: null },
  });
  await audit({ organizationId: opts.organizationId, actorId: opts.actorId, action: "message.org-broadcast-stop", entityType: "Broadcast", entityId: `broadcast_${at.getTime()}`, after: { stopped: res.count } });
  return res.count;
}
