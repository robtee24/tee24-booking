/**
 * AccessSync — single source of truth for Kisi door access state.
 *
 * Door access mirrors billing/membership state automatically. The toggle on
 * the member profile is read-only by default; explicit override is permission-
 * gated and audit-logged.
 *
 * State machine:
 *   Pending  → Enabled (payment success AND required docs signed)
 *   Pending  → Cancelled (payment failed at signup)
 *   Enabled  → Disabled_Failed (a payment failed; back on when it is paid)
 *   Enabled  → Disabled_Frozen (freeze starts)
 *   Enabled  → Disabled_DocExpired (doc past expiry+grace)
 *   Enabled  → Disabled_Cancelled (membership cancelled)
 *   Disabled* → Enabled (recovery)
 *   Any      → Manual override (gated, audit-logged)
 *
 * Reconciliation: a nightly job compares expected vs. actual Kisi state and self-heals.
 *
 * NOTE: Calls to the Kisi API are best-effort with retry. Failures don't roll back
 * the local state change — they enqueue a retry record (WebhookDelivery is reused
 * for outbound retries with provider="KISI_OUTBOUND").
 */
import { getPrisma } from "@/lib/db";
import { passNotStartedYet } from "@/lib/membership-pricing";
import { Prisma } from "@prisma/client";
import {
  kisiAddUserToGroup,
  kisiCreateUser,
  kisiDeleteMember,
  kisiListUserGroups,
  kisiRemoveUserFromGroup,
  kisiSendCredentialLink,
} from "@/lib/kisi";
import { audit } from "@/lib/audit";
import { adminNotify } from "@/lib/admin-notify";
import { isMigrationFrozen } from "@/lib/migration-freeze";
import { visitQuotaRevokesAccess } from "@/lib/visit-quota";
import { keepAlive } from "@/lib/background";

export type AccessReason =
  | "signup_success"
  | "payment_recovered"
  | "unfreeze"
  | "reactivation"
  | "doc_signed"
  | "manual_override"
  | "payment_failed"
  | "freeze_start"
  | "doc_expired"
  | "doc_unsigned"
  | "membership_cancelled"
  | "chargeback"
  | "visit_quota"
  | "quota_reset";

export type DesiredState = {
  enabled: boolean;
  reason: AccessReason;
  // Door groups (Kisi group IDs) that should be granted at each location.
  // Empty array = revoke all groups. Used when computing diffs.
  desiredGroupIds?: number[];
  /**
   * Temporary revoke (visit quota used up): take the member out of the door
   * groups but keep their Kisi identity so access comes back at period rollover
   * without a new credential email.
   */
  keepKisiUser?: boolean;
};

/**
 * Apply the desired access state for a member.
 * Idempotent — calling with the same state is a no-op.
 *
 * Returns the resulting state mirror (for caller to log / display).
 *
 * Safe to call without awaiting (`void applyAccessState(...)`): the sync is
 * kept alive until it has finished even after the response is sent.
 *
 * `announce: false` leaves out the member's "door access is active / turned off"
 * email and text. A signup payment uses it: the welcome message it sends already
 * tells the new member the app is their door key. So does a failed payment: the
 * one message about it already says door access has been removed.
 */
export function applyAccessState(memberId: string, desiredInput: DesiredState, opts?: { announce?: boolean }): Promise<{ enabled: boolean; reason: string }> {
  return keepAlive(oneAtATime(memberId, () => applyAccessStateNow(memberId, desiredInput, opts)));
}

// One action often asks for the same member's door to be synced several times at
// once: adding a membership and charging it does so from the payment, from the
// status change and from the membership itself. Run side by side, each one saw
// the door still off and each one told the member it had just been turned on.
// They now take turns, in the order they were asked for, so the first one makes
// the change and the rest find it already made.
const inTurn = new Map<string, Promise<unknown>>();
function oneAtATime<T>(memberId: string, run: () => Promise<T>): Promise<T> {
  const before = inTurn.get(memberId) ?? Promise.resolve();
  const mine = before.then(run, run);
  inTurn.set(memberId, mine);
  const done = () => {
    if (inTurn.get(memberId) === mine) inTurn.delete(memberId);
  };
  mine.then(done, done);
  return mine;
}

