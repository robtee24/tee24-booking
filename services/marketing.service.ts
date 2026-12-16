/**
 * Marketing service — audience builder, bulk send, scheduled sends, message
 * templates, and org-level marketing settings.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { deliverEmail, deliverMemberMessage, deliverSms, isQuietHours, nextQuietHoursEnd, previewMemberChannels, type DeliverResult } from "@/lib/notify";
import type { EmailAttachment } from "@/lib/sendEmail";
import { escapeHtml, renderSystemTemplate } from "@/lib/system-templates";
import { buildMemberVars } from "./system-messages.service";
import { ALL_LEAD_STAGES, type LeadStage } from "@/lib/chart-data";
import { isSafeOutboundUrl } from "@/lib/outbound-url";
import { unsubscribeUrl } from "@/lib/unsubscribe-link";
import { isQuoOutOfCredits } from "@/lib/sms-errors";

export type AudienceFilter = {
  locationId?: string;
  organizationId?: string;
  status?: string[]; // ACTIVE, VISITOR, FROZEN, CANCELLED
  membershipPlanIds?: string[];
  tagIds?: string[];
  ageMin?: number;
  ageMax?: number;
  joinedAfter?: Date;
  joinedBefore?: Date;
  /** Only members who haven't visited in N days (at-risk) */
  inactiveDays?: number;
  /** Only members visited within N days */
  visitedWithinDays?: number;
  /** Only members with churn risk score >= threshold */
  churnRiskMin?: number;
  homeLocationId?: string;
  signupSource?: string;
  /** Explicit member ids (e.g. from a profile page "message" action) */
  memberIds?: string[];
  /** Channel filter — only members opted in for this channel */
  channel: "EMAIL" | "SMS" | "PUSH";
};

/**
 * Compute an audience based on the filter. Returns matching member ids.
 *
 * Always respects per-channel opt-in.
 */
export async function computeAudience(filter: AudienceFilter): Promise<string[]> {
  const prisma = getPrisma();

  const where: any = {};
  if (filter.locationId) where.locationId = filter.locationId;
  if (filter.organizationId) where.organizationId = filter.organizationId;
  if (filter.memberIds?.length) where.id = { in: filter.memberIds };
  if (filter.status?.length) where.status = { in: filter.status };
  if (filter.tagIds?.length) where.memberTags = { some: { tagId: { in: filter.tagIds } } };
  if (filter.homeLocationId) where.homeLocationId = filter.homeLocationId;
  if (filter.signupSource) where.source = filter.signupSource;
  if (filter.joinedAfter || filter.joinedBefore) {
    where.joinDate = {};
    if (filter.joinedAfter) where.joinDate.gte = filter.joinedAfter;
    if (filter.joinedBefore) where.joinDate.lte = filter.joinedBefore;
  }
  where.mergedIntoId = null;

  // Channel opt-in
  if (filter.channel === "EMAIL") where.optInEmailMarketing = true;
  if (filter.channel === "SMS") where.optInSmsMarketing = true;
  // PUSH = app push with SMS fallback: anyone with the app + notifications on,
  // or anyone who has opted in to texts.
  if (filter.channel === "PUSH") {
    where.OR = [{ devices: { some: { revokedAt: null, pushEnabled: true, pushToken: { not: null } } } }, { optInSmsMarketing: true }];
  }

  // Age range — derive DOB cutoffs
  if (filter.ageMin != null || filter.ageMax != null) {
    const now = new Date();
    where.dob = {};
    if (filter.ageMin != null) {
      const upper = new Date(now.getFullYear() - filter.ageMin, now.getMonth(), now.getDate());
      where.dob.lte = upper;
    }
    if (filter.ageMax != null) {
      const lower = new Date(now.getFullYear() - filter.ageMax - 1, now.getMonth(), now.getDate());
      where.dob.gte = lower;
    }
  }

  // Membership plan
  if (filter.membershipPlanIds?.length) {
    where.membershipSubscriptions = {
      some: { planId: { in: filter.membershipPlanIds }, status: { in: ["ACTIVE", "FROZEN", "CANCEL_SCHEDULED"] } },
    };
  }

  const select: any = { id: true };
  if (filter.inactiveDays || filter.visitedWithinDays) {
    select.visits = { orderBy: { enteredAt: "desc" }, take: 1, select: { enteredAt: true } };
  }
  if (filter.churnRiskMin != null) {
    select.churnRiskScores = { orderBy: { computedAt: "desc" }, take: 1, select: { score: true } };
  }
  const candidates: any[] = await (prisma.member.findMany({ where, select }) as any);

  const now = Date.now();
  return candidates
    .filter((m: any) => {
      if (filter.inactiveDays != null) {
        const last = m.visits?.[0]?.enteredAt;
        if (!last) return true;
        const days = (now - last.getTime()) / 86_400_000;
        if (days < filter.inactiveDays) return false;
      }
      if (filter.visitedWithinDays != null) {
        const last = m.visits?.[0]?.enteredAt;
        if (!last) return false;
        const days = (now - last.getTime()) / 86_400_000;
        if (days > filter.visitedWithinDays) return false;
      }
      if (filter.churnRiskMin != null) {
        const score = m.churnRiskScores?.[0]?.score ?? 0;
        if (score < filter.churnRiskMin) return false;
      }
      return true;
    })
    .map((m: any) => m.id as string);
}

