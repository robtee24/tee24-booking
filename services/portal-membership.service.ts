/**
 * Member self-service plan & guest changes (clubhouse portal).
 *
 * Rules
 *  - Only an ACTIVE recurring subscription can be changed here. Frozen,
 *    pending, cancel-scheduled and day-pass holders go through the front desk.
 *  - Upgrades (new per-period price > current) take effect immediately: the
 *    prorated difference for the rest of the paid period is charged to the
 *    card on file right now. No card → the member is sent to add one first.
 *  - Downgrades (new price <= current) are scheduled: the member keeps what
 *    they paid for and the new plan/guest count applies at the next renewal.
 *    Recurring billing applies `pending*` just before issuing that invoice.
 *  - A standing discount is honoured either way: a recurring DiscountApplication
 *    marker (new signups) keeps priceCents gross and is applied per invoice; a
 *    legacy promo (promoDiscountId, no marker — migrated members) means
 *    priceCents is already net, so the promo percent is applied to the delta.
 *  - A discount on the period the member is in (e.g. half off the first month)
 *    also applies to an upgrade made during that period: the prorated difference
 *    is discounted the same way, so they pay what they would have paid had they
 *    joined on the new plan with that offer. See `periodDiscountFrom`.
 *  - While MIGRATION_FREEZE is on (GymDesk still bills) nothing is charged or
 *    scheduled: callers fall back to the staff-request flow.
 */
import type { Discount, MembershipPlan, MembershipSubscription } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { adminNotify } from "@/lib/admin-notify";
import { emitMemberEvent } from "@/lib/events";
import { isMigrationFrozen } from "@/lib/migration-freeze";
import { applyAccessState, computeDesiredAccessState } from "@/lib/access-sync";
import { addPeriods, guestCentsFor, guestTotalsCents, maxGuestsFor, membershipDisplayName, promoTagLabel } from "@/lib/membership-pricing";
import { computeDiscountCents, findRecurringDiscountsForMember, stackedDiscountCents } from "@/services/discount.service";
import { chargeInvoiceWithDefaultCard, createInvoice, writeOffInvoice } from "@/services/billing.service";
import { computeProrationCents } from "@/services/membership.service";
import { PortalError } from "@/services/portal.service";
import { adminRoutes } from "@/lib/admin/routes";

export type SelfServicePlan = {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  billingCadence: string;
  guestAddonCents: number | null;
  maxGuests: number;
  /** Total add-on per period for 1, 2, 3… guests (tiered: e.g. $25, $40, $50). */
  guestTotalsCents: number[];
  /** Per-period price the member would pay for this plan with 0 guests, after their standing discount. */
  netPriceCents: number;
};

export type ChangePreview = {
  mode: "self-service" | "request";
  requestReason: string | null;
  current: { planId: string; planName: string; displayName: string; guestCount: number; netPriceCents: number; billingCadence: string };
  target: { planId: string; planName: string; displayName: string; guestCount: number; netPriceCents: number; billingCadence: string };
  kind: "upgrade" | "downgrade" | "none";
  deltaPerPeriodCents: number;
  /** Upgrade only: the total charged today: the prorated amount (after any discount on the current period) plus sales tax. */
  dueTodayCents: number;
  /** Upgrade only: sales tax included in `dueTodayCents`, where the club charges it (Louisville). */
  taxCents: number;
  /** Upgrade only: the current period's discount (e.g. half off the first month), which the upgrade gets too. */
  periodDiscount: { label: string; savedCents: number; fullCents: number } | null;
  proration: { remainingDays: number; totalDays: number; periodEnd: string | null } | null;
  effectiveAt: string | null;
  hasCard: boolean;
  requiresCard: boolean;
  discount: { label: string; name: string } | null;
  pendingChange: PendingChangeView | null;
};

/** One row of the "Switch membership" list: what moving to this plan would mean for this member. */
export type SwitchOption = {
  planId: string;
  name: string;
  description: string | null;
  guestCount: number;
  netPriceCents: number;
  billingCadence: string;
  kind: "upgrade" | "downgrade" | "none";
  mode: "self-service" | "request";
  /** Upgrade: charged today (prorated, with any discount on the current period, plus sales tax). */
  dueTodayCents: number;
  taxCents: number;
  periodDiscountLabel: string | null;
  /** Downgrade: the renewal date it starts on. */
  effectiveAt: string | null;
};

export type PendingChangeView = { planId: string; planName: string; displayName: string; guestCount: number; priceCents: number; effectiveAt: string };

const ACTIVE_FOR_CHANGE = new Set(["ACTIVE"]);

type SubWithPlan = MembershipSubscription & { plan: MembershipPlan };