async function applyAccessStateNow(memberId: string, desiredInput: DesiredState, opts?: { announce?: boolean }): Promise<{ enabled: boolean; reason: string }> {
  let desired = desiredInput;
  const prisma = getPrisma();

  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      kisiUserId: true,
      kisiAccessEnabled: true,
      kisiAccessReason: true,
      kisiAccessUpdatedAt: true,
      locationId: true,
      organizationId: true,
    },
  });
  if (!member) throw new Error(`Member ${memberId} not found`);

  // 0. Migration freeze — GymDesk still owns Kisi shares. Report, don't act.
  if (isMigrationFrozen()) {
    console.log("[access-sync] MIGRATION_FREEZE on — skipping Kisi update", { memberId, desired: desired.enabled, reason: desired.reason });
    return { enabled: member.kisiAccessEnabled, reason: member.kisiAccessReason ?? "Migration freeze — Kisi managed by GymDesk" };
  }

  const wasEnabled = member.kisiAccessEnabled;
  // Coming back from a quota revoke reads better as "allowance renewed" than "signup completed".
  if (desired.enabled && !wasEnabled && (member.kisiAccessReason ?? "").startsWith(humanizeReason("visit_quota"))) {
    desired = { ...desired, reason: "quota_reset" };
  }
  // Likewise a door that was only waiting on a signature opens because it was signed.
  if (desired.enabled && !wasEnabled && (member.kisiAccessReason ?? "").startsWith(humanizeReason("doc_unsigned"))) {
    desired = { ...desired, reason: "doc_signed" };
  }

  // 1. Ensure Kisi user exists (lazy create on first activation / re-activation).
  //    A member who lost access was deleted from Kisi outright, so re-enabling
  //    creates a fresh Kisi identity and records it in MemberKisiLink.
  let kisiUserId = member.kisiUserId ? Number(member.kisiUserId) : null;
  if (desired.enabled && !kisiUserId) {
    try {
      const created = await kisiCreateUser({
        email: member.email,
        name: `${member.firstName} ${member.lastName}`.trim(),
        phone: member.phone,
      });
      kisiUserId = created.id;
      await prisma.member.update({
        where: { id: member.id },
        data: { kisiUserId: String(created.id) },
      });
      await prisma.memberKisiLink.create({
        data: { memberId: member.id, kisiUserId: String(created.id), kisiMemberId: created.memberId != null ? String(created.memberId) : null, email: member.email.toLowerCase() },
      }).catch((e) => console.warn("[access-sync] kisi link record failed", e));
      await kisiSendCredentialLink(created.id).catch((e: any) => {
        console.warn("[access-sync] failed to send credential link", e);
      });
    } catch (err: any) {
      console.error("[access-sync] kisiCreateUser failed", err);
      await adminNotify({
        organizationId: member.organizationId,
        locationId: member.locationId,
        kind: "integration.alert",
        severity: "ERROR",
        title: "Kisi user creation failed",
        body: `Could not create Kisi user for ${member.firstName} ${member.lastName} (${member.email}): ${err.message}`,
        link: `/admin/locations/${member.locationId}/members/list/${member.id}`,
        data: { memberId: member.id, error: err.message },
      });
      // Mark local state but don't update Kisi
      const failed = await persistMirror(member.id, false, desired.reason, "Kisi sync failed");
      return { enabled: failed.enabled, reason: failed.reason };
    }
  }

  // 2. Apply group memberships: grant desired groups, revoke every *managed* group
  //    (any group referenced by a plan's kisiDoorGroups) that is not desired.
  if (kisiUserId && desired.desiredGroupIds) {
    const want = new Set(desired.enabled ? desired.desiredGroupIds : []);
    const managed = await managedKisiGroupIds();
    const current = new Set((await kisiListUserGroups(kisiUserId).catch((e) => { console.warn("[access-sync] list groups failed", e); return []; })).map((g) => g.id));

    for (const groupId of want) {
      await kisiAddUserToGroup({ userId: kisiUserId, groupId }).catch((e) => {
        console.warn(`[access-sync] add user ${kisiUserId} to group ${groupId} failed`, e);
      });
    }
    for (const groupId of managed) {
      if (want.has(groupId)) continue;
      // Legacy GymDesk shares don't always surface as role assignments, so on a full
      // revoke we attempt removal from every managed group, not just the ones listed.
      if (!current.has(groupId) && desired.enabled) continue;
      await kisiRemoveUserFromGroup({ userId: kisiUserId, groupId }).catch((e) => {
        console.warn(`[access-sync] remove user ${kisiUserId} from group ${groupId} failed`, e);
      });
    }
  }

  // 2b. Access revoked → remove the person from Kisi entirely. Leaving disabled
  //     users in Kisi is how stale access accumulated under GymDesk. Unlock
  //     history lives in our Visit table and MemberKisiLink keeps the old ids.
  //     Quota revokes are the exception: the member is back in a few days, so
  //     only the door groups come off (step 2) and the identity stays.
  if (!desired.enabled && kisiUserId && !desired.keepKisiUser) {
    try {
      const r = await kisiDeleteMember({ userId: kisiUserId, email: member.email });
      await prisma.member.update({ where: { id: member.id }, data: { kisiUserId: null } });
      await prisma.memberKisiLink.updateMany({
        where: { memberId: member.id, kisiUserId: String(kisiUserId), unlinkedAt: null },
        data: { unlinkedAt: new Date(), unlinkReason: humanizeReason(desired.reason), ...(r.kisiMemberId != null ? { kisiMemberId: String(r.kisiMemberId) } : {}) },
      });
      // Legacy GymDesk-era links never got a row — backfill one so history is complete.
      const linked = await prisma.memberKisiLink.count({ where: { memberId: member.id, kisiUserId: String(kisiUserId) } });
      if (!linked) {
        await prisma.memberKisiLink.create({
          data: { memberId: member.id, kisiUserId: String(kisiUserId), kisiMemberId: r.kisiMemberId != null ? String(r.kisiMemberId) : null, email: member.email.toLowerCase(), linkedAt: member.kisiAccessUpdatedAt ?? new Date(), unlinkedAt: new Date(), unlinkReason: humanizeReason(desired.reason) },
        });
      }
    } catch (err: any) {
      console.error("[access-sync] kisiDeleteMember failed", err);
      await adminNotify({
        organizationId: member.organizationId,
        locationId: member.locationId,
        kind: "integration.alert",
        severity: "ERROR",
        title: "Kisi removal failed",
        body: `${member.firstName} ${member.lastName} lost door access but could not be removed from Kisi: ${err.message}. Their door groups were revoked; remove them in Kisi manually or re-run "Resync".`,
        link: `/admin/locations/${member.locationId}/members/list/${member.id}`,
        data: { memberId: member.id, kisiUserId, error: err.message },
      });
    }
  }

  // 3. Persist mirror + audit + admin notification
  const result = await persistMirror(member.id, desired.enabled, desired.reason);

  // Member-facing message only when this call is the one that flipped access: not on
  // nightly re-asserts, and not when another request got there first (see persistMirror).
  if (result.flipped && opts?.announce !== false) {
    const { emitMemberEvent } = await import("@/lib/events");
    void emitMemberEvent(desired.enabled ? "access.enabled" : "access.disabled", {
      memberId: member.id,
      locationId: member.locationId,
      organizationId: member.organizationId,
      vars: { reason: humanizeReason(desired.reason) },
    });
  }

  void audit({
    organizationId: member.organizationId,
    action: desired.enabled ? "kisi.access-enable" : "kisi.access-disable",
    entityType: "Member",
    entityId: member.id,
    before: { kisiAccessEnabled: member.kisiAccessEnabled, kisiAccessReason: member.kisiAccessReason },
    after: { kisiAccessEnabled: result.enabled, kisiAccessReason: result.reason },
    metadata: { trigger: desired.reason },
  });

  void adminNotify({
    organizationId: member.organizationId,
    locationId: member.locationId,
    kind: desired.enabled ? "door.access-enabled" : "door.access-disabled",
    severity: desired.enabled ? "INFO" : "WARN",
    title: desired.enabled
      ? `Door access enabled for ${member.firstName} ${member.lastName}`
      : `Door access disabled for ${member.firstName} ${member.lastName}`,
    body: `Reason: ${humanizeReason(desired.reason)}`,
    link: `/admin/locations/${member.locationId}/members/list/${member.id}`,
    data: { memberId: member.id, reason: desired.reason },
  });

  return { enabled: result.enabled, reason: result.reason };
}