/** How a PUSH-channel audience would split between app push and SMS. */
export async function audienceChannelPreview(memberIds: string[]) {
  return previewMemberChannels(memberIds);
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export async function applyTemplate(opts: {
  templateId: string;
  member: any; // hydrated member with relations needed for merge
}): Promise<{ subject: string | null; body: string }> {
  const prisma = getPrisma();
  const tpl = await prisma.messageTemplate.findUnique({ where: { id: opts.templateId } });
  if (!tpl) throw new Error("Template not found");

  const merged = mergeFields(tpl.body, opts.member);
  const subject = tpl.subject ? mergeFields(tpl.subject, opts.member) : null;
  return { subject, body: merged };
}

/**
 * Merge fields: supports `{{path.to.value}}` lookups on the member object
 * (legacy) and the `{first_name}` / `{{firstName}}` system-style vars.
 */
export function mergeFields(template: string, member: any, extra?: Record<string, unknown>, opts?: { html?: boolean }): string {
  if (!template) return "";
  const pathPass = template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, path: string) => {
    if (!path.includes(".")) return m; // leave single-key tokens for the var pass
    const parts = path.split(".");
    let cur: any = member;
    for (const p of parts) {
      if (cur == null) return "";
      cur = cur[p];
    }
    const s = cur == null ? "" : String(cur);
    return opts?.html ? escapeHtml(s) : s;
  });
  const vars = buildMemberVars(
    {
      id: member?.id ?? "",
      firstName: member?.firstName ?? "",
      lastName: member?.lastName ?? "",
      email: member?.email ?? "",
      phone: member?.phone ?? "",
      membershipType: member?.membershipType ?? null,
      referralCode: member?.referralCode ?? null,
      location: member?.location ?? null,
    },
    extra,
  );
  return renderSystemTemplate(pathPass, vars, opts);
}

export const MARKETING_MERGE_FIELDS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "plan_name",
  "location_name",
  "portal_url",
  "referral_code",
] as const;

export type TemplateInput = {
  organizationId?: string | null;
  name: string;
  channel: "EMAIL" | "SMS";
  category?: "MARKETING" | "TRANSACTIONAL";
  subject?: string | null;
  body: string;
  active?: boolean;
};

export async function listMarketingTemplates(organizationId: string | null) {
  return getPrisma().messageTemplate.findMany({
    where: {
      category: { not: "SYSTEM" },
      OR: [{ organizationId }, { organizationId: null }],
    },
    orderBy: [{ active: "desc" }, { channel: "asc" }, { name: "asc" }],
  });
}

export async function createTemplate(input: TemplateInput, actorId?: string) {
  const row = await getPrisma().messageTemplate.create({
    data: {
      organizationId: input.organizationId ?? null,
      name: input.name.trim(),
      channel: input.channel,
      category: input.category ?? "MARKETING",
      subject: input.channel === "EMAIL" ? input.subject ?? null : null,
      body: input.body,
      active: input.active ?? true,
    },
  });
  void audit({ actorId, action: "settings.update", entityType: "MessageTemplate", entityId: row.id, after: row });
  return row;
}

