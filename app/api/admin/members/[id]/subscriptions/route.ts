import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/db";
import { assertCan, can } from "@/lib/permissions";
import { isSquareConfigured } from "@/lib/square";
import { readAddMembershipBody } from "@/lib/add-membership";
import { addMembership } from "@/services/add-membership.service";
import { retryCardForMember } from "@/services/billing.service";
import { findRecurringDiscountsForMember, stackedDiscountCents, staffDiscountOptions } from "@/services/discount.service";
import { getSubscriptionVisits, type SubscriptionVisits } from "@/services/visit-allowance.service";
import { apiError, readJson, requireMemberApi } from "../../_shared";
import { isRecurringMembership, membershipDisplayName, promoTagLabel } from "@/lib/membership-pricing";

export const dynamic = "force-dynamic";

/** GET /api/admin/members/[id]/subscriptions — all subscriptions (current + past) + available plans */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  const prisma = getPrisma();
  const [subscriptions, plans] = await Promise.all([
    prisma.membershipSubscription.findMany({ where: { memberId: id }, include: { plan: true }, orderBy: { startDate: "desc" } }),
    prisma.membershipPlan.findMany({
      where: { archived: false, OR: [{ organizationId: g.location.organizationId }, { organizationId: null }] },
      orderBy: { name: "asc" },
      select: { id: true, name: true, priceCents: true, signupFeeCents: true, billingCadence: true, productType: true, category: true, durationDays: true, allowedLocations: true, guestAddonCents: true, maxGuests: true, dayPassGuestPricing: true, visitsPerPeriod: true, visitPeriod: true },
    }),
  ]);
  const visible = plans.filter((p) => !p.allowedLocations || p.allowedLocations.split(",").map((s) => s.trim()).includes(g.location.id));
  // Attach the signup promo / standing discount (e.g. 25% military/senior) so the UI can tag it.
  const promoIds = [...new Set(subscriptions.map((s) => s.promoDiscountId).filter((x): x is string => !!x))];
  const promos = promoIds.length ? await prisma.discount.findMany({ where: { id: { in: promoIds } }, select: { id: true, code: true, name: true, type: true, value: true } }) : [];
  const promoById = new Map(promos.map((d) => [d.id, { id: d.id, code: d.code, name: d.name, label: promoTagLabel(d) }]));
  // Scheduled self-service downgrades: resolve the target plan name for display.
  const pendingIds = [...new Set(subscriptions.map((s) => s.pendingPlanId).filter((x): x is string => !!x))];
  const pendingPlans = pendingIds.length ? await prisma.membershipPlan.findMany({ where: { id: { in: pendingIds } }, select: { id: true, name: true, productType: true } }) : [];
  const pendingById = new Map(pendingPlans.map((p) => [p.id, p]));
  // Ongoing discounts on each live membership (signup promos, ones added on a switch) and what renewals come to with them.
  const LIVE = new Set(["ACTIVE", "PENDING", "FROZEN", "FREEZE_SCHEDULED", "CANCEL_SCHEDULED"]);
  const standingBySub = new Map<string, { discounts: { id: string; code: string; name: string; label: string }[]; netPriceCents: number }>();
  await Promise.all(subscriptions.filter((s) => LIVE.has(s.status) && isRecurringMembership(s.billingCadence, s.plan.productType)).map(async (s) => {
    const found = await findRecurringDiscountsForMember(id, s.planId);
    if (!found.length) return;
    standingBySub.set(s.id, {
      discounts: found.map((d) => ({ id: d.id, code: d.code, name: d.name, label: promoTagLabel(d) })),
      netPriceCents: Math.max(0, s.priceCents - stackedDiscountCents(found, s.priceCents)),
    });
  }));
  // Visit-based memberships (a limited plan, a day pass): visits used and left in the cycle they are in.
  const VISITS_FOR = new Set(["ACTIVE", "CANCEL_SCHEDULED", "COMP"]);
  const visitsBySub = new Map<string, SubscriptionVisits>();
  await Promise.all(subscriptions.filter((s) => VISITS_FOR.has(s.status) && (s.plan.visitsPerPeriod != null || s.plan.productType === "DAY_PASS")).map(async (s) => {
    const v = await getSubscriptionVisits(s.id).catch(() => null);
    if (v) visitsBySub.set(s.id, v);
  }));
  // For "Add membership": the discounts this team member may add, and the card a first payment would be charged to.
  const canDiscount = can(g.actor, "discount.apply", { locationId: g.member.locationId });
  const [discountOptions, card, squareReady] = await Promise.all([
    canDiscount ? staffDiscountOptions(g.location.organizationId) : [],
    retryCardForMember(id),
    isSquareConfigured(g.location.id),
  ]);
  return NextResponse.json({
    subscriptions: subscriptions.map((s) => {
      const pp = s.pendingPlanId ? pendingById.get(s.pendingPlanId) : null;
      return {
        ...s,
        promo: (s.promoDiscountId && promoById.get(s.promoDiscountId)) || null,
        standing: standingBySub.get(s.id) ?? null,
        visits: visitsBySub.get(s.id) ?? null,
        pendingChange: pp && s.pendingChangeAt && s.pendingGuestCount != null && s.pendingPriceCents != null
          ? { displayName: membershipDisplayName(pp.name, s.pendingGuestCount, pp.productType), priceCents: s.pendingPriceCents, effectiveAt: s.pendingChangeAt }
          : null,
      };
    }),
    plans: visible,
    canDiscount,
    discountOptions,
    card: card && squareReady ? { brand: card.brand, last4: card.last4 } : null,
  });
}

/**
 * POST /api/admin/members/[id]/subscriptions
 * { planId, startDate?, priceOverrideCents?, comp?, activate?, guestCount?, discounts?, firstPayment? }
 *
 * `firstPayment` (lib/add-membership.ts): charge (the card on file, today) | invoice (left open to be
 * collected) | none (nothing billed for the first period). Left out: none.
 * `discounts` (lib/switch-discounts.ts): signup ones come off the first invoice, ongoing ones off every invoice.
 *
 * Permission membership.subscribe (membership.comp for comp), plus discount.apply to add discounts.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireMemberApi(id);
  if (!g.ok) return g.response;
  try {
    const input = { memberId: id, ...readAddMembershipBody(await readJson(req)) };
    assertCan(g.actor, input.comp ? "membership.comp" : "membership.subscribe", { locationId: g.member.locationId });
    if (input.discounts?.length) assertCan(g.actor, "discount.apply", { locationId: g.member.locationId });
    const result = await addMembership(input, g.admin.id);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return apiError(e);
  }
}
