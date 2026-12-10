/**
 * Linking the cards Square already holds to the card rows the console imported.
 *
 * GymDesk billed through Square, so every member's customer and card on file
 * already exists in a Square account. The import brought the cards in as
 * display-only rows (no Square token), so the console cannot charge them. This
 * service finds each row's card in Square — the member's own location's account
 * first, the other connected accounts as the backup — and stores the token
 * together with the account that holds it.
 *
 * The matching rules live in `lib/square-card-match.ts` (pure, unit-tested).
 * Nothing here charges anything: it only records which card is which.
 *
 * Run from `scripts/link-square-cards.ts` (dry run by default).
 */
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { credsFromLocationRow, invalidateSquareCreds, squareListAllCards, squareListAllCustomers, squareListLocations } from "@/lib/square";
import { pickDefaultAfterLinking, planCardLinks, type CardLinkPlanRow, type MatchAccount } from "@/lib/square-card-match";

export type LinkAccount = MatchAccount & { name: string; env: string; merchantName: string | null };

/** A plan row with what a person needs to read it. */
export type CardLinkReportRow = CardLinkPlanRow & {
  memberName: string;
  memberStatus: string;
  locationSlug: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
};

export type CardLinkPlan = {
  generatedAt: string;
  accounts: { locationId: string; slug: string; name: string; env: string; merchantId: string | null; merchantName: string | null; cards: number; customers: number }[];
  rows: CardLinkReportRow[];
};

/**
 * Every connected Square account with all of its cards and customers, read from
 * Square. The account id is asked from Square rather than read from the
 * database, so this works before and after it has been stored.
 */
export async function loadLinkAccounts(): Promise<LinkAccount[]> {
  const rows = await getPrisma().location.findMany({
    where: { squareAccessTokenEnc: { not: null } },
    select: { id: true, slug: true, name: true, squareEnv: true, squareApplicationId: true, squareLocationId: true, squareAccessTokenEnc: true, squareWebhookSignatureKeyEnc: true, squareMerchantName: true },
    orderBy: { slug: "asc" },
  });
  const accounts: LinkAccount[] = [];
  for (const row of rows) {
    // A connection we cannot read must stop the run: linking with one account
    // missing would send its members' cards to "not found" or to the wrong account.
    const creds = credsFromLocationRow(row);
    if (!creds) continue;
    const locations = await squareListLocations(creds);
    const merchantId = (locations.find((l) => l.id === creds.locationId) ?? locations[0])?.merchantId ?? null;
    const [cards, customers] = await Promise.all([squareListAllCards(creds), squareListAllCustomers(creds)]);
    accounts.push({ locationId: row.id, slug: row.slug, name: row.name, env: creds.env, merchantId, merchantName: row.squareMerchantName ?? null, cards, customers });
  }
  return accounts;
}

/** Work out what linking would do. Reads only. */
export async function buildCardLinkPlan(): Promise<CardLinkPlan> {
  const prisma = getPrisma();
  const accounts = await loadLinkAccounts();
  const members = await prisma.member.findMany({
    where: { paymentMethods: { some: { squareCardId: null, status: { not: "EXPIRED" } } } },
    select: {
      id: true,
      locationId: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      status: true,
      location: { select: { slug: true } },
      paymentMethods: { select: { id: true, memberId: true, brand: true, last4: true, expMonth: true, expYear: true, isDefault: true, status: true, squareCardId: true } },
    },
  });
  const linked = await prisma.paymentMethod.findMany({ where: { squareCardId: { not: null } }, select: { squareCardId: true } });
  const paymentMethods = members.flatMap((m) => m.paymentMethods);
  const rows = planCardLinks({ members, paymentMethods, accounts, linkedCardIds: linked.map((p) => p.squareCardId!) });

  const memberById = new Map(members.map((m) => [m.id, m]));
  const pmById = new Map(paymentMethods.map((p) => [p.id, p]));
  return {
    generatedAt: new Date().toISOString(),
    accounts: accounts.map((a) => ({ locationId: a.locationId, slug: a.slug, name: a.name, env: a.env, merchantId: a.merchantId, merchantName: a.merchantName, cards: a.cards.length, customers: a.customers.length })),
    rows: rows.map((r) => {
      const m = memberById.get(r.memberId)!;
      const pm = pmById.get(r.paymentMethodId)!;
      return { ...r, memberName: `${m.firstName} ${m.lastName}`.trim(), memberStatus: String(m.status), locationSlug: m.location.slug, brand: pm.brand, last4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear };
    }),
  };
}