export async function updateTemplate(id: string, patch: Partial<TemplateInput>, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.messageTemplate.findUnique({ where: { id } });
  if (!before) throw new Error("Template not found");
  if (before.category === "SYSTEM") throw new Error("Use the Communications settings page to edit system templates");
  const row = await prisma.messageTemplate.update({
    where: { id },
    data: {
      name: patch.name?.trim(),
      channel: patch.channel,
      category: patch.category,
      subject: patch.subject === undefined ? undefined : patch.subject,
      body: patch.body,
      active: patch.active,
    },
  });
  void audit({ actorId, action: "settings.update", entityType: "MessageTemplate", entityId: id, before, after: row });
  return row;
}

export async function deleteTemplate(id: string, actorId?: string) {
  const prisma = getPrisma();
  const before = await prisma.messageTemplate.findUnique({ where: { id } });
  if (!before) return;
  if (before.category === "SYSTEM") throw new Error("System templates cannot be deleted — turn them off instead");
  await prisma.messageTemplate.delete({ where: { id } });
  void audit({ actorId, action: "settings.update", entityType: "MessageTemplate", entityId: id, before, metadata: { deleted: true } });
}

export async function duplicateTemplate(id: string, actorId?: string) {
  const prisma = getPrisma();
  const src = await prisma.messageTemplate.findUnique({ where: { id } });
  if (!src) throw new Error("Template not found");
  return createTemplate(
    {
      organizationId: src.organizationId,
      name: `${src.name} (copy)`,
      channel: src.channel as "EMAIL" | "SMS",
      category: src.category === "SYSTEM" ? "MARKETING" : (src.category as "MARKETING" | "TRANSACTIONAL"),
      subject: src.subject,
      body: src.body,
      active: src.active,
    },
    actorId,
  );
}

// ---------------------------------------------------------------------------
// Bulk send
// ---------------------------------------------------------------------------

/** Outbound channels. PUSH = app push, falling back to SMS for members without the app. */
export type SendChannel = "EMAIL" | "SMS" | "PUSH";

export type SendBulkInput = {
  audience: AudienceFilter;
  channel: SendChannel;
  templateId?: string;
  subject?: string;
  body?: string;
  /** Email attachments by URL */
  attachmentUrls?: string[];
  scheduledFor?: Date;
  actorId?: string;
  organizationId?: string | null;
  /** Save the message as a reusable template too */
  saveAsTemplateName?: string;
};

const MEMBER_SEND_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  membershipType: true,
  referralCode: true,
  locationId: true,
  organizationId: true,
  location: { select: { name: true, slug: true, timezone: true } },
} as const;

function attachmentsFromUrls(urls?: string[]): EmailAttachment[] | undefined {
  if (!urls?.length) return undefined;
  return urls
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u) && isSafeOutboundUrl(u))
    .map((u) => ({ filename: decodeURIComponent(u.split("/").pop()?.split("?")[0] || "attachment"), path: u }));
}

/** How long a "send now" may keep sending while the browser waits; the rest of a long list is queued. */
const BULK_INLINE_BUDGET_MS = 45_000;