/** Every Kisi group id any plan grants (union of MembershipPlan.kisiDoorGroups) — the set we manage. */
export async function managedKisiGroupIds(): Promise<number[]> {
  const plans = await getPrisma().membershipPlan.findMany({ where: { kisiDoorGroups: { not: Prisma.DbNull } }, select: { kisiDoorGroups: true } });
  const ids = new Set<number>();
  for (const p of plans) for (const arr of Object.values((p.kisiDoorGroups as Record<string, number[]> | null) ?? {})) for (const id of arr ?? []) ids.add(Number(id));
  return [...ids];
}

async function persistMirror(memberId: string, enabled: boolean, reason: AccessReason, suffix?: string) {
  const prisma = getPrisma();
  const reasonText = humanizeReason(reason) + (suffix ? ` (${suffix})` : "");
  const data = { kisiAccessEnabled: enabled, kisiAccessReason: reasonText, kisiAccessUpdatedAt: new Date() };
  // `flipped`: this write is the one that turned access on or off. The database decides,
  // so of two requests changing the same member at the same moment (a payment webhook
  // and a staff action, say) exactly one is told it made the change.
  const flipped = (await prisma.member.updateMany({ where: { id: memberId, kisiAccessEnabled: !enabled }, data })).count > 0;
  if (!flipped) await prisma.member.update({ where: { id: memberId }, data });
  return { enabled, reason: reasonText, flipped };
}