export type CardLinkUndo = {
  appliedAt: string;
  /** Card rows that were given a Square token. */
  paymentMethodIds: string[];
  /** Members whose Square customer id was filled in (it was empty before). */
  memberIds: string[];
  /** Locations whose Square account id was filled in (it was empty before). */
  locationIds: string[];
  /** Members whose default card was moved to a card linked in this run. */
  defaults?: { memberId: string; previousDefaultIds: string[]; newDefaultId: string }[];
};

export type CardLinkResult = { linked: number; defaultsSwitched: number; skipped: { paymentMethodId: string; why: string }[]; undo: CardLinkUndo };

/** True once the migration that adds the account columns has been applied. */
export async function cardAccountColumnsExist(): Promise<boolean> {
  const rows = await getPrisma().$queryRaw<{ n: bigint }[]>`
    select count(*)::bigint as n from information_schema.columns
    where table_schema = 'public' and ((table_name = 'PaymentMethod' and column_name in ('squareMerchantId', 'squareCustomerId')) or (table_name = 'Location' and column_name = 'squareMerchantId'))`;
  return Number(rows[0]?.n ?? 0) === 3;
}

/**
 * Store the links a plan decided on. Only LINK_HOME / LINK_OTHER rows are
 * written; each is re-checked first, so a row that changed since the plan was
 * made is skipped rather than overwritten. Charges nothing.
 *
 * `switchDefaults`: for current (ACTIVE) members whose default card cannot be
 * charged, make a card linked in this run their default, so the card shown as
 * the default is the one that is billed.
 */