async function loadSub(memberId: string): Promise<SubWithPlan | null> {
  return getPrisma().membershipSubscription.findFirst({
    where: { memberId, status: { in: ["ACTIVE", "CANCEL_SCHEDULED", "FROZEN", "COMP", "PENDING", "FREEZE_SCHEDULED"] } },
    include: { plan: true },
    orderBy: { startDate: "desc" },
  });
}

/** Plans a member may move between: the location's signup form allow-list, recurring only. */
export async function listSelfServicePlans(
  memberId: string,
  opts: { includeCancelOffer?: boolean } = {},
): Promise<{ plans: SelfServicePlan[]; discount: Discount | null; legacyPromo: Discount | null }> {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { locationId: true, organizationId: true } });
  if (!member) throw new PortalError("Member not found", 404);
  const sub = await loadSub(memberId);

  const forms = await prisma.signupForm.findMany({ where: { locationId: member.locationId }, select: { allowedPlanIds: true } });
  const allowed = new Set<string>(forms.flatMap((f) => ((f.allowedPlanIds as string[] | null) ?? [])));
  if (sub) allowed.add(sub.planId);
  // Staff can move a member onto a stay-with-us plan from the admin; members only see it in the cancellation flow.
  if (opts.includeCancelOffer && allowed.size) {
    const offers = await prisma.membershipPlan.findMany({
      where: { archived: false, cancelOfferOnly: true, productType: "RECURRING", OR: [{ organizationId: member.organizationId }, { organizationId: null }] },
      select: { id: true },
    });
    for (const o of offers) allowed.add(o.id);
  }

  const where = allowed.size
    ? { id: { in: [...allowed] }, archived: false, productType: "RECURRING" }
    : { archived: false, productType: "RECURRING", category: "MEMBER", OR: [{ organizationId: member.organizationId }, { organizationId: null }] };
  const plans = await prisma.membershipPlan.findMany({ where, orderBy: [{ sortOrder: "asc" }, { priceCents: "asc" }] });
  const visible = plans
    .filter((p) => !p.allowedLocations || p.allowedLocations.split(",").map((s) => s.trim()).includes(member.locationId))
    // Stay-with-us plans are only offered in the cancellation flow (a member already on one still sees it).
    .filter((p) => !p.cancelOfferOnly || p.id === sub?.planId || opts.includeCancelOffer);

  const { discount, discounts, legacyPromo } = sub ? await standingDiscount(memberId, sub) : { discount: null, discounts: [], legacyPromo: null };
  // A standing discount tied to one plan doesn't follow the member to another, so each plan is priced with its own.
  const standingByPlan = new Map<string, Discount[]>();
  if (sub) for (const p of visible) standingByPlan.set(p.id, await standingDiscountsOn(memberId, sub, p.id, discounts));
  return {
    plans: visible.map((p) => {
      const own = standingByPlan.get(p.id) ?? [];
      return {
        id: p.id,
        name: p.name,
        description: p.description,
        priceCents: p.priceCents,
        billingCadence: p.billingCadence,
        guestAddonCents: p.guestAddonCents,
        maxGuests: maxGuestsFor(p),
        guestTotalsCents: guestTotalsCents(p),
        netPriceCents: p.cancelOfferOnly ? p.priceCents : netOf(p.priceCents, own.length ? own : discounts.length ? null : legacyPromo),
      };
    }),
    discount,
    legacyPromo,
  };
}

/**
 * Standing discounts: recurring marker discounts (stack; applied to the gross
 * priceCents on each invoice) vs a legacy promo baked into a net priceCents.
 * `discount` is the first marker (for display); `discounts` is the full set used for math.
 */
async function standingDiscount(memberId: string, sub: SubWithPlan): Promise<{ discount: Discount | null; discounts: Discount[]; legacyPromo: Discount | null }> {
  const prisma = getPrisma();
  const markers = await findRecurringDiscountsForMember(memberId, sub.planId);
  if (markers.length) return { discount: markers[0], discounts: markers, legacyPromo: null };
  if (!sub.promoDiscountId) return { discount: null, discounts: [], legacyPromo: null };
  const promo = await prisma.discount.findUnique({ where: { id: sub.promoDiscountId } });
  if (!promo || !promo.active || promo.scope !== "FOREVER") return { discount: null, discounts: [], legacyPromo: null };
  return { discount: null, discounts: [], legacyPromo: promo };
}

/**
 * Standing discounts on the plan being moved to. A discount tied to particular plans
 * (a legacy Tin Cup rate, say) doesn't follow the member to another plan, and renewals
 * are billed that way, so the price shown for a switch has to leave it out too.
 */
async function standingDiscountsOn(memberId: string, sub: SubWithPlan, targetPlanId: string, current: Discount[]): Promise<Discount[]> {
  return targetPlanId === sub.planId ? current : findRecurringDiscountsForMember(memberId, targetPlanId);
}