export async function sendBulk(input: SendBulkInput) {
  const prisma = getPrisma();
  const memberIds = await computeAudience({ ...input.audience, channel: input.channel });

  if (input.saveAsTemplateName && input.body) {
    await createTemplate(
      { organizationId: input.organizationId ?? null, name: input.saveAsTemplateName, channel: input.channel === "EMAIL" ? "EMAIL" : "SMS", subject: input.subject, body: input.body },
      input.actorId,
    ).catch((e) => console.warn("[marketing] save-as-template failed", e));
  }

  // Hydrate members with the fields needed for merge
  const membersRaw = await prisma.member.findMany({ where: { id: { in: memberIds } }, select: MEMBER_SEND_SELECT });

  // Duplicate-recipient removal (same email / phone → send once)
  const seen = new Set<string>();
  const members = membersRaw.filter((m) => {
    // PUSH recipients are keyed by member (a member may have the app but no phone on file).
    const addr = input.channel === "PUSH" ? m.phone?.trim().toLowerCase() || `member:${m.id}` : (input.channel === "EMAIL" ? m.email : m.phone)?.trim().toLowerCase();
    if (!addr) return false;
    if (seen.has(addr)) return false;
    seen.add(addr);
    return true;
  });
  const deduped = membersRaw.length - members.length;

  const attachments = input.channel === "EMAIL" ? attachmentsFromUrls(input.attachmentUrls) : undefined;
  let tpl: { subject: string | null; body: string } | null = null;
  if (input.templateId) {
    const t = await prisma.messageTemplate.findUnique({ where: { id: input.templateId } });
    if (!t) throw new Error("Template not found");
    tpl = { subject: t.subject, body: t.body };
  }

  let sent = 0;
  let failed = 0;
  let queued = 0;
  let viaPush = 0;
  let viaSms = 0;
  const now = new Date();
  const isScheduled = !!input.scheduledFor && input.scheduledFor > now;
  const startedAt = Date.now();
  let textsBlocked = false;

  for (const m of members) {
    try {
      const rawSubject = tpl ? tpl.subject : input.subject ?? null;
      const rawBody = tpl ? tpl.body : input.body ?? "";
      const html = input.channel === "EMAIL";
      const subject = rawSubject ? mergeFields(rawSubject, m) : null;
      const body = mergeFields(rawBody, m, undefined, { html });
      const to = input.channel === "EMAIL" ? m.email : m.phone;

      // Quiet hours for marketing texts/pushes: queue to next morning instead of sending.
      let scheduledFor = isScheduled ? input.scheduledFor! : null;
      if (!scheduledFor && input.channel !== "EMAIL" && isQuietHours(now, m.location?.timezone)) {
        scheduledFor = nextQuietHoursEnd(now, m.location?.timezone);
      }
      // A long list cannot all be sent while the browser waits: past the budget, the rest is queued and goes out
      // on the five-minute run instead of being cut off part-way. The same when Quo has just refused a text for lack of credits.
      if (!scheduledFor && (Date.now() - startedAt > BULK_INLINE_BUDGET_MS || (textsBlocked && input.channel !== "EMAIL"))) scheduledFor = now;

      const msg = await prisma.message.create({
        data: {
          memberId: m.id,
          channel: input.channel,
          direction: "OUTBOUND",
          status: "QUEUED",
          category: "MARKETING",
          subject,
          body: attachments?.length ? `${body}\n<!--attachments:${JSON.stringify(input.attachmentUrls)}-->` : body,
          toAddress: to,
          templateId: input.templateId ?? null,
          sentByAdminId: input.actorId ?? null,
          scheduledFor,
        },
      });

      if (scheduledFor) {
        queued++;
        continue; // picked up by sendDueScheduledMessages()
      }

      let res: DeliverResult;
      let channelPatch: { channel?: string; toAddress?: string | null } = {};
      if (input.channel === "EMAIL") {
        res = await deliverEmail({ to, subject: subject ?? "", html: body, category: "MARKETING", organizationId: m.organizationId, attachments, ledger: false });
      } else if (input.channel === "PUSH") {
        const r = await deliverMemberMessage({ memberId: m.id, phone: m.phone, text: body, title: subject, category: "MARKETING", organizationId: m.organizationId, timeZone: m.location?.timezone, ledger: false });
        res = r;
        channelPatch = r.channel === "SMS" ? { channel: "SMS" } : { toAddress: "app" };
        if (r.channel === "PUSH") viaPush++;
        else if (r.channel === "SMS") viaSms++;
      } else {
        res = await deliverSms({ to, text: body, category: "MARKETING", organizationId: m.organizationId, timeZone: m.location?.timezone, ledger: false });
      }

      if (res.deferredUntil) {
        await prisma.message.update({ where: { id: msg.id }, data: { ...channelPatch, scheduledFor: res.deferredUntil } });
        queued++;
        continue;
      }
      // Refused for a reason that passes (out of credits, or sending too fast): keep it queued to be tried again, not failed.
      const outOfCredits = !res.ok && input.channel !== "EMAIL" && isQuoOutOfCredits(res.error);
      if (outOfCredits || (!res.ok && isRateLimitError(res.error))) {
        await prisma.message.update({ where: { id: msg.id }, data: { ...channelPatch, scheduledFor: new Date(Date.now() + (outOfCredits ? NO_CREDIT_RETRY_MS : 60_000)), providerError: res.error ?? null } });
        if (outOfCredits) textsBlocked = true;
        queued++;
        continue;
      }
      await prisma.message.update({
        where: { id: msg.id },
        data: { ...channelPatch, status: res.ok ? "SENT" : "FAILED", providerId: res.providerId ?? null, providerError: res.ok ? null : res.error ?? null },
      });
      if (res.ok) sent++;
      else failed++;
    } catch (err) {
      failed++;
      console.error("[marketing] send failed for", m.id, err);
    }
  }

  void audit({
    organizationId: input.organizationId ?? null,
    actorId: input.actorId,
    action: "message.bulk-send",
    entityType: "Audience",
    entityId: `bulk_${Date.now()}`,
    after: { audienceSize: memberIds.length, sent, failed, queued, deduped, viaPush, viaSms, channel: input.channel, scheduledFor: input.scheduledFor ?? null },
  });

  return { audienceSize: memberIds.length, sent, failed, queued, deduped, viaPush, viaSms };
}

