/**
 * Adding a family member with only their mobile number (admin → member → Family → Add by phone).
 *
 * A team member picks the account holder's family plan and types the family
 * member's mobile number. That creates a pending member record with nothing
 * but the number on it, a pending family membership billed to the account
 * holder (services/family-addon.service.ts), and a text to the family member
 * with a link to the clubhouse.
 *
 * The family member signs in with that number (the usual texted code) and is
 * taken straight to "Finish setting up": name, email, date of birth, photo,
 * waiver. Finishing bills the account holder for the rest of the period they
 * are in, exactly as "Add a family member" in the clubhouse does, and that
 * payment starts the membership and door access. Nobody is billed for someone
 * who never finishes.
 */
import type { MembershipPlan, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { emitMemberEvent } from "@/lib/events";
import { toE164 } from "@/lib/phone";
import { memberUrl } from "@/lib/public-url";
import { isPlaceholderEmail, placeholderEmail, PLACEHOLDER_FIRST_NAME, PLACEHOLDER_LAST_NAME } from "@/lib/placeholder-email";
import { familyAddonFor, familyLineLabel, familyMemberCents, isRecurringMembership } from "@/lib/membership-pricing";
import { createMember } from "@/services/member.service";
import { saveMemberPhoto } from "@/services/member-photo.service";
import { signDocument } from "@/services/document.service";
import { addFamilyMember as linkFamilyMember, createFamily, type FamilyRole } from "@/services/family.service";
import { billFamilyAddonForRestOfPeriod, countFamilySubs, FamilyAddonError, memberRequirementsFor, parseFamilyMemberInput } from "@/services/family-addon.service";
import { cadenceLabel, normalizeCadence } from "@/services/recurring-billing.service";
import { sendSystemMessage } from "@/services/system-messages.service";

/** A problem the person can fix. The message is shown as written. */
export class FamilyInviteError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "FamilyInviteError";
  }
}

const RELATIONSHIPS: FamilyRole[] = ["SPOUSE", "CHILD", "PARENT", "GUARDIAN", "OTHER"];
/** A membership of their own that is in force or on its way to being. */
const LIVE = ["ACTIVE", "PENDING", "CANCEL_SCHEDULED", "FROZEN", "FREEZE_SCHEDULED", "COMP"];
const last10 = (phone: string) => phone.replace(/\D/g, "").slice(-10);
const SETUP_PATH = "/portal/finish";

export type FamilyInvitePlan = {
  id: string;
  name: string;
  /** What the family member costs each period: the plan's price less its family discount. */
  priceCents: number;
  fullPriceCents: number;
  percentOff: number;
  /** How many more family members this plan allows on the account. */
  slotsLeft: number;
};

export type FamilyInviteOptions =
  | { available: false; reason: string }
  | { available: true; holderName: string; holderPlanName: string; cadence: string; plans: FamilyInvitePlan[] };

async function loadHolder(holderId: string) {
  const prisma = getPrisma();
  const holder = await prisma.member.findUnique({ where: { id: holderId } });
  if (!holder) throw new FamilyInviteError("Member not found", 404);
  const subs = await prisma.membershipSubscription.findMany({
    where: { memberId: holderId, status: "ACTIVE", billedToMemberId: null },
    include: { plan: true, location: { select: { id: true, name: true, taxRateBps: true, cardSurchargeBps: true, timezone: true } } },
    orderBy: { createdAt: "desc" },
  });
  const holderSub = subs.find((s) => isRecurringMembership(s.billingCadence, s.plan.productType)) ?? null;
  return { holder, holderSub };
}

