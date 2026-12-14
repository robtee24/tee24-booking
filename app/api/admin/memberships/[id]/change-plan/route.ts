import { NextRequest, NextResponse } from "next/server";
import { assertCan, can } from "@/lib/permissions";
import { applyChange, listSelfServicePlans, previewChange } from "@/services/portal-membership.service";
import { describeDiscount, listDiscounts } from "@/services/discount.service";
import { parseSwitchDiscounts, switchDiscountLabel } from "@/lib/switch-discounts";
import { parseSwitchStart } from "@/lib/switch-start";
import { apiError, readJson } from "@/app/api/admin/members/_shared";
import { requireSubscriptionApi } from "../_guard";

export const dynamic = "force-dynamic";

/** Discounts a team member can pick for a switch: in force today, and not one made for a single member. */
async function discountOptions(organizationId: string | null) {
  const now = new Date();
  const all = await listDiscounts(organizationId);
  return all
    .filter((d) => d.active && !(d.startsAt && d.startsAt > now) && !(d.endsAt && d.endsAt < now) && !d.code.startsWith("CUSTOM-"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({
      id: d.id,
      code: d.code,
      name: d.name,
      label: switchDiscountLabel({ type: d.type === "PERCENT" ? "PERCENT" : "FIXED", value: d.value }),
      terms: describeDiscount(d),
      /** A first-payment discount can only be used as a signup discount. */
      oneTime: d.scope === "ONE_TIME",
      /** Empty means every plan. */
      planIds: d.planRestrictions.map((r) => r.planId),
    }));
}

/**
 * GET /api/admin/memberships/[id]/change-plan?planId=&guestCount=&discounts=<json>&starts=&startDate=
 * Live preview (same engine as the clubhouse). Staff can apply even while MIGRATION_FREEZE is on.
 * `discounts` is the list a team member is adding to the switch (see lib/switch-discounts.ts).
 * `starts` is when it takes effect: auto (default) | now | period | date, with `startDate` (YYYY-MM-DD)
 * for "date" (see lib/switch-start.ts).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  try {
    const sp = req.nextUrl.searchParams;
    const planId = sp.get("planId") || null;
    const guestCount = Number(sp.get("guestCount") ?? 0);
    const rawDiscounts = sp.get("discounts");
    let adjustments: ReturnType<typeof parseSwitchDiscounts> = [];
    if (rawDiscounts) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawDiscounts);
      } catch {
        return NextResponse.json({ error: "Discounts could not be read" }, { status: 400 });
      }
      adjustments = parseSwitchDiscounts(parsed);
    }
    const canDiscount = can(g.actor, "discount.apply", { locationId: g.sub.locationId });
    if (adjustments.length) assertCan(g.actor, "discount.apply", { locationId: g.sub.locationId });
    const start = parseSwitchStart(sp.get("starts"), sp.get("startDate"));
    const [{ plans }, preview, options] = await Promise.all([
      listSelfServicePlans(g.sub.memberId, { includeCancelOffer: true }),
      previewChange(g.sub.memberId, { planId, guestCount: Number.isFinite(guestCount) ? guestCount : 0 }, new Date(), { allowCancelOffer: true, adjustments, start }),
      canDiscount ? discountOptions(g.sub.organizationId) : [],
    ]);
    return NextResponse.json({ ok: true, preview, plans, canDiscount, discountOptions: options });
  } catch (e) {
    return apiError(e);
  }
}

/**
 * POST /api/admin/memberships/[id]/change-plan { newPlanId | planId, guestCount, discounts?, starts?, startDate? }
 * Upgrades charge the prorated difference now; downgrades schedule for the next renewal.
 * `discounts`: signup ones come off today's charge, ongoing ones off every renewal.
 * `starts`: now (today, whichever way the price goes) | period (backdated to the start of the
 * current billing period) | date (backdated to `startDate`). Left out: the rule above.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const g = await requireSubscriptionApi(id);
  if (!g.ok) return g.response;
  const body = await readJson(req);
  try {
    assertCan(g.actor, "membership.subscribe", { locationId: g.sub.locationId });
    const planId = String(body.newPlanId ?? body.planId ?? "");
    if (!planId) return NextResponse.json({ error: "newPlanId required" }, { status: 400 });
    const guestCount = body.guestCount === undefined || body.guestCount === null || body.guestCount === "" ? 0 : Number(body.guestCount);
    if (!Number.isInteger(guestCount) || guestCount < 0) return NextResponse.json({ error: "guestCount must be a whole number" }, { status: 400 });
    const adjustments = parseSwitchDiscounts(body.discounts);
    if (adjustments.length) assertCan(g.actor, "discount.apply", { locationId: g.sub.locationId });
    const start = parseSwitchStart(body.starts, body.startDate);
    const result = await applyChange(g.sub.memberId, { planId, guestCount }, { force: true, actorId: g.admin.id, adjustments, start });
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return apiError(e);
  }
}