export function humanizeReason(reason: AccessReason): string {
  switch (reason) {
    case "signup_success": return "Signup completed";
    case "payment_recovered": return "Payment recovered";
    case "unfreeze": return "Membership unfrozen";
    case "reactivation": return "Membership reactivated";
    case "doc_signed": return "Required document signed";
    case "manual_override": return "Manual override by admin";
    case "payment_failed": return "Payment failed";
    case "freeze_start": return "Membership frozen";
    case "doc_expired": return "Required document expired";
    case "doc_unsigned": return "Waiting for a required document to be signed";
    case "membership_cancelled": return "Membership cancelled";
    case "chargeback": return "Chargeback received";
    case "visit_quota": return "Visit limit reached for this period";
    case "quota_reset": return "Visit allowance renewed for the new period";
    default: return reason;
  }
}

/**
 * Bring the door into line for someone whose bill has just changed (a payment
 * failed, an unpaid invoice was cancelled) and for everyone on their family
 * plan, whose memberships are paid on the same invoice.
 *
 * `announce: false` is for the payer only, who has been told another way. Family
 * members have not, so they always get the door message.
 */
export async function syncAccessForPayer(memberId: string, opts?: { announce?: boolean }): Promise<void> {
  const family = await getPrisma().membershipSubscription.findMany({
    where: { billedToMemberId: memberId, memberId: { not: memberId }, status: { in: ["ACTIVE", "CANCEL_SCHEDULED", "COMP"] } },
    select: { memberId: true },
  });
  void applyAccessState(memberId, await computeDesiredAccessState(memberId), opts);
  for (const id of new Set(family.map((f) => f.memberId))) {
    void keepAlive(computeDesiredAccessState(id).then((d) => applyAccessState(id, d)).catch((e) => console.warn("[access-sync] family access sync failed", id, e)));
  }
}

/**
 * Compute desired access state for a member based on their current
 * subscriptions, document state, and billing state.
 *
 * Used by the nightly reconciliation job and by event handlers.
 */
export function computeDesiredAccessState(memberId: string): Promise<DesiredState> {
  return keepAlive(computeDesiredAccessStateNow(memberId));
}