/** The plans a family member can be put on, for the "Add by phone" form. */
export async function getFamilyInviteOptions(holderId: string): Promise<FamilyInviteOptions> {
  const prisma = getPrisma();
  const { holder, holderSub } = await loadHolder(holderId);
  if (!holderSub) {
    return { available: false, reason: `${holder.firstName} needs an active membership of their own that renews before family members can be added to it. A family member's membership is billed with the account holder's.` };
  }
  const [plans, overrides, used] = await Promise.all([
    prisma.membershipPlan.findMany({ where: { archived: false, OR: [{ organizationId: holder.organizationId }, { organizationId: null }] }, orderBy: { name: "asc" } }),
    prisma.membershipPricingOverride.findMany({ where: { locationId: holderSub.locationId } }),
    countFamilySubs(holderSub.id),
  ]);
  const overrideByPlan = new Map(overrides.map((o) => [o.planId, o.priceCents]));
  const cadence = normalizeCadence(holderSub.billingCadence);
  const options: FamilyInvitePlan[] = [];
  for (const p of plans) {
    if (p.allowedLocations && !p.allowedLocations.split(",").map((s) => s.trim()).includes(holderSub.locationId)) continue;
    if (!isRecurringMembership(p.billingCadence, p.productType) || normalizeCadence(p.billingCadence) !== cadence) continue;
    const addon = familyAddonFor(p);
    if (!addon) continue;
    const fullPriceCents = overrideByPlan.get(p.id) ?? p.priceCents;
    options.push({ id: p.id, name: p.name, priceCents: familyMemberCents(fullPriceCents, addon.percentOff), fullPriceCents, percentOff: addon.percentOff, slotsLeft: Math.max(0, addon.maxAdditional - used) });
  }
  if (!options.length) return { available: false, reason: "None of the plans here has a family price. Turn on the family add-on for a plan under Memberships → Plans first." };
  return {
    available: true,
    holderName: `${holder.firstName} ${holder.lastName}`.trim(),
    holderPlanName: holderSub.plan.name,
    cadence: cadenceLabel(holderSub.billingCadence),
    plans: options,
  };
}

type TextResult = { sent: boolean; error: string | null };

async function sendSetupText(memberId: string, vars: { holderName: string; planName: string }, actorId?: string | null): Promise<TextResult> {
  const res = await sendSystemMessage("family.setup-invite", memberId, { ...vars, setupUrl: memberUrl(SETUP_PATH) }, { actorAdminId: actorId ?? null, resend: true });
  if (!res.sms) return { sent: false, error: "The family setup text is switched off under Messages → System messages." };
  return { sent: res.sms.ok, error: res.sms.ok ? null : res.sms.error ?? "The text could not be sent" };
}

export type FamilyInviteResult = {
  memberId: string;
  subscriptionId: string;
  planName: string;
  priceCents: number;
  phone: string;
  /** An existing record with that number was used rather than a new one made. */
  existingName: string | null;
  text: TextResult;
};

