/**
 * Pay-per-extra-visit plans (The Gilmore Plus: $25 a month includes 1 visit,
 * every further visit is $25).
 *
 * Members on these plans always keep their door access. This pass runs after
 * every Kisi event sync (every 5 minutes) and from the visit-quota cron, and
 * bills each visit day beyond the plan's allowance:
 *
 *  - A visit is a distinct calendar day (facility time) with a check-in, the
 *    same rule the allowance uses. Several unlocks on one day are one visit.
 *  - Only visits made since the member moved onto the plan count.
 *  - Visits a team member added for a period (VisitGrant) are included visits too,
 *    so they are used up before anything is billed.
 *  - Each extra day gets one `ExtraVisitCharge` row (unique per subscription +
 *    day, so a day can never be billed twice) and its own invoice, charged to
 *    the card on file straight away. The invoice is not linked to the
 *    subscription, so paying it doesn't move the membership's paid-through date.
 *  - A declined card, or no card, leaves the invoice open: the usual failed
 *    payment notices and retries take over.
 *
 * Nothing happens while MIGRATION_FREEZE is on.
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isMigrationFrozen } from "@/lib/migration-freeze";
import { chargeInvoiceWithDefaultCard, createInvoice } from "@/services/billing.service";
import { addedVisitsFor, allowancePeriod, daysBeyondAllowance, visitDaysBetween } from "@/services/visit-allowance.service";

export type ExtraVisitRunResult = { scanned: number; billed: number; charged: number; unpaid: number; skipped?: string };

/** Statuses that are billed. Complimentary memberships never pay for visits. */
const BILLABLE_STATUSES = ["ACTIVE", "CANCEL_SCHEDULED"];

/** "Dec 14, 2026" for a YYYY-MM-DD visit day. */
export function visitDayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1, 12)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

export async function chargeExtraVisits(now = new Date()): Promise<ExtraVisitRunResult> {
  const result: ExtraVisitRunResult = { scanned: 0, billed: 0, charged: 0, unpaid: 0 };
  if (isMigrationFrozen()) return { ...result, skipped: "MIGRATION_FREEZE is on" };

  const prisma = getPrisma();
  const subs = await prisma.membershipSubscription.findMany({
    where: {
      status: { in: BILLABLE_STATUSES },
      billedToMemberId: null,
      plan: { extraVisitCents: { gt: 0 }, visitsPerPeriod: { not: null } },
    },
    select: {
      id: true,
      memberId: true,
      locationId: true,
      startDate: true,
      planChangedAt: true,
      cardSurchargeExempt: true,
      plan: { select: { name: true, visitsPerPeriod: true, visitPeriod: true, extraVisitCents: true } },
      member: { select: { organizationId: true, status: true } },
      location: { select: { timezone: true, taxRateBps: true, cardSurchargeBps: true } },
    },
    take: 2000,
  });

  for (const sub of subs) {
    if (sub.member.status === "CANCELLED") continue;
    const limit = sub.plan.visitsPerPeriod;
    const priceCents = sub.plan.extraVisitCents;
    if (limit == null || !priceCents || priceCents <= 0) continue;
    result.scanned++;

    try {
      const tz = sub.location.timezone || "America/New_York";
      // Visits only count from the day the member moved onto this plan.
      const onPlanSince = sub.planChangedAt ?? sub.startDate;
      // This period and the one before it, so a visit just before a rollover is still billed.
      const current = allowancePeriod(sub.plan.visitPeriod, sub.startDate, now, tz);
      const previous = allowancePeriod(sub.plan.visitPeriod, sub.startDate, new Date(current.start.getTime() - 1), tz);

      const extraDays: string[] = [];
      for (const period of [previous, current]) {
        const from = onPlanSince > period.start ? onPlanSince : period.start;
        const to = period.end < now ? period.end : now;
        // A visit on a limited membership is a day with a bay sign-in.
        const days = await visitDaysBetween(sub.memberId, from, to, tz, "bay");
        // Visits a team member added to that period are included before anything is billed.
        const added = await addedVisitsFor(sub.id, "period", period.start);
        extraDays.push(...daysBeyondAllowance(days, limit + added));
      }
      if (!extraDays.length) continue;

      const already = await prisma.extraVisitCharge.findMany({ where: { subscriptionId: sub.id, visitDay: { in: extraDays } }, select: { visitDay: true } });
      const done = new Set(already.map((a) => a.visitDay));

      for (const day of extraDays) {
        if (done.has(day)) continue;
        // Claim the day first: the unique key stops two overlapping runs billing it twice.
        let claim;
        try {
          claim = await prisma.extraVisitCharge.create({ data: { subscriptionId: sub.id, memberId: sub.memberId, locationId: sub.locationId, visitDay: day, amountCents: priceCents } });
        } catch {
          continue; // another run got there first
        }

        let invoiceId: string;
        try {
          const hasCard = await prisma.paymentMethod.count({ where: { memberId: sub.memberId, status: { not: "EXPIRED" }, squareCardId: { not: null } } });
          const label = visitDayLabel(day);
          const invoice = await createInvoice({
            organizationId: sub.member.organizationId,
            locationId: sub.locationId,
            memberId: sub.memberId,
            // Deliberately not linked to the subscription so paying it doesn't extend paidThroughDate.
            description: `Extra visit — ${label}`,
            dueDate: now,
            taxRateBps: sub.location.taxRateBps,
            surchargeBps: sub.location.cardSurchargeBps,
            applySurcharge: hasCard > 0 && sub.location.cardSurchargeBps > 0 && !sub.cardSurchargeExempt,
            lines: [{ description: `Extra visit on ${label} (${sub.plan.name} includes ${limit} visit${limit === 1 ? "" : "s"} per ${sub.plan.visitPeriod === "ROLLING_WEEK" ? "week" : "month"})`, unitCents: priceCents }],
            adminNotes: `Automatic extra-visit charge for ${sub.plan.name}.`,
          });
          invoiceId = invoice.id;
          await prisma.extraVisitCharge.update({ where: { id: claim.id }, data: { invoiceId } });
        } catch (e) {
          // No invoice was raised: release the day so the next run tries again.
          await prisma.extraVisitCharge.delete({ where: { id: claim.id } }).catch(() => undefined);
          console.warn("[extra-visit] could not raise invoice", sub.id, day, e);
          continue;
        }
        result.billed++;
        void audit({
          organizationId: sub.member.organizationId,
          action: "billing.invoice-edit",
          entityType: "Invoice",
          entityId: invoiceId,
          metadata: { extraVisit: true, subscriptionId: sub.id, memberId: sub.memberId, visitDay: day, amountCents: priceCents },
        });

        try {
          await chargeInvoiceWithDefaultCard(invoiceId);
          result.charged++;
        } catch (e) {
          // Declined or no card: the invoice stays open and normal dunning follows up.
          result.unpaid++;
          console.warn("[extra-visit] charge not collected", sub.id, day, e instanceof Error ? e.message : e);
        }
      }
    } catch (e) {
      console.warn("[extra-visit] failed for subscription", sub.id, e);
    }
  }
  return result;
}