function netOf(grossCents: number, d: Discount[] | Discount | null): number {
  if (!d || grossCents <= 0) return Math.max(0, grossCents);
  const list = Array.isArray(d) ? d : [d];
  if (!list.length) return Math.max(0, grossCents);
  return Math.max(0, grossCents - stackedDiscountCents(list, grossCents));
}

/**
 * Work out what the subscription row would look like after the change.
 *  - storedPriceCents: what goes in MembershipSubscription.priceCents
 *  - netPriceCents: what the member actually pays per period
 */
function priceFor(
  sub: SubWithPlan,
  target: MembershipPlan,
  guestCount: number,
  discount: Discount[] | Discount | null,
  legacyPromo: Discount | null,
  /** Standing discounts on the plan being moved to, when they differ (a discount tied to one plan doesn't follow the member to another). */
  targetDiscount: Discount[] | Discount | null = discount,
) {
  const has = (d: Discount[] | Discount | null) => Boolean(d && (!Array.isArray(d) || d.length));
  const guestCents = guestCentsFor(target, guestCount);
  if (target.cancelOfferOnly) {
    // Stay-with-us plans are a flat price: no standing discount or legacy rate applies.
    const price = Math.max(0, target.priceCents + guestCents);
    const hasMarkers = Boolean(discount && (!Array.isArray(discount) || discount.length));
    return { storedPriceCents: price, guestCents, netPriceCents: price, currentNetCents: hasMarkers ? netOf(sub.priceCents, discount) : sub.priceCents };
  }
  if (has(discount) || has(targetDiscount)) {
    // Gross stored; marker discounts each invoice.
    const gross = (target.id === sub.planId ? sub.priceCents - sub.guestCents : target.priceCents) + guestCents;
    return { storedPriceCents: gross, guestCents, netPriceCents: netOf(gross, targetDiscount), currentNetCents: netOf(sub.priceCents, discount) };
  }
  if (legacyPromo) {
    if (target.id === sub.planId) {
      // Keep the member's (already discounted) base; discount only the guest delta.
      const delta = guestCents - sub.guestCents;
      const net = Math.max(0, sub.priceCents + (delta >= 0 ? netOf(delta, legacyPromo) : -netOf(-delta, legacyPromo)));
      return { storedPriceCents: net, guestCents, netPriceCents: net, currentNetCents: sub.priceCents };
    }
    const net = netOf(target.priceCents + guestCents, legacyPromo);
    return { storedPriceCents: net, guestCents, netPriceCents: net, currentNetCents: sub.priceCents };
  }
  const base = target.id === sub.planId ? sub.priceCents - sub.guestCents : target.priceCents;
  const price = Math.max(0, base + guestCents);
  return { storedPriceCents: price, guestCents, netPriceCents: price, currentNetCents: sub.priceCents };
}

type DiscountTerms = Pick<Discount, "type" | "value">;

/**
 * The discount on the period a member is in that is not one of their standing discounts
 * (those are already in the per-period prices): a first-month offer, a one-off code, the
 * last month of a "first N payments" discount.
 *
 *  - `applied`: the discounts recorded against that period's invoice. Percent discounts
 *    scale with the price, so they reduce an upgrade too; fixed amounts were used up on
 *    the invoice and leave the difference unchanged.
 *  - No record (payments carried over from GymDesk): the invoice's own discount is read
 *    as a percentage, unless it is just the member's standing discount.
 */
export function periodDiscountFrom(
  invoice: { subtotalCents: number; discountCents: number } | null,
  applied: Array<DiscountTerms & { id: string }>,
  standing: Array<DiscountTerms & { id: string }>,
): { discounts: DiscountTerms[]; label: string } | null {
  if (!invoice || invoice.discountCents <= 0 || invoice.subtotalCents <= 0) return null;
  if (applied.length) {
    const standingIds = new Set(standing.map((d) => d.id));
    const periodOnly = applied.filter((d) => !standingIds.has(d.id));
    if (!periodOnly.length) return null;
    return { discounts: periodOnly, label: periodOnly.map(discountLabel).join(" + ") };
  }
  const standingCents = stackedDiscountCents(standing, invoice.subtotalCents);
  if (Math.abs(invoice.discountCents - standingCents) <= Math.max(1, Math.round(invoice.subtotalCents / 100))) return null;
  const percent = Math.min(100, (invoice.discountCents / invoice.subtotalCents) * 100);
  return { discounts: [{ type: "PERCENT", value: percent }], label: discountLabel({ type: "PERCENT", value: percent }) };
}

function discountLabel(d: DiscountTerms): string {
  return d.type === "PERCENT" ? `${Math.round(d.value * 10) / 10}% off` : `$${(d.value / 100).toFixed(2).replace(/\.00$/, "")} off`;
}