/** Add a family member to `holderId`'s account from a mobile number and a plan, and text them the link to finish. */
export async function inviteFamilyMemberByPhone(holderId: string, input: { phone: unknown; planId: unknown; relationship?: unknown }, actorId?: string | null): Promise<FamilyInviteResult> {
  const prisma = getPrisma();
  const { holder, holderSub } = await loadHolder(holderId);
  const options = await getFamilyInviteOptions(holderId);
  if (!options.available || !holderSub) throw new FamilyInviteError(options.available ? "Member not found" : options.reason);

  const choice = options.plans.find((p) => p.id === String(input.planId ?? ""));
  if (!choice) throw new FamilyInviteError("Choose a plan for the family member");
  if (choice.slotsLeft <= 0) throw new FamilyInviteError(`${choice.name} has no family places left on this account.`);
  const plan = (await prisma.membershipPlan.findUnique({ where: { id: choice.id } })) as MembershipPlan;

  let phone: string;
  try {
    phone = toE164(String(input.phone ?? ""));
  } catch {
    throw new FamilyInviteError("Enter the family member's 10-digit mobile number");
  }
  const digits = last10(phone);
  if (digits.length !== 10) throw new FamilyInviteError("Enter the family member's 10-digit mobile number");
  if (last10(holder.phone) === digits) throw new FamilyInviteError(`That is ${holder.firstName}'s own number. A family member signs in with their own mobile number.`);

  const rel = String(input.relationship ?? "").toUpperCase() as FamilyRole;
  const relationship: FamilyRole = RELATIONSHIPS.includes(rel) ? rel : "OTHER";

  // One person, one record: someone already on file here with that number is used rather than duplicated.
  const matches = await prisma.member.findMany({
    where: { locationId: holder.locationId, mergedIntoId: null, phone: { contains: digits } },
    select: { id: true, firstName: true, lastName: true, email: true, status: true, setupRequiredAt: true, family: { select: { familyAccountId: true } }, membershipSubscriptions: { where: { status: { in: LIVE } }, select: { id: true, status: true, billedToMemberId: true, plan: { select: { name: true } } } } },
  });
  if (matches.length > 1) throw new FamilyInviteError(`${matches.length} records here already use that number (${matches.map((m) => `${m.firstName} ${m.lastName}`).join(", ")}). Merge them first, then add the one that is left.`, 409);
  const existing = matches[0] ?? null;
  if (existing) {
    const name = `${existing.firstName} ${existing.lastName}`.trim();
    const live = existing.membershipSubscriptions[0];
    if (live && existing.setupRequiredAt && live.billedToMemberId === holderId) throw new FamilyInviteError("That number has already been added to this account and is waiting for them to finish setting up. Use Resend text.", 409);
    if (live) throw new FamilyInviteError(`That number belongs to ${name}, who already has a membership here (${live.plan.name}).`, 409);
    if (existing.family && existing.family.familyAccountId !== holder.familyAccountId) throw new FamilyInviteError(`That number belongs to ${name}, who is in another family group. Remove them from it first.`, 409);
  }

  const now = new Date();
  const membershipType = `${plan.name} (family)`;
  let memberId: string;
  if (existing) {
    memberId = existing.id;
    await prisma.member.update({ where: { id: memberId }, data: { status: "PENDING", setupRequiredAt: now, membershipType } });
  } else {
    const created = await createMember({
      organizationId: holder.organizationId,
      locationId: holder.locationId,
      firstName: PLACEHOLDER_FIRST_NAME,
      lastName: PLACEHOLDER_LAST_NAME,
      email: placeholderEmail(),
      phone,
      status: "PENDING",
      source: "admin_family_invite",
      optInEmailMarketing: holder.optInEmailMarketing,
      optInSmsMarketing: false, // they haven't consented themselves; the setup text is transactional
      membershipType,
      actorId: actorId ?? undefined,
    });
    memberId = created.id;
    await prisma.member.update({ where: { id: memberId }, data: { setupRequiredAt: now } });
  }

  // Family link (the family group is created the first time someone is added).
  let familyId = holder.familyAccountId;
  if (!familyId) familyId = (await createFamily({ name: `${holder.lastName} family`, primaryMemberId: holder.id, actorId: actorId ?? undefined })).id;
  if (!existing?.family) await linkFamilyMember({ familyId, memberId, role: relationship, actorId: actorId ?? undefined });

  const sub = await prisma.membershipSubscription.create({
    data: {
      memberId,
      planId: plan.id,
      locationId: holderSub.locationId,
      status: "PENDING",
      startDate: now,
      priceCents: choice.priceCents,
      signupFeeCents: 0,
      billingCadence: holderSub.billingCadence,
      autoRenew: true,
      guestCount: 0,
      guestCents: 0,
      billedToMemberId: holder.id,
      familyOfSubscriptionId: holderSub.id,
      familyDiscountPercent: choice.percentOff,
      nextInvoiceDate: holderSub.nextInvoiceDate,
    },
  });

  void audit({
    organizationId: holder.organizationId,
    actorId: actorId ?? undefined,
    actorRole: "ADMIN",
    action: "membership.create",
    entityType: "MembershipSubscription",
    entityId: sub.id,
    after: { memberId, planId: plan.id, status: "PENDING", priceCents: choice.priceCents },
    metadata: { familyAddon: true, invitedByPhone: true, billedToMemberId: holder.id, familyOfSubscriptionId: holderSub.id, percentOff: choice.percentOff, relationship, reusedExistingMember: !!existing },
  });

  const text = await sendSetupText(memberId, { holderName: options.holderName, planName: plan.name }, actorId);
  return {
    memberId,
    subscriptionId: sub.id,
    planName: plan.name,
    priceCents: choice.priceCents,
    phone,
    // A record that is itself an unfinished invitation has no name worth reporting.
    existingName: existing && !isPlaceholderEmail(existing.email) ? `${existing.firstName} ${existing.lastName}`.trim() : null,
    text,
  };
}

/** The pending family membership a member still has to finish setting up for, if there is one. */
async function openSetup(memberId: string) {
  return getPrisma().membershipSubscription.findFirst({
    where: { memberId, status: "PENDING", billedToMemberId: { not: null }, familyOfSubscriptionId: { not: null }, member: { setupRequiredAt: { not: null } } },
    include: { plan: true, billedTo: { select: { id: true, firstName: true, lastName: true, organizationId: true } }, member: { include: { location: { select: { name: true } }, family: { select: { role: true } } } } },
    orderBy: { createdAt: "desc" },
  });
}

/** Whether this member was added by phone and still has to fill in their details. */
export async function hasOpenFamilySetup(memberId: string): Promise<boolean> {
  return (await openSetup(memberId)) !== null;
}

/** Text the link again to a family member who has not finished yet. */
export async function resendFamilySetupText(holderId: string, familyMemberId: string, actorId?: string | null): Promise<TextResult> {
  const sub = await openSetup(familyMemberId);
  if (!sub || sub.billedToMemberId !== holderId) throw new FamilyInviteError("They have already finished setting up, or are no longer on this account.", 409);
  return sendSetupText(familyMemberId, { holderName: `${sub.billedTo?.firstName ?? ""} ${sub.billedTo?.lastName ?? ""}`.trim(), planName: sub.plan.name }, actorId);
}