/**
 * Preview-send to the signed-in admin only. Renders with the first member of
 * the audience (or sample data) so merge fields look real.
 */
export async function sendTestToSelf(input: {
  channel: SendChannel;
  subject?: string | null;
  body: string;
  templateId?: string;
  attachmentUrls?: string[];
  adminEmail?: string | null;
  adminPhone?: string | null;
  sampleMemberId?: string | null;
  organizationId?: string | null;
}) {
  const prisma = getPrisma();
  let subject = input.subject ?? null;
  let body = input.body;
  if (input.templateId) {
    const t = await prisma.messageTemplate.findUnique({ where: { id: input.templateId } });
    if (t) {
      subject = t.subject;
      body = t.body;
    }
  }
  const sample = input.sampleMemberId
    ? await prisma.member.findUnique({ where: { id: input.sampleMemberId }, select: MEMBER_SEND_SELECT })
    : null;
  const member = sample ?? { firstName: "Jordan", lastName: "Sample", email: input.adminEmail ?? "", phone: input.adminPhone ?? "", membershipType: "Unlimited Monthly", location: { name: "Tee24" } };
  const renderedSubject = subject ? `[TEST] ${mergeFields(subject, member)}` : "[TEST]";
  const rendered = mergeFields(body, member, undefined, { html: input.channel === "EMAIL" });

  if (input.channel === "EMAIL") {
    if (!input.adminEmail) return { ok: false, error: "Your admin profile has no email address" };
    const res = await deliverEmail({
      to: input.adminEmail,
      subject: renderedSubject,
      html: rendered,
      category: "MARKETING",
      organizationId: input.organizationId,
      attachments: attachmentsFromUrls(input.attachmentUrls),
      force: true,
      ledger: false,
    });
    return { ok: res.ok, error: res.error, to: input.adminEmail, dryRun: res.dryRun };
  }
  if (!input.adminPhone) return { ok: false, error: "Your admin profile has no phone number" };
  if (input.channel === "PUSH") {
    // Push to the admin's own member record (matched by phone) when they have the app; text otherwise.
    const res = await deliverMemberMessage({ phone: input.adminPhone, text: `[TEST] ${rendered}`, title: subject ? mergeFields(subject, member) : null, category: "MARKETING", organizationId: input.organizationId, force: true, ledger: false });
    return { ok: res.ok, error: res.error, to: res.channel === "PUSH" ? "your app" : input.adminPhone, dryRun: res.dryRun, channel: res.channel };
  }
  const res = await deliverSms({ to: input.adminPhone, text: `[TEST] ${rendered}`, category: "MARKETING", organizationId: input.organizationId, force: true, ledger: false });
  return { ok: res.ok, error: res.error, to: input.adminPhone, dryRun: res.dryRun };
}

/** Shortest gap between two queued emails (under two a second). */
const EMAIL_GAP_MS = 550;
/** How long one run may keep sending. The cron route is cut off at 300 seconds. */
const RUN_BUDGET_MS = 240_000;