/** A per-period price with the current period's discount taken off. */
export function withPeriodDiscount(cents: number, discounts: DiscountTerms[]): number {
  if (cents <= 0 || !discounts.length) return Math.max(0, cents);
  const off = discounts.reduce((sum, d) => sum + computeDiscountCents(d, cents), 0);
  return Math.max(0, cents - Math.min(cents, off));
}

/** The discount on the member's current period, if it had one beyond their standing discounts. */
async function currentPeriodDiscount(sub: SubWithPlan, period: { start: Date; end: Date }, standing: Discount[]) {
  const prisma = getPrisma();
  const invoice = await prisma.invoice.findFirst({
    // The invoice that paid for this period (allowing for one raised a day or two before the period began).
    where: { subscriptionId: sub.id, status: "PAID", discountCents: { gt: 0 }, dueDate: { gte: new Date(period.start.getTime() - 3 * 86_400_000), lt: period.end } },
    orderBy: { dueDate: "desc" },
    select: { id: true, subtotalCents: true, discountCents: true },
  });
  if (!invoice) return null;
  const applications = await prisma.discountApplication.findMany({ where: { invoiceId: invoice.id }, select: { discount: { select: { id: true, type: true, value: true } } } });
  return periodDiscountFrom(invoice, applications.map((a) => a.discount), standing);
}

/** Current paid period: [periodEnd − 1 cadence, periodEnd]. */
function currentPeriod(sub: SubWithPlan, now: Date): { start: Date; end: Date } | null {
  const end = sub.paidThroughDate ?? sub.nextInvoiceDate;
  if (!end || end.getTime() <= now.getTime()) return null;
  const start = addPeriods(end, sub.billingCadence, -1);
  return { start, end };
}

function pendingView(sub: SubWithPlan, pendingPlan: MembershipPlan | null): PendingChangeView | null {
  if (!sub.pendingChangeAt || !sub.pendingPlanId || sub.pendingGuestCount == null || sub.pendingPriceCents == null) return null;
  const name = pendingPlan?.name ?? "New plan";
  return {
    planId: sub.pendingPlanId,
    planName: name,
    displayName: membershipDisplayName(name, sub.pendingGuestCount, pendingPlan?.productType),
    guestCount: sub.pendingGuestCount,
    priceCents: sub.pendingPriceCents,
    effectiveAt: sub.pendingChangeAt.toISOString(),
  };
}

export async function getPendingChange(memberId: string): Promise<PendingChangeView | null> {
  const sub = await loadSub(memberId);
  if (!sub?.pendingPlanId) return null;
  const plan = await getPrisma().membershipPlan.findUnique({ where: { id: sub.pendingPlanId } });
  return pendingView(sub, plan);
}

async function hasCardOnFile(memberId: string): Promise<boolean> {
  const pm = await getPrisma().paymentMethod.findFirst({ where: { memberId, status: { not: "EXPIRED" }, squareCardId: { not: null } }, select: { id: true } });
  return Boolean(pm);
}

/**
 * Upgrade or downgrade? Decided by what the member pays. When that comes out the
 * same (a complimentary membership is $0 on every plan), the plans' regular
 * prices decide, so Noonan to Tin Cup is still an upgrade.
 */
export function changeDirection(netDeltaCents: number, regularDeltaCents: number): "upgrade" | "downgrade" {
  if (netDeltaCents !== 0) return netDeltaCents > 0 ? "upgrade" : "downgrade";
  return regularDeltaCents > 0 ? "upgrade" : "downgrade";
}

/** Sales tax on an upgrade's prorated charge: the same rounding the invoice uses. */
export function upgradeTaxCents(proratedCents: number, taxRateBps: number): number {
  return proratedCents > 0 && taxRateBps > 0 ? Math.round((proratedCents * taxRateBps) / 10_000) : 0;
}