export async function applyCardLinkPlan(plan: CardLinkPlan, opts: { actorId?: string | null; switchDefaults?: boolean } = {}): Promise<CardLinkResult> {
  if (!(await cardAccountColumnsExist())) throw new Error("The database does not have the Square account columns yet — deploy the migration first.");
  const prisma = getPrisma();
  const undo: CardLinkUndo = { appliedAt: new Date().toISOString(), paymentMethodIds: [], memberIds: [], locationIds: [], defaults: [] };
  const skipped: CardLinkResult["skipped"] = [];

  for (const a of plan.accounts) {
    if (!a.merchantId) continue;
    const r = await prisma.location.updateMany({ where: { id: a.locationId, squareMerchantId: null }, data: { squareMerchantId: a.merchantId } });
    if (r.count) undo.locationIds.push(a.locationId);
  }

  for (const row of plan.rows) {
    if (row.outcome !== "LINK_HOME" && row.outcome !== "LINK_OTHER") continue;
    if (!row.squareCardId || !row.merchantId) {
      skipped.push({ paymentMethodId: row.paymentMethodId, why: "plan row has no Square card or account" });
      continue;
    }
    const why = await prisma.$transaction(async (tx) => {
      const pm = await tx.paymentMethod.findUnique({ where: { id: row.paymentMethodId }, select: { memberId: true, squareCardId: true } });
      if (!pm) return "card row no longer exists";
      if (pm.memberId !== row.memberId) return "card row now belongs to a different member";
      if (pm.squareCardId) return "card row was linked in the meantime";
      if (await tx.paymentMethod.findUnique({ where: { squareCardId: row.squareCardId! }, select: { id: true } })) return "that Square card was linked to another card row in the meantime";
      await tx.paymentMethod.update({ where: { id: row.paymentMethodId }, data: { squareCardId: row.squareCardId, squareMerchantId: row.merchantId, squareCustomerId: row.squareCustomerId ?? null } });
      undo.paymentMethodIds.push(row.paymentMethodId);
      // The member's own customer id is the one in their home account; fill it in
      // so a card they add later lands on the same Square customer.
      if (row.outcome === "LINK_HOME" && row.squareCustomerId) {
        const r = await tx.member.updateMany({ where: { id: row.memberId, squareCustomerId: null }, data: { squareCustomerId: row.squareCustomerId } });
        if (r.count) undo.memberIds.push(row.memberId);
      }
      return null;
    });
    if (why) skipped.push({ paymentMethodId: row.paymentMethodId, why });
  }

  invalidateSquareCreds();
  const linkedSet = new Set(undo.paymentMethodIds);
  const linkedRows = plan.rows.filter((r) => linkedSet.has(r.paymentMethodId));

  if (opts.switchDefaults) {
    const linkedNow = new Map(linkedRows.map((r) => [r.paymentMethodId, r.outcome === "LINK_HOME" ? ("HOME" as const) : ("OTHER" as const)]));
    const members = await prisma.member.findMany({
      where: { id: { in: [...new Set(linkedRows.map((r) => r.memberId))] }, status: "ACTIVE" },
      select: { id: true, paymentMethods: { select: { id: true, isDefault: true, status: true, squareCardId: true } } },
    });
    for (const m of members) {
      const pick = pickDefaultAfterLinking(m.paymentMethods.map((p) => ({ id: p.id, isDefault: p.isDefault, status: p.status, chargeable: Boolean(p.squareCardId), linkedNow: linkedNow.get(p.id) ?? null })));
      if (!pick) continue;
      await prisma.$transaction([
        prisma.paymentMethod.updateMany({ where: { memberId: m.id }, data: { isDefault: false } }),
        prisma.paymentMethod.update({ where: { id: pick }, data: { isDefault: true } }),
      ]);
      undo.defaults!.push({ memberId: m.id, previousDefaultIds: m.paymentMethods.filter((p) => p.isDefault).map((p) => p.id), newDefaultId: pick });
    }
  }

  const homeOf = new Map(plan.rows.map((r) => [r.memberId, r.homeLocationId]));
  for (const a of plan.accounts) {
    const mine = linkedRows.filter((r) => r.accountLocationId === a.locationId);
    const defaultsSwitched = undo.defaults!.filter((d) => homeOf.get(d.memberId) === a.locationId).length;
    if (!mine.length && !defaultsSwitched) continue;
    await audit({
      actorId: opts.actorId ?? undefined,
      action: "billing.payment-method-link",
      entityType: "Location",
      entityId: a.locationId,
      after: { squareMerchantId: a.merchantId, cardsLinked: mine.length, forMembersOfOtherLocations: mine.filter((r) => r.outcome === "LINK_OTHER").length, defaultCardsSwitchedForOwnMembers: defaultsSwitched },
    });
  }
  return { linked: undo.paymentMethodIds.length, defaultsSwitched: undo.defaults!.length, skipped, undo };
}

/** Take back exactly what one `applyCardLinkPlan` run stored. */
export async function undoCardLinks(undo: CardLinkUndo): Promise<{ paymentMethods: number; members: number; locations: number; defaults: number }> {
  const prisma = getPrisma();
  // Defaults first, while the linked cards still exist as they were. A default
  // that staff or the member has changed since is left alone.
  let defaults = 0;
  for (const d of undo.defaults ?? []) {
    const still = await prisma.paymentMethod.findFirst({ where: { id: d.newDefaultId, memberId: d.memberId, isDefault: true }, select: { id: true } });
    if (!still) continue;
    await prisma.$transaction([
      prisma.paymentMethod.updateMany({ where: { memberId: d.memberId }, data: { isDefault: false } }),
      prisma.paymentMethod.updateMany({ where: { memberId: d.memberId, id: { in: d.previousDefaultIds } }, data: { isDefault: true } }),
    ]);
    defaults++;
  }
  const [pm, m, l] = await prisma.$transaction([
    prisma.paymentMethod.updateMany({ where: { id: { in: undo.paymentMethodIds } }, data: { squareCardId: null, squareMerchantId: null, squareCustomerId: null } }),
    prisma.member.updateMany({ where: { id: { in: undo.memberIds } }, data: { squareCustomerId: null } }),
    prisma.location.updateMany({ where: { id: { in: undo.locationIds } }, data: { squareMerchantId: null } }),
  ]);
  invalidateSquareCreds();
  return { paymentMethods: pm.count, members: m.count, locations: l.count, defaults };
}
