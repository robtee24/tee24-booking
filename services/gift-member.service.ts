/**
 * Gift certificates as they show against people in the members list: who was given one,
 * who bought one, and whether it has been redeemed.
 *
 * A gift is tied to a mobile number, not to a member record, so it is matched here:
 *  - received: the gift was redeemed onto this member, or was bought for this member's number;
 *  - given:    the gift was bought with this member's email address or mobile number.
 * Kept apart from gift.service.ts so the members list doesn't pull in the gift checkout.
 */
import { getPrisma } from "@/lib/db";
import { certificateNumber, giftSummary } from "@/lib/gift";

export type MemberGiftState = "WAITING" | "REDEEMED" | "EXPIRED" | "CANCELLED";

export type MemberGiftNote = {
  id: string;
  /** "GC-1042" */
  number: string;
  /** received = bought for this person. given = this person bought it for someone else. */
  role: "received" | "given";
  /** The other person: who bought it (received) or who it is for (given). */
  otherName: string;
  /** "3 months of The Tin Cup + Guest" */
  what: string;
  state: MemberGiftState;
  redeemedAt: Date | null;
  /** Redeemed onto a membership they already had: what is still to come off their payments. Null otherwise. */
  leftCents: number | null;
};

type Person = { id: string; locationId: string; email: string | null; phone: string | null };

const last10 = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").slice(-10);
const lower = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();

function stateOf(g: { status: string; expiresAt: Date | null }, now: Date): MemberGiftState | null {
  if (g.status === "REDEEMED") return "REDEEMED";
  if (g.status === "PAID") return g.expiresAt && g.expiresAt < now ? "EXPIRED" : "WAITING";
  if (g.status === "REFUNDED" || g.status === "VOID") return "CANCELLED";
  return null; // PENDING: never paid for
}

async function giftsAt(locationIds: string[]) {
  if (!locationIds.length) return [];
  return getPrisma().giftCertificate.findMany({
    where: { locationId: { in: locationIds }, status: { in: ["PAID", "REDEEMED", "REFUNDED", "VOID"] } },
    orderBy: { createdAt: "desc" },
    take: 5000,
    select: {
      id: true, number: true, locationId: true, planName: true, productType: true, guestCount: true, months: true,
      recipientName: true, recipientPhone: true, buyerName: true, buyerEmail: true, buyerPhone: true,
      status: true, expiresAt: true, redeemedAt: true, redeemedMemberId: true, redeemedAs: true, creditCents: true,
    },
  });
}

/** The gifts to show against each of these people (newest first). People with none are left out of the map. */
export async function giftsForMembers(people: Person[], now = new Date()): Promise<Map<string, MemberGiftNote[]>> {
  const out = new Map<string, MemberGiftNote[]>();
  if (!people.length) return out;
  const gifts = await giftsAt([...new Set(people.map((p) => p.locationId))]);
  if (!gifts.length) return out;
  for (const p of people) {
    const phone = last10(p.phone);
    const email = lower(p.email);
    const notes: MemberGiftNote[] = [];
    for (const g of gifts) {
      if (g.locationId !== p.locationId) continue;
      const state = stateOf(g, now);
      if (!state) continue;
      // Once redeemed it belongs to whoever redeemed it, even if their number has changed since.
      const received = g.redeemedMemberId ? g.redeemedMemberId === p.id : phone.length === 10 && last10(g.recipientPhone) === phone;
      const given = !received && ((!!email && lower(g.buyerEmail) === email) || (phone.length === 10 && last10(g.buyerPhone) === phone));
      if (!received && !given) continue;
      notes.push({
        id: g.id,
        number: certificateNumber(g.number),
        role: received ? "received" : "given",
        otherName: received ? g.buyerName : g.recipientName,
        what: giftSummary(g).replace(" for you and ", " with "),
        state,
        redeemedAt: g.redeemedAt,
        leftCents: state === "REDEEMED" && g.redeemedAs === "CREDIT" ? g.creditCents : null,
      });
    }
    if (notes.length) out.set(p.id, notes);
  }
  return out;
}

/** Everyone at these locations who has been given or has bought a gift certificate (for the members list filter). */
export async function memberIdsWithGifts(locationIds: string[]): Promise<string[]> {
  const gifts = await giftsAt(locationIds);
  if (!gifts.length) return [];
  const redeemedBy = new Set(gifts.map((g) => g.redeemedMemberId).filter((v): v is string => !!v));
  const emails = [...new Set(gifts.map((g) => lower(g.buyerEmail)).filter(Boolean))];
  const phones = [...new Set(gifts.flatMap((g) => [g.redeemedMemberId ? "" : last10(g.recipientPhone), last10(g.buyerPhone)]).filter((d) => d.length === 10))];
  const rows = await getPrisma().$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Member"
    WHERE "locationId" = ANY(${locationIds})
      AND "mergedIntoId" IS NULL
      AND (
        "id" = ANY(${[...redeemedBy]})
        OR LOWER("email") = ANY(${emails})
        OR RIGHT(regexp_replace(COALESCE("phone", ''), '\\D', '', 'g'), 10) = ANY(${phones})
      )`;
  return rows.map((r) => r.id);
}