export async function previewChange(
  memberId: string,
  input: { planId?: string | null; guestCount: number },
  now = new Date(),
  opts: { allowCancelOffer?: boolean } = {},
): Promise<ChangePreview> {
  const prisma = getPrisma();
  const sub = await loadSub(memberId);
  if (!sub) throw new PortalError("You don't have an active membership");
  const targetPlanId = input.planId || sub.planId;
  const target = await prisma.membershipPlan.findUnique({ where: { id: targetPlanId } });
  if (!target || target.archived) throw new PortalError("That plan isn't available");
  if (target.productType !== "RECURRING") throw new PortalError("Only monthly memberships can be changed here");
  // Stay-with-us plans can't be picked from the plan list: only the cancellation flow or a team member applies them.
  if (target.cancelOfferOnly && target.id !== sub.planId && !opts.allowCancelOffer) throw new PortalError("That plan isn't available");
  const guestCount = Math.max(0, Math.floor(Number(input.guestCount) || 0));
  if (guestCount > maxGuestsFor(target)) throw new PortalError(`${target.name} allows up to ${maxGuestsFor(target)} guest${maxGuestsFor(target) === 1 ? "" : "s"}`);

  const { discounts, legacyPromo } = await standingDiscount(memberId, sub);
  const targetDiscounts = await standingDiscountsOn(memberId, sub, target.id, discounts);
  const price = priceFor(sub, target, guestCount, discounts, legacyPromo, targetDiscounts);
  const delta = price.netPriceCents - price.currentNetCents;
  const kind: ChangePreview["kind"] =
    target.id === sub.planId && guestCount === sub.guestCount
      ? "none"
      : changeDirection(delta, target.priceCents + guestCentsFor(target, guestCount) - (sub.plan.priceCents + guestCentsFor(sub.plan, sub.guestCount)));

  let requestReason: string | null = null;
  if (sub.billedToMemberId) throw new PortalError("Your membership is part of a family plan and is managed by the account holder.");
  if (isMigrationFrozen()) requestReason = "Online plan changes open soon — for now a team member will apply this for you.";
  else if (!ACTIVE_FOR_CHANGE.has(sub.status)) requestReason = sub.status === "FROZEN" ? "Your membership is frozen. Ask the front desk to resume it before changing plans." : sub.status === "CANCEL_SCHEDULED" ? "Your membership is set to end. Ask the front desk to undo the cancellation first." : sub.status === "PENDING" ? "Your first payment hasn't cleared yet." : "This membership can't be changed online.";
  else if (sub.plan.productType !== "RECURRING") requestReason = "Day passes can't be changed online.";

  const period = currentPeriod(sub, now);
  let dueTodayCents = 0;
  let proration: ChangePreview["proration"] = null;
  let periodDiscount: ChangePreview["periodDiscount"] = null;
  if (kind === "upgrade" && period) {
    const r = computeProrationCents({ currentPriceCents: price.currentNetCents, newPriceCents: price.netPriceCents, periodStart: period.start, periodEnd: period.end, changeDate: now });
    dueTodayCents = Math.max(0, r.deltaCents);
    proration = { remainingDays: r.remainingDays, totalDays: r.totalDays, periodEnd: period.end.toISOString() };
    // A discount on this period (e.g. half off the first month) applies to the upgrade too.
    const found = dueTodayCents > 0 ? await currentPeriodDiscount(sub, period, legacyPromo ? [legacyPromo] : discounts).catch(() => null) : null;
    if (found) {
      const discounted = computeProrationCents({
        currentPriceCents: withPeriodDiscount(price.currentNetCents, found.discounts),
        newPriceCents: withPeriodDiscount(price.netPriceCents, found.discounts),
        periodStart: period.start,
        periodEnd: period.end,
        changeDate: now,
      });
      const due = Math.min(dueTodayCents, Math.max(0, discounted.deltaCents));
      if (due < dueTodayCents) {
        periodDiscount = { label: found.label, savedCents: dueTodayCents - due, fullCents: dueTodayCents };
        dueTodayCents = due;
      }
    }
  }
  // Sales tax where the club charges it (Louisville). No card fee is added to an upgrade.
  let taxCents = 0;
  if (dueTodayCents > 0) {
    const loc = await prisma.location.findUnique({ where: { id: sub.locationId }, select: { taxRateBps: true } });
    taxCents = upgradeTaxCents(dueTodayCents, loc?.taxRateBps ?? 0);
    dueTodayCents += taxCents;
  }
  const effectiveAt = kind === "upgrade" ? now.toISOString() : kind === "downgrade" ? (sub.nextInvoiceDate ?? sub.paidThroughDate)?.toISOString() ?? null : null;
  const hasCard = await hasCardOnFile(memberId);
  const pendingPlan = sub.pendingPlanId ? await prisma.membershipPlan.findUnique({ where: { id: sub.pendingPlanId } }) : null;
  const all = targetDiscounts.length ? targetDiscounts : legacyPromo ? [legacyPromo] : [];

  return {
    mode: requestReason ? "request" : "self-service",
    requestReason,
    current: { planId: sub.planId, planName: sub.plan.name, displayName: membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType), guestCount: sub.guestCount, netPriceCents: price.currentNetCents, billingCadence: sub.billingCadence },
    target: { planId: target.id, planName: target.name, displayName: membershipDisplayName(target.name, guestCount, target.productType), guestCount, netPriceCents: price.netPriceCents, billingCadence: target.billingCadence },
    kind,
    deltaPerPeriodCents: delta,
    dueTodayCents,
    taxCents,
    periodDiscount,
    proration,
    effectiveAt,
    hasCard,
    requiresCard: kind === "upgrade" && dueTodayCents > 0,
    discount: all.length ? { label: all.map((d) => promoTagLabel(d)).join(" + "), name: all.map((d) => d.name).join(", ") } : null,
    pendingChange: pendingView(sub, pendingPlan),
  };
}