/** True when a provider refused a send because too many were made at once, not because of the message. */
export function isRateLimitError(error: string | null | undefined): boolean {
  return !!error && /rate.?limit|too many requests|\b429\b/i.test(error);
}

/** How long one sender holds a message while it is being sent, so a second sender running at the same time leaves it alone. */
const SEND_LEASE_MS = 10 * 60_000;
/** While Quo has no credits: how often a held text is tried again, and how long it is held before it is given up on. */
const NO_CREDIT_RETRY_MS = 15 * 60_000;
const NO_CREDIT_HOLD_MS = 24 * 3_600_000;

type QueueChannel = "EMAIL" | "SMS" | "PUSH";

/**
 * Cron: deliver QUEUED outbound messages whose scheduledFor has passed.
 * Runs every 5 minutes, and once straight after a mass message is queued. Returns the number of messages processed.
 *
 * `budgetMs` is how long this run may keep sending; whatever is left goes out on the next run.
 */
export async function sendDueScheduledMessages(now = new Date(), opts: { budgetMs?: number } = {}): Promise<number> {
  const deadline = Date.now() + (opts.budgetMs ?? RUN_BUDGET_MS);
  const first = await sendDueBatch(now, deadline, ["EMAIL", "SMS", "PUSH"]);
  if (!first.textsBlocked) return first.processed;
  // Texts are being refused for lack of credits. Emails do not go through Quo, so do not leave them stuck behind the texts.
  const emails = await sendDueBatch(now, deadline, ["EMAIL"]);
  return first.processed + emails.processed;
}