/**
 * Take back the invitation of anyone in `memberIds` who was added by phone and has not finished setting up
 * (they were removed from the family, or the family was dissolved). Their pending family membership is
 * removed so finishing later can't bill the account holder. Nothing was ever charged for it.
 */
export async function withdrawFamilyInvites(memberIds: string[], actorId?: string | null): Promise<number> {
  if (!memberIds.length) return 0;
  const prisma = getPrisma();
  const subs = await prisma.membershipSubscription.findMany({
    where: { memberId: { in: memberIds }, status: "PENDING", billedToMemberId: { not: null }, familyOfSubscriptionId: { not: null }, member: { setupRequiredAt: { not: null } } },
    select: { id: true, memberId: true, member: { select: { organizationId: true } } },
  });
  const now = new Date();
  for (const sub of subs) {
    // It never started and was never billed, so it is removed rather than recorded as a cancellation
    // (which would count it in the cancellation reports).
    await prisma.membershipSubscription
      .delete({ where: { id: sub.id } })
      .catch(() => prisma.membershipSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", cancelledAt: now, endDate: now, autoRenew: false, nextInvoiceDate: null } }));
    const hadMembership = await prisma.membershipSubscription.count({ where: { memberId: sub.memberId, id: { not: sub.id }, status: { not: "PENDING" } } });
    const stillPending = await prisma.membershipSubscription.count({ where: { memberId: sub.memberId, status: "PENDING" } });
    await prisma.member.update({
      where: { id: sub.memberId },
      data: { setupRequiredAt: null, ...(stillPending ? {} : { status: hadMembership ? "CANCELLED" : "VISITOR", membershipType: null }) },
    });
    void audit({
      organizationId: sub.member.organizationId,
      actorId: actorId ?? undefined,
      actorRole: "ADMIN",
      action: "membership.edit",
      entityType: "MembershipSubscription",
      entityId: sub.id,
      metadata: { event: "family.setup-invite-withdrawn", memberId: sub.memberId },
    });
  }
  return subs.length;
}

export type FamilySetupView = {
  holderName: string;
  holderFirstName: string;
  planName: string;
  priceCents: number;
  cadence: string;
  locationName: string;
  phone: string;
  /** What is already on file for them (blank for someone added with only a number). */
  firstName: string;
  lastName: string;
  email: string;
  dob: string;
  gender: string;
  hasPhoto: boolean;
  requiredFields: string[];
  documents: { id: string; name: string; bodyHtml: string }[];
};

/** Everything the "Finish setting up" page needs, or null when this member has nothing to finish. */
export async function getFamilySetupView(memberId: string): Promise<FamilySetupView | null> {
  const sub = await openSetup(memberId);
  if (!sub) return null;
  const m = sub.member;
  const blank = isPlaceholderEmail(m.email);
  const req = await memberRequirementsFor(m.locationId);
  return {
    holderName: `${sub.billedTo?.firstName ?? ""} ${sub.billedTo?.lastName ?? ""}`.trim(),
    holderFirstName: sub.billedTo?.firstName ?? "the account holder",
    planName: sub.plan.name,
    priceCents: sub.priceCents,
    cadence: cadenceLabel(sub.billingCadence),
    locationName: m.location?.name ?? "Tee24",
    phone: m.phone,
    firstName: blank ? "" : m.firstName,
    lastName: blank ? "" : m.lastName,
    email: blank ? "" : m.email,
    dob: m.dob ? m.dob.toISOString().slice(0, 10) : "",
    gender: m.gender ?? "",
    hasPhoto: !!m.photoUrl,
    requiredFields: req.requiredFields.filter((f) => f !== "photo" || !m.photoUrl),
    documents: req.requiredDocs.map((d) => ({ id: d.id, name: d.name, bodyHtml: d.bodyHtml ?? "" })),
  };
}

export type FamilySetupResult = {
  /** The membership and door access are on now. */
  active: boolean;
  holderFirstName: string;
  planName: string;
};

/**
 * The family member has filled in their details. Save them, then bill the account holder for the
 * rest of the period they are in; that payment starts the membership.
 */
export async function completeFamilySetup(memberId: string, raw: unknown, meta: { ip?: string | null; userAgent?: string | null }): Promise<FamilySetupResult> {
  const prisma = getPrisma();
  const sub = await openSetup(memberId);
  if (!sub || !sub.billedTo || !sub.familyOfSubscriptionId) throw new FamilyInviteError("There is nothing left to set up on this account.", 409);
  const member = sub.member;
  const holder = sub.billedTo;
  const primarySub = await prisma.membershipSubscription.findUnique({
    where: { id: sub.familyOfSubscriptionId },
    include: { location: { select: { taxRateBps: true, cardSurchargeBps: true, timezone: true } } },
  });
  if (!primarySub || !["ACTIVE", "CANCEL_SCHEDULED"].includes(primarySub.status)) {
    throw new FamilyInviteError(`${holder.firstName}'s membership is not active at the moment, so yours can't be started. Please contact the front desk.`, 409);
  }

  const req = await memberRequirementsFor(member.locationId);
  let input;
  try {
    input = parseFamilyMemberInput(
      { ...(raw && typeof raw === "object" ? raw : {}), phone: member.phone, relationship: member.family?.role ?? "OTHER" },
      { requiredFields: req.requiredFields.filter((f) => f !== "photo" || !member.photoUrl), requiredDocs: req.requiredDocs, index: 0 },
    );
  } catch (e) {
    if (e instanceof FamilyAddonError) throw new FamilyInviteError(e.message.replace(/^Family member 1: /, "Please check: "), e.status);
    throw e;
  }
  if (isPlaceholderEmail(input.email)) throw new FamilyInviteError("Please enter your own email address");
  const clash = await prisma.member.findUnique({ where: { locationId_email: { locationId: member.locationId, email: input.email } }, select: { id: true } });
  if (clash && clash.id !== memberId) throw new FamilyInviteError("That email address is already on another account here. Use a different one, or contact the front desk.", 409);

  // Claim the setup so a second tap (or a second tab) can't bill the account holder twice.
  const claimed = await prisma.member.updateMany({ where: { id: memberId, setupRequiredAt: { not: null } }, data: { setupRequiredAt: null } });
  if (claimed.count !== 1) throw new FamilyInviteError("This has already been finished.", 409);

  const now = new Date();
  let billed: Awaited<ReturnType<typeof billFamilyAddonForRestOfPeriod>>;
  try {
    const data: Prisma.MemberUpdateInput = {
      firstName: input.firstName,
      lastName: input.lastName,
      fullName: `${input.firstName} ${input.lastName}`.trim(),
      email: input.email,
      membershipType: `${sub.plan.name} (family)`,
    };
    if (input.dob) data.dob = input.dob;
    if (input.gender) data.gender = input.gender;
    if (input.guardian) data.guardianName = input.guardian.name;
    await prisma.member.update({ where: { id: memberId }, data });
    if (input.photoDataUrl) await saveMemberPhoto(memberId, input.photoDataUrl).catch((e) => console.warn("[family-invite] photo save failed", e));
    for (const d of req.requiredDocs) {
      const sig = input.signatures.get(d.id);
      if (!sig) continue;
      const assignment = await prisma.documentAssignment.create({ data: { documentId: d.id, memberId, versionAtAssign: d.version, signingToken: crypto.randomUUID(), status: "SENT" } });
      await signDocument({ signingToken: assignment.signingToken!, signatureSvg: sig, ipAddress: meta.ip ?? null, userAgent: meta.userAgent ?? null, guardian: input.guardian });
    }
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { startDate: now, nextInvoiceDate: primarySub.nextInvoiceDate } });
    billed = await billFamilyAddonForRestOfPeriod({
      holder,
      primarySub,
      familySubscriptionId: sub.id,
      familyMemberId: memberId,
      priceCents: sub.priceCents,
      lineLabel: familyLineLabel(`${input.firstName} ${input.lastName}`, sub.plan.name, sub.familyDiscountPercent ?? 0),
      actorId: memberId,
      now,
    });
  } catch (e) {
    // Nothing was billed: let them try again rather than leaving them half set up.
    await prisma.member.update({ where: { id: memberId }, data: { setupRequiredAt: member.setupRequiredAt } }).catch(() => {});
    throw e;
  }

  void audit({
    organizationId: holder.organizationId,
    actorId: memberId,
    actorRole: "MEMBER",
    action: "member.update",
    entityType: "Member",
    entityId: memberId,
    metadata: { event: "family.setup-completed", subscriptionId: sub.id, invoiceId: billed.invoice.id, paid: billed.paid, failureReason: billed.failureReason },
  });

  if (billed.paid) {
    void emitMemberEvent("member.welcome", {
      memberId,
      locationId: member.locationId,
      organizationId: member.organizationId,
      refs: { subscriptionId: sub.id },
      vars: { planName: `${sub.plan.name} (family)`, firstName: input.firstName },
    });
  }
  return { active: billed.paid, holderFirstName: holder.firstName, planName: sub.plan.name };
}