/**
 * The memberships a member can switch to, each with what it costs and when it starts:
 * an upgrade starts today for the prorated difference, a downgrade at the next renewal.
 * Guests carry over where the new plan allows them. Empty when there is nothing to switch
 * (no membership, a family member's plan, a day pass).
 */
export async function listSwitchOptions(memberId: string, now = new Date()): Promise<SwitchOption[]> {
  const sub = await loadSub(memberId);
  if (!sub || sub.billedToMemberId || sub.plan.productType !== "RECURRING") return [];
  const { plans } = await listSelfServicePlans(memberId);
  const built = await Promise.all(plans.map(async (plan): Promise<SwitchOption | null> => {
    const guestCount = plan.id === sub.planId ? sub.guestCount : Math.min(sub.guestCount, plan.maxGuests);
    try {
      const preview = await previewChange(memberId, { planId: plan.id, guestCount }, now);
      return {
        planId: plan.id,
        name: preview.target.displayName,
        description: plan.description,
        guestCount,
        netPriceCents: preview.target.netPriceCents,
        billingCadence: preview.target.billingCadence,
        kind: preview.kind,
        mode: preview.mode,
        dueTodayCents: preview.dueTodayCents,
        taxCents: preview.taxCents,
        periodDiscountLabel: preview.periodDiscount?.label ?? null,
        effectiveAt: preview.kind === "downgrade" ? preview.effectiveAt : null,
      };
    } catch {
      // A plan this member can't move to is simply not listed.
      return null;
    }
  }));
  const options = built.filter((o): o is SwitchOption => o !== null);
  return options.some((o) => o.kind !== "none") ? options : [];
}

export type ApplyResult =
  | { applied: "now"; displayName: string; chargedCents: number; invoiceId: string | null }
  | { applied: "scheduled"; displayName: string; effectiveAt: string };

function fmtMoney(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}
function fmtDateLong(iso: string | null) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function emitPlanChangeEvent(opts: {
  preview: ChangePreview;
  applied: "now" | "scheduled";
  memberId: string;
  locationId: string;
  organizationId: string | null;
  subscriptionId: string;
  chargedCents: number;
  invoiceId?: string | null;
  actorAdminId?: string | null;
}) {
  const { preview } = opts;
  const due = fmtDateLong(preview.effectiveAt);
  const changeSummary =
    opts.applied === "scheduled"
      ? `You keep ${preview.current.displayName} through ${due}. Nothing is charged today.`
      : opts.chargedCents > 0
        ? `We charged ${fmtMoney(opts.chargedCents)} today for the rest of this period.`
        : "No extra charge today.";
  void emitMemberEvent(opts.applied === "scheduled" ? "membership.downgrade-scheduled" : "membership.plan-changed", {
    memberId: opts.memberId,
    locationId: opts.locationId,
    organizationId: opts.organizationId,
    actorAdminId: opts.actorAdminId ?? null,
    refs: { subscriptionId: opts.subscriptionId, invoiceId: opts.invoiceId ?? undefined },
    vars: {
      planName: preview.target.displayName,
      previousPlan: preview.current.displayName,
      newPrice: `${fmtMoney(preview.target.netPriceCents)} / ${preview.target.billingCadence.toLowerCase()}`,
      changeSummary,
      dueDate: due,
      amount: opts.chargedCents > 0 ? fmtMoney(opts.chargedCents) : "",
    },
  });
}