async function sendDueBatch(now: Date, deadline: number, channels: QueueChannel[]): Promise<{ processed: number; textsBlocked: boolean }> {
  const prisma = getPrisma();
  const due = await prisma.message.findMany({
    where: { status: "QUEUED", direction: "OUTBOUND", scheduledFor: { lte: now }, channel: { in: channels } },
    orderBy: { scheduledFor: "asc" },
    take: 200,
    include: { member: { select: { id: true, organizationId: true, optInEmailMarketing: true, optInSmsMarketing: true, location: { select: { timezone: true } } } } },
  });

  let processed = 0;
  let lastEmailAt = 0;
  let textsBlocked = false;
  for (const m of due) {
    // Leave time to finish cleanly before the run is cut off; whatever is left goes out on the next run.
    if (Date.now() > deadline) break;
    // Quo has just refused a text for lack of credits: leave the other texts queued rather than have each one refused.
    if (textsBlocked && m.channel !== "EMAIL") continue;
    try {
      // Claim it. Two senders can be running at once (the five-minute run, and the run started when a mass
      // message is queued); only the one whose claim lands sends the message, so nobody is sent it twice.
      const claim = await prisma.message.updateMany({
        where: { id: m.id, status: "QUEUED", scheduledFor: m.scheduledFor },
        data: { scheduledFor: new Date(Date.now() + SEND_LEASE_MS) },
      });
      if (claim.count !== 1) continue;

      const category = (m.category as "MARKETING" | "SYSTEM" | "TRANSACTIONAL") ?? "MARKETING";
      // Opt-out may have changed since scheduling — re-check for marketing.
      if (category === "MARKETING" && m.member) {
        const optedIn = m.channel === "EMAIL" ? m.member.optInEmailMarketing : m.member.optInSmsMarketing;
        if (!optedIn) {
          await prisma.message.update({ where: { id: m.id }, data: { status: "UNSUBSCRIBED", scheduledFor: null } });
          processed++;
          continue;
        }
      }
      const to = m.toAddress ?? "";
      let body = m.body;
      let attachments: EmailAttachment[] | undefined;
      const am = body.match(/<!--attachments:(\[.*?\])-->/);
      if (am) {
        try {
          attachments = attachmentsFromUrls(JSON.parse(am[1]));
        } catch {}
        body = body.replace(am[0], "").trim();
      }
      const orgId = m.member?.organizationId ?? null;
      let res: DeliverResult;
      let channelPatch: { channel?: string; toAddress?: string | null } = {};
      if (m.channel === "EMAIL") {
        // A long list is paced so it stays under the email provider's requests-per-second limit.
        const wait = lastEmailAt + EMAIL_GAP_MS - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        res = await deliverEmail({ to, subject: m.subject ?? "", html: body, category, organizationId: orgId, attachments, ledger: false, unsubscribeUrl: category === "MARKETING" && m.member ? unsubscribeUrl(m.member.id) : null });
        lastEmailAt = Date.now();
      } else if (m.member) {
        // Text-type message to a known member: push if they have the app now, else SMS.
        const r = await deliverMemberMessage({ memberId: m.member.id, phone: to === "app" ? null : to, title: m.subject, text: body, category, organizationId: orgId, timeZone: m.member.location?.timezone, ledger: false });
        res = r;
        if (r.channel && r.channel !== m.channel) channelPatch = { channel: r.channel, toAddress: r.channel === "PUSH" ? "app" : to };
      } else {
        res = await deliverSms({ to, text: body, category, organizationId: orgId, ledger: false });
      }

      if (res.deferredUntil) {
        await prisma.message.update({ where: { id: m.id }, data: { ...channelPatch, scheduledFor: res.deferredUntil } });
      } else if (res.skipped === "org-disabled") {
        // Leave queued; will retry when org re-enables the channel. Push out 1h to avoid hot loop.
        await prisma.message.update({ where: { id: m.id }, data: { scheduledFor: new Date(now.getTime() + 3_600_000), providerError: res.error ?? null } });
      } else if (!res.ok && isRateLimitError(res.error)) {
        // The provider asked us to slow down: keep it queued and try again on the next run instead of failing it.
        await prisma.message.update({ where: { id: m.id }, data: { ...channelPatch, scheduledFor: new Date(Date.now() + 60_000), providerError: res.error ?? null } });
      } else if (!res.ok && m.channel !== "EMAIL" && isQuoOutOfCredits(res.error) && now.getTime() - m.createdAt.getTime() < NO_CREDIT_HOLD_MS) {
        // Quo is out of credits. Failing the message here would lose it for good; hold it and try again shortly,
        // so the rest of a mass text goes out by itself once credits are added. (The team is alerted where the text is refused.)
        await prisma.message.update({ where: { id: m.id }, data: { ...channelPatch, scheduledFor: new Date(Date.now() + NO_CREDIT_RETRY_MS), providerError: res.error ?? null } });
        textsBlocked = true;
        continue;
      } else {
        await prisma.message.update({
          where: { id: m.id },
          data: { ...channelPatch, status: res.ok ? "SENT" : "FAILED", providerId: res.providerId ?? null, providerError: res.ok ? null : res.error ?? null, scheduledFor: null },
        });
      }
      processed++;
    } catch (err) {
      console.error("[marketing] scheduled send failed", m.id, err);
      await prisma.message.update({ where: { id: m.id }, data: { status: "FAILED", providerError: (err instanceof Error ? err.message : String(err)) } }).catch(() => {});
    }
  }
  return { processed, textsBlocked };
}

/** Message history for a location, per channel, with open/click stats. */
export async function messageHistory(opts: { locationId: string; channel?: SendChannel; category?: string; take?: number }) {
  const prisma = getPrisma();
  const where: any = { member: { locationId: opts.locationId }, direction: "OUTBOUND" };
  if (opts.channel) where.channel = opts.channel;
  if (opts.category) where.category = opts.category;
  return prisma.message.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: opts.take ?? 100,
    include: { member: { select: { id: true, firstName: true, lastName: true } } },
  });
}

// ---------------------------------------------------------------------------
// Org-level marketing settings
//
// Schema is frozen, so settings live as a JSON blob in a MessageTemplate row
// (eventKey "org.marketing-settings", channel "SYSTEM", category "SYSTEM",
// active false). Wrapped here so it can move to a real column later.
// ---------------------------------------------------------------------------

export const DEFAULT_ACQUISITION_SOURCES = [
  "Search engine",
  "Google Maps",
  "Referral",
  "Social media",
  "Online ad",
  "Offline ad",
  "Walk-by",
  "Website",
  "Event",
  "Other",
];