async function computeDesiredAccessStateNow(memberId: string): Promise<DesiredState> {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    include: {
      membershipSubscriptions: {
        where: { status: { in: ["ACTIVE", "CANCEL_SCHEDULED", "COMP"] } },
        include: { plan: true },
      },
      documentAssignments: {
        where: { status: { in: ["SENT", "VIEWED", "AWAITING_COUNTER", "EXPIRED"] } },
        include: { document: true },
      },
      invoices: {
        where: { status: { in: ["PAST_DUE", "FAILED"] } },
      },
    },
  });

  if (!member) return { enabled: false, reason: "membership_cancelled", desiredGroupIds: [] };

  // A day pass bought ahead for a later reservation opens the door from its start date.
  member.membershipSubscriptions = member.membershipSubscriptions.filter((s) => !passNotStartedYet(s));

  // Disabled if no active subscription (frozen members read as frozen, not cancelled)
  if (member.membershipSubscriptions.length === 0) {
    const frozen = await prisma.membershipSubscription.count({ where: { memberId, status: "FROZEN" } });
    return { enabled: false, reason: frozen ? "freeze_start" : "membership_cancelled", desiredGroupIds: [] };
  }

  // Disabled if any required document is unsigned past grace
  const requiredUnsigned = member.documentAssignments.find(
    (da) => da.document.requiredAtSignup && (da.status !== "SIGNED")
  );
  if (requiredUnsigned) {
    return { enabled: false, reason: requiredUnsigned.status === "EXPIRED" ? "doc_expired" : "doc_unsigned", desiredGroupIds: [] };
  }

  // Disabled from the moment a payment fails (or falls due with no card to charge)
  // until it is paid. There is no grace period.
  if (member.invoices.length > 0) {
    return { enabled: false, reason: "payment_failed", desiredGroupIds: [] };
  }
  // A renewal that was never paid and has been cancelled: nothing is owed, but the
  // door stays off until the next renewal is paid (services/missed-payment.service.ts).
  if (member.membershipSubscriptions.some((s) => s.missedRenewals > 0)) {
    return { enabled: false, reason: "payment_failed", desiredGroupIds: [] };
  }
  // Family add-on: the bill lives on the account holder. If the invoice that
  // covers this member's subscription is past due there, they lose access too.
  const familySubs = member.membershipSubscriptions.filter((s) => s.billedToMemberId && s.familyOfSubscriptionId);
  if (familySubs.length) {
    const overdue = await prisma.invoice.count({
      where: {
        status: { in: ["PAST_DUE", "FAILED"] },
        OR: familySubs.flatMap((s) => [
          { memberId: s.billedToMemberId!, subscriptionId: s.familyOfSubscriptionId! },
          { subscriptionId: s.id },
        ]),
      },
    });
    if (overdue > 0) return { enabled: false, reason: "payment_failed", desiredGroupIds: [] };
    const holderMissed = await prisma.membershipSubscription.count({
      where: { id: { in: familySubs.map((s) => s.familyOfSubscriptionId!) }, missedRenewals: { gt: 0 } },
    });
    if (holderMissed > 0) return { enabled: false, reason: "payment_failed", desiredGroupIds: [] };
  }

  // Limited plans (e.g. 3 visits/month): once the last allowed day is over the
  // member comes out of the door group until the period rolls over. Only when
  // VISIT_QUOTA_MODE=enforce; the Tee24 app checks the allowance regardless.
  if (visitQuotaRevokesAccess() && member.membershipSubscriptions.some((s) => s.plan.visitsPerPeriod != null)) {
    const { getVisitAllowance } = await import("@/services/visit-allowance.service");
    const allowance = await getVisitAllowance(memberId);
    if (allowance.blockedCode === "QUOTA_EXCEEDED") {
      return { enabled: false, reason: "visit_quota", desiredGroupIds: [], keepKisiUser: true };
    }
  }

  // Enabled — collect Kisi groups from all active subscriptions. Doors follow the
  // subscription's location (a merged account can hold memberships at both clubs).
  const groupIds: number[] = [];
  for (const sub of member.membershipSubscriptions) {
    const groups = (sub.plan.kisiDoorGroups as Record<string, number[]> | null) ?? null;
    const locId = sub.locationId ?? member.locationId;
    if (groups && locId in groups) {
      groupIds.push(...groups[locId]);
    }
  }

  return { enabled: true, reason: "signup_success", desiredGroupIds: Array.from(new Set(groupIds)) };
}