/** Apply a previewed change. Throws PortalError with a member-friendly message on any problem. */
export async function applyChange(
  memberId: string,
  input: { planId?: string | null; guestCount: number },
  opts?: { force?: boolean; actorId?: string },
): Promise<ApplyResult> {
  const prisma = getPrisma();
  const now = new Date();
  const preview = await previewChange(memberId, input, now, { allowCancelOffer: Boolean(opts?.force) });
  if (preview.mode === "request" && !opts?.force) throw new PortalError(preview.requestReason ?? "This change needs a team member", 409);
  if (preview.kind === "none") throw new PortalError("That's already your current plan");

  const sub = (await loadSub(memberId))!;
  const target = (await prisma.membershipPlan.findUnique({ where: { id: preview.target.planId } }))!;
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, firstName: true, lastName: true, organizationId: true, locationId: true, location: { select: { slug: true } } } });
  if (!member) throw new PortalError("Member not found", 404);
  const { discounts, legacyPromo } = await standingDiscount(memberId, sub);
  const price = priceFor(sub, target, preview.target.guestCount, discounts, legacyPromo, await standingDiscountsOn(memberId, sub, target.id, discounts));
  const displayName = preview.target.displayName;
  const name = `${member.firstName} ${member.lastName}`.trim();

  if (preview.kind === "downgrade") {
    const effectiveAt = preview.effectiveAt ? new Date(preview.effectiveAt) : null;
    if (!effectiveAt) {
      // No renewal date on file: apply immediately (nothing to protect).
      await applySubscriptionChange(sub, target, preview.target.guestCount, price.storedPriceCents, price.guestCents, memberId);
      emitPlanChangeEvent({ preview, applied: "now", memberId, locationId: member.locationId, organizationId: member.organizationId, subscriptionId: sub.id, chargedCents: 0, actorAdminId: opts?.actorId ?? null });
      await notifyStaff(member, sub.id, `Plan change · ${name}`, `${name} switched from ${preview.current.displayName} to ${displayName} (${fmtMoney(price.netPriceCents)}/${sub.billingCadence.toLowerCase()})${opts?.force ? "" : " via the clubhouse"}.`);
      return { applied: "now", displayName, chargedCents: 0, invoiceId: null };
    }
    await prisma.membershipSubscription.update({
      where: { id: sub.id },
      data: { pendingPlanId: target.id, pendingGuestCount: preview.target.guestCount, pendingPriceCents: price.storedPriceCents, pendingChangeAt: effectiveAt },
    });
    void audit({ organizationId: member.organizationId, actorId: opts?.actorId, actorRole: opts?.force ? "ADMIN" : "MEMBER", action: "membership.plan-change", entityType: "MembershipSubscription", entityId: sub.id, metadata: { via: opts?.force ? "admin" : "portal", memberId, scheduled: true, effectiveAt, planId: target.id, guestCount: preview.target.guestCount, priceCents: price.storedPriceCents } });
    emitPlanChangeEvent({ preview, applied: "scheduled", memberId, locationId: member.locationId, organizationId: member.organizationId, subscriptionId: sub.id, chargedCents: 0, actorAdminId: opts?.actorId ?? null });
    await notifyStaff(member, sub.id, `Scheduled plan change · ${name}`, `${name} scheduled a change from ${preview.current.displayName} to ${displayName} (${fmtMoney(price.netPriceCents)}/${sub.billingCadence.toLowerCase()}) effective ${effectiveAt.toLocaleDateString("en-US")}${opts?.force ? "" : " via the clubhouse"}.`);
    return { applied: "scheduled", displayName, effectiveAt: effectiveAt.toISOString() };
  }

  // Upgrade: collect the prorated difference first, then switch.
  let invoiceId: string | null = null;
  let charged = 0;
  if (preview.dueTodayCents > 0) {
    if (!preview.hasCard) throw new PortalError("Add a card to your account first, then try again.", 402);
    const upgradeLocation = await prisma.location.findUnique({ where: { id: sub.locationId }, select: { taxRateBps: true } });
    const inv = await createInvoice(
      {
        organizationId: member.organizationId,
        locationId: member.locationId,
        memberId,
        // Deliberately not linked to the subscription so paying it doesn't extend paidThroughDate.
        description: `Upgrade to ${displayName} — prorated for the rest of your current period`,
        dueDate: now,
        // A discount on the current period (e.g. half off the first month) carries over to the upgrade.
        lines: [{ description: `Prorated upgrade: ${preview.current.displayName} → ${displayName} (${preview.proration?.remainingDays ?? 0} of ${preview.proration?.totalDays ?? 0} days)`, unitCents: preview.periodDiscount?.fullCents ?? preview.dueTodayCents - preview.taxCents }],
        discountCents: preview.periodDiscount?.savedCents,
        // Sales tax as on every other membership charge at this club; no card fee on an upgrade.
        taxRateBps: upgradeLocation?.taxRateBps ?? 0,
        adminNotes: `${opts?.force ? "Upgrade applied by a team member." : "Self-service upgrade from the clubhouse portal."}${preview.periodDiscount ? ` This period's discount (${preview.periodDiscount.label}) applied to the upgrade.` : ""}`,
      },
      undefined,
    );
    invoiceId = inv.id;
    try {
      await chargeInvoiceWithDefaultCard(inv.id);
      charged = preview.dueTodayCents;
    } catch (err) {
      await writeOffInvoice(inv.id, { reason: "Self-service upgrade: card charge failed" }).catch(() => undefined);
      const msg = err instanceof Error ? err.message : "Card declined";
      throw new PortalError(`We couldn't charge your card on file (${msg}). Update your card and try again.`, 402);
    }
  }

  await applySubscriptionChange(sub, target, preview.target.guestCount, price.storedPriceCents, price.guestCents, memberId);

  emitPlanChangeEvent({ preview, applied: "now", memberId, locationId: member.locationId, organizationId: member.organizationId, subscriptionId: sub.id, chargedCents: charged, invoiceId, actorAdminId: opts?.actorId ?? null });
  await notifyStaff(member, sub.id, `Plan upgrade · ${name}`, `${name} upgraded from ${preview.current.displayName} to ${displayName} (${fmtMoney(price.netPriceCents)}/${sub.billingCadence.toLowerCase()})${opts?.force ? "" : " via the clubhouse"}${charged ? ` and paid ${fmtMoney(charged)} prorated` : ""}.`);
  return { applied: "now", displayName, chargedCents: charged, invoiceId };
}