export type MarketingSettings = {
  referral: {
    /** PAYMENT (PayPal payout) or CREDIT (account credit) */
    rewardKind: "PAYMENT" | "CREDIT";
    rewardCents: number;
    /** Auto-approve payouts at month end (otherwise require manual approval) */
    autoApprove: boolean;
    /** Referred member must stay active this many days before reward accrues */
    holdDays: number;
    enabled: boolean;
  };
  sources: string[];
  leadStageLabels: Record<LeadStage, string>;
  quietHours: { enabled: boolean; start: number; end: number };
  complianceText: string;
};

export const DEFAULT_MARKETING_SETTINGS: MarketingSettings = {
  referral: { rewardKind: "CREDIT", rewardCents: 2500, autoApprove: false, holdDays: 30, enabled: true },
  sources: DEFAULT_ACQUISITION_SOURCES,
  leadStageLabels: { NEW: "New", CONTACTED: "Contacted", BOOKED: "Booked", TRIAL: "Trial", CONVERTED: "Converted", LOST: "Lost", ARCHIVED: "Archived", SPAM: "Spam" },
  quietHours: { enabled: true, start: 21, end: 9 },
  complianceText:
    "Marketing SMS is only sent to members who opted in. Reply STOP to opt out, START to re-subscribe. No marketing texts between 9pm and 9am local time.",
};

const SETTINGS_KEY = "org.marketing-settings";

export async function getMarketingSettings(organizationId: string | null): Promise<MarketingSettings> {
  const row = await getPrisma().messageTemplate.findFirst({
    where: { organizationId: organizationId ?? null, eventKey: SETTINGS_KEY, channel: "SYSTEM" },
  });
  if (!row) return DEFAULT_MARKETING_SETTINGS;
  try {
    const parsed = JSON.parse(row.body) as Partial<MarketingSettings>;
    return {
      referral: { ...DEFAULT_MARKETING_SETTINGS.referral, ...(parsed.referral ?? {}) },
      sources: Array.isArray(parsed.sources) && parsed.sources.length ? parsed.sources : DEFAULT_MARKETING_SETTINGS.sources,
      leadStageLabels: { ...DEFAULT_MARKETING_SETTINGS.leadStageLabels, ...(parsed.leadStageLabels ?? {}) },
      quietHours: { ...DEFAULT_MARKETING_SETTINGS.quietHours, ...(parsed.quietHours ?? {}) },
      complianceText: parsed.complianceText ?? DEFAULT_MARKETING_SETTINGS.complianceText,
    };
  } catch {
    return DEFAULT_MARKETING_SETTINGS;
  }
}

export async function saveMarketingSettings(organizationId: string | null, patch: Partial<MarketingSettings>, actorId?: string) {
  const prisma = getPrisma();
  const current = await getMarketingSettings(organizationId);
  const next: MarketingSettings = {
    referral: { ...current.referral, ...(patch.referral ?? {}) },
    sources: patch.sources ? patch.sources.map((s) => s.trim()).filter(Boolean) : current.sources,
    leadStageLabels: { ...current.leadStageLabels, ...(patch.leadStageLabels ?? {}) },
    quietHours: { ...current.quietHours, ...(patch.quietHours ?? {}) },
    complianceText: patch.complianceText ?? current.complianceText,
  };
  for (const s of ALL_LEAD_STAGES) if (!next.leadStageLabels[s]) next.leadStageLabels[s] = DEFAULT_MARKETING_SETTINGS.leadStageLabels[s];

  const existing = await prisma.messageTemplate.findFirst({
    where: { organizationId: organizationId ?? null, eventKey: SETTINGS_KEY, channel: "SYSTEM" },
  });
  const body = JSON.stringify(next);
  if (existing) await prisma.messageTemplate.update({ where: { id: existing.id }, data: { body } });
  else
    await prisma.messageTemplate.create({
      data: { organizationId: organizationId ?? null, name: "Marketing settings (internal)", channel: "SYSTEM", category: "SYSTEM", eventKey: SETTINGS_KEY, body, active: false },
    });
  void audit({ organizationId, actorId, action: "settings.update", entityType: "MarketingSettings", entityId: SETTINGS_KEY, before: current, after: next });
  return next;
}
