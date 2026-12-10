// services/discount-audit.service.ts
//
// "Is anyone set up to be discounted twice?"
//
// A live membership is stored at its price BEFORE the member's standing
// discounts (legacy rate, military, family…); billing takes those discounts
// off every invoice. If a membership is instead stored at an already-reduced
// price while the member still holds a standing discount, the discount comes
// off a second time. Nothing in the console writes that combination, but an
// import or a hand edit can — this check finds it wherever it came from.
import { getPrisma } from "@/lib/db";
import type { Discount } from "@prisma/client";
import { findRecurringDiscountsForMembers, stackedDiscountCents } from "@/services/discount.service";
import { RECURRING_MEMBERSHIP_WHERE } from "@/services/recurring-billing.service";

const LIVE = ["ACTIVE", "FROZEN", "CANCEL_SCHEDULED", "PAST_DUE"];

export type DoubleDiscountRisk = {
  subscriptionId: string;
  memberId: string;
  memberName: string;
  locationSlug: string | null;
  planName: string;
  /** What the membership is stored at. */
  storedCents: number;
  /** The plan's price plus the membership's guest add-on. */
  listCents: number;
  /** What billing would charge: stored price less the standing discounts. */
  netCents: number;
  discountCodes: string[];
};

/** Stored below list price, and a standing discount would still come off it. */
export function isDoubleDiscountRisk(input: { priceCents: number; listCents: number; discounts: Pick<Discount, "type" | "value">[] }): boolean {
  return input.priceCents > 0 && input.priceCents < input.listCents && stackedDiscountCents(input.discounts, input.priceCents) > 0;
}

export async function findDoubleDiscountRisks(): Promise<DoubleDiscountRisk[]> {
  const prisma = getPrisma();
  const holders = await prisma.discountApplication.findMany({ where: { invoiceId: null, memberId: { not: null } }, select: { memberId: true }, distinct: ["memberId"] });
  const memberIds = holders.map((h) => h.memberId).filter((x): x is string => !!x);
  if (!memberIds.length) return [];

  const [subs, discountsFor] = await Promise.all([
    prisma.membershipSubscription.findMany({
      where: { memberId: { in: memberIds }, status: { in: LIVE }, ...RECURRING_MEMBERSHIP_WHERE },
      select: {
        id: true, memberId: true, planId: true, priceCents: true, guestCents: true,
        plan: { select: { name: true, priceCents: true } },
        member: { select: { firstName: true, lastName: true, location: { select: { slug: true } } } },
      },
    }),
    findRecurringDiscountsForMembers(memberIds),
  ]);

  const out: DoubleDiscountRisk[] = [];
  for (const s of subs) {
    const discounts = discountsFor(s.memberId, s.planId);
    const listCents = s.plan.priceCents + (s.guestCents ?? 0);
    if (!isDoubleDiscountRisk({ priceCents: s.priceCents, listCents, discounts })) continue;
    out.push({
      subscriptionId: s.id,
      memberId: s.memberId,
      memberName: `${s.member.firstName} ${s.member.lastName}`.trim(),
      locationSlug: s.member.location?.slug ?? null,
      planName: s.plan.name,
      storedCents: s.priceCents,
      listCents,
      netCents: s.priceCents - stackedDiscountCents(discounts, s.priceCents),
      discountCodes: discounts.map((d) => d.code),
    });
  }
  return out.sort((a, b) => a.memberName.localeCompare(b.memberName));
}