export async function cancelPendingChange(memberId: string) {
  const prisma = getPrisma();
  const sub = await loadSub(memberId);
  if (!sub?.pendingPlanId) throw new PortalError("There's no scheduled change to cancel");
  await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { pendingPlanId: null, pendingGuestCount: null, pendingPriceCents: null, pendingChangeAt: null } });
  void audit({ actorRole: "MEMBER", action: "membership.plan-change", entityType: "MembershipSubscription", entityId: sub.id, metadata: { via: "portal", memberId, scheduledChangeCancelled: true } });
  return { ok: true };
}

export async function applySubscriptionChange(sub: SubWithPlan, target: MembershipPlan, guestCount: number, priceCents: number, guestCents: number, memberId: string) {
  const prisma = getPrisma();
  await prisma.membershipSubscription.update({
    where: { id: sub.id },
    data: {
      planId: target.id,
      priceCents,
      guestCount,
      guestCents,
      billingCadence: target.billingCadence,
      // Extra-visit charges only count visits made from here on.
      ...(target.id !== sub.planId ? { planChangedAt: new Date() } : {}),
      pendingPlanId: null,
      pendingGuestCount: null,
      pendingPriceCents: null,
      pendingChangeAt: null,
    },
  });
  await prisma.member.update({ where: { id: sub.memberId }, data: { membershipType: membershipDisplayName(target.name, guestCount, target.productType) } }).catch(() => undefined);
  void audit({
    actorRole: "MEMBER",
    action: "membership.plan-change",
    entityType: "MembershipSubscription",
    entityId: sub.id,
    before: { planId: sub.planId, priceCents: sub.priceCents, guestCount: sub.guestCount },
    after: { planId: target.id, priceCents, guestCount },
    metadata: { via: "portal", memberId },
  });
  const desired = await computeDesiredAccessState(sub.memberId);
  void applyAccessState(sub.memberId, desired);
}

/**
 * Called by recurring billing before issuing a period's invoice. Applies the
 * scheduled downgrade when its effective date has arrived.
 */
export async function applyPendingChangeIfDue(subscriptionId: string, asOf: Date): Promise<boolean> {
  const prisma = getPrisma();
  const sub = await prisma.membershipSubscription.findUnique({ where: { id: subscriptionId }, include: { plan: true } });
  if (!sub?.pendingPlanId || !sub.pendingChangeAt || sub.pendingGuestCount == null || sub.pendingPriceCents == null) return false;
  if (sub.pendingChangeAt.getTime() > asOf.getTime()) return false;
  const target = await prisma.membershipPlan.findUnique({ where: { id: sub.pendingPlanId } });
  if (!target) {
    await prisma.membershipSubscription.update({ where: { id: sub.id }, data: { pendingPlanId: null, pendingGuestCount: null, pendingPriceCents: null, pendingChangeAt: null } });
    return false;
  }
  const previous = membershipDisplayName(sub.plan.name, sub.guestCount, sub.plan.productType);
  const next = membershipDisplayName(target.name, sub.pendingGuestCount, target.productType);
  await applySubscriptionChange(sub, target, sub.pendingGuestCount, sub.pendingPriceCents, guestCentsFor(target, sub.pendingGuestCount), sub.memberId);
  const loc = await prisma.member.findUnique({ where: { id: sub.memberId }, select: { locationId: true, organizationId: true } });
  void emitMemberEvent("membership.plan-changed", {
    memberId: sub.memberId,
    locationId: loc?.locationId,
    organizationId: loc?.organizationId,
    refs: { subscriptionId: sub.id },
    vars: {
      planName: next,
      previousPlan: previous,
      newPrice: `$${(sub.pendingPriceCents / 100).toFixed(2)}`,
      changeSummary: `Your scheduled change to ${next} is now in effect.`,
      dueDate: asOf.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      amount: "",
    },
  });
  return true;
}

async function notifyStaff(member: { id: string; organizationId: string | null; locationId: string; location: { slug: string } | null }, subscriptionId: string, title: string, body: string) {
  await adminNotify({
    organizationId: member.organizationId ?? undefined,
    locationId: member.locationId,
    kind: "membership.plan-change",
    severity: "INFO",
    title,
    body,
    link: member.location ? adminRoutes.loc.members.detailTab(member.location.slug, member.id, "memberships") : undefined,
    data: { memberId: member.id, subscriptionId },
  }).catch(() => undefined);
}
