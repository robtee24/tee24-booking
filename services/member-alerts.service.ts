/**
 * Members → Alerts: everything about a location's members that needs a look,
 * in one read. Reads only; nothing here changes data or contacts a member.
 *
 *  - Failed payments: unpaid invoices that are past due, by member and by age
 *  - Cards: current members with no card that can be charged, and cards about to expire
 *  - At risk: paying members who have stopped coming in
 *  - Failed door opens: unlock attempts that were refused in the last 30 days
 *  - Top members: by visits and by money paid
 */
import { getPrisma } from "@/lib/db";
import { NOT_COMP_ONLY_SQL } from "@/lib/comp-members";
import { CARD_HEALTH_LABEL, cardChargeable, monthsUntilExpiry, type CardHealth } from "@/lib/card-health";
import { PHONE_SIDE_REASONS } from "@/lib/kisi-denied";
import { OVERDUE_BUCKETS, VISIT_GAP_BUCKETS, daysSince, lastLocalDays, localDay, overdueBucket, riskLevel, topBy, visitGapBucket, RISK_RANK, type RiskLevel } from "@/lib/member-alerts";
import { getMemberCardStatus } from "@/services/card-health.service";
import { deniedReasonLabel } from "@/services/member-activity.service";

const DAY_MS = 86_400_000;
export const FAILED_OPEN_DAYS = 30;
const TOP_N = 15;
const EXPIRING_WITHIN_MONTHS = 1; // this month or next

export type AlertPerson = { id: string; name: string; status: string; email: string; phone: string; locationSlug: string };

export type FailedPaymentRow = AlertPerson & {
  invoices: number;
  owedCents: number;
  oldestDue: string;
  daysOverdue: number;
  attempts: number;
  reason: string | null;
  nextRetryAt: string | null;
  cardIssue: Exclude<CardHealth, "OK"> | null;
};

export type CardAlertRow = AlertPerson & {
  issue: Exclude<CardHealth, "OK">;
  issueLabel: string;
  /** "VISA ••4242 · exp 03/25" for the card we know about, if any. */
  card: string | null;
  plan: string | null;
  priceCents: number | null;
  nextInvoiceDate: string | null;
};

export type ExpiringCardRow = AlertPerson & { card: string; expires: string; plan: string | null; nextInvoiceDate: string | null };

export type AtRiskRow = AlertPerson & {
  level: RiskLevel;
  daysSinceVisit: number | null;
  lastVisitAt: string | null;
  visits90: number;
  joinDate: string | null;
  plan: string | null;
  priceCents: number | null;
  churnScore: number | null;
};

export type FailedOpenRow = AlertPerson & {
  attempts: number;
  /** Attempts with no successful unlock in the following half hour. */
  notLetIn: number;
  lastAt: string;
  lastGotIn: boolean;
  topReason: string;
  phoneSide: boolean;
  doorAccess: boolean;
};

export type TopRow = { id: string; name: string; status: string; locationSlug: string; value: number; detail: string };

export type MemberAlerts = {
  generatedAt: string;
  totals: { currentMembers: number; activeMembers: number; visited30: number };
  failedPayments: {
    owedCents: number;
    members: number;
    invoices: number;
    byAge: { bucket: string; dollars: number; invoices: number }[];
    failedCharges30d: { reason: string; count: number }[];
    rows: FailedPaymentRow[];
  };
  cards: {
    breakdown: { key: string; label: string; count: number }[];
    rows: CardAlertRow[];
    expiringSoon: ExpiringCardRow[];
    pastMembers: { total: number; withValidCard: number };
  };
  atRisk: {
    distribution: { bucket: string; members: number }[];
    counts: Record<RiskLevel, number>;
    monthlyDuesCents: number;
    rows: AtRiskRow[];
  };
  failedOpens: {
    days: number;
    attempts: number;
    members: number;
    notLetIn: number;
    byReason: { reason: string; label: string; count: number }[];
    byDay: { day: string; gotIn: number; notLetIn: number }[];
    rows: FailedOpenRow[];
  };
  top: {
    attendance: { d30: TopRow[]; d90: TopRow[]; d365: TopRow[] };
    spend: { m12: TopRow[]; all: TopRow[] };
  };
};

type BaseRow = {
  id: string; firstName: string; lastName: string; status: string; email: string; phone: string; joinDate: Date | null; kisiAccessEnabled: boolean;
  plan_name: string | null; price_cents: number | null; next_invoice: Date | null; cadence: string | null;
  last_visit: Date | null; v30: number; v90: number; v365: number; score: number | null;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const fullName = (m: { firstName: string; lastName: string }) => `${m.firstName} ${m.lastName}`.trim();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "AMERICAN_EXPRESS" → "American Express". */
function brandName(brand: string | null): string {
  if (!brand) return "Card";
  return brand.toLowerCase().split(/[_\s]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function cardText(c: { brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null } | undefined): string | null {
  if (!c) return null;
  const exp = c.expMonth && c.expYear ? ` · exp ${String(c.expMonth).padStart(2, "0")}/${String(c.expYear).slice(-2)}` : "";
  return `${brandName(c.brand)} ••${c.last4 ?? "????"}${exp}`;
}

export async function getMemberAlerts(location: { id: string; slug: string; timezone: string }, now = new Date()): Promise<MemberAlerts> {
  const prisma = getPrisma();
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const since90 = new Date(now.getTime() - 90 * DAY_MS);
  const since365 = new Date(now.getTime() - 365 * DAY_MS);
  const opensSince = new Date(now.getTime() - FAILED_OPEN_DAYS * DAY_MS);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;

  const [base, overdue, failedCharges, denied, spend, pastMembers] = await Promise.all([
    // Everyone we currently bill at this location, with their membership, visits and churn score.
    prisma.$queryRaw<BaseRow[]>`
      select m.id, m."firstName", m."lastName", m.status::text as status, m.email, m.phone, m."joinDate", m."kisiAccessEnabled",
             s.plan_name, s.price_cents, s.next_invoice, s.cadence,
             v.last_visit, coalesce(v.v30, 0)::int as v30, coalesce(v.v90, 0)::int as v90, coalesce(v.v365, 0)::int as v365,
             c.score
      from "Member" m
      left join lateral (
        select p.name as plan_name, ms."priceCents" as price_cents, ms."nextInvoiceDate" as next_invoice, ms."billingCadence" as cadence
        from "MembershipSubscription" ms join "MembershipPlan" p on p.id = ms."planId"
        where ms."memberId" = m.id and ms.status in ('ACTIVE', 'FROZEN', 'CANCEL_SCHEDULED', 'FREEZE_SCHEDULED', 'COMP', 'PENDING')
        order by ms."startDate" desc limit 1
      ) s on true
      left join lateral (
        select max(x."enteredAt") as last_visit,
               count(*) filter (where x."enteredAt" >= ${since30}) as v30,
               count(*) filter (where x."enteredAt" >= ${since90}) as v90,
               count(*) filter (where x."enteredAt" >= ${since365}) as v365
        from "Visit" x where x."memberId" = m.id
      ) v on true
      left join lateral (
        select cr.score from "ChurnRiskScore" cr where cr."memberId" = m.id order by cr."computedAt" desc limit 1
      ) c on true
      where m."locationId" = ${location.id} and m.status::text in ('ACTIVE', 'FROZEN') and ${NOT_COMP_ONLY_SQL}`,
    prisma.invoice.findMany({
      where: { locationId: location.id, status: { in: ["PAST_DUE", "FAILED"] }, totalCents: { gt: 0 } },
      select: {
        memberId: true, totalCents: true, refundedCents: true, dueDate: true, attemptCount: true, lastFailureReason: true, nextRetryAt: true, updatedAt: true,
        member: { select: { id: true, firstName: true, lastName: true, status: true, email: true, phone: true, location: { select: { slug: true } } } },
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.charge.groupBy({ by: ["failureReason"], where: { locationId: location.id, status: "FAILED", createdAt: { gte: since30 } }, _count: { _all: true } }),
    // A refused attempt counts as sorted out when the member opened the door within the next half hour.
    prisma.$queryRaw<Array<{ memberId: string; occurredAt: Date; reason: string | null; got_in: boolean }>>`
      select u."memberId", u."occurredAt", u.reason,
             exists (
               select 1 from "DoorUnlock" ok
               where ok."memberId" = u."memberId" and ok.result = 'UNLOCKED'
                 and ok."occurredAt" > u."occurredAt" and ok."occurredAt" <= u."occurredAt" + interval '30 minutes'
             ) as got_in
      from "DoorUnlock" u
      where u."locationId" = ${location.id} and u.result = 'DENIED' and u."occurredAt" >= ${opensSince}
      order by u."occurredAt" asc`,
    prisma.$queryRaw<Array<{ id: string; m12: number | null; all_time: number | null }>>`
      select i."memberId" as id,
             (sum(i."totalCents" - i."refundedCents") filter (where i."paidAt" >= ${since365}))::int as m12,
             sum(i."totalCents" - i."refundedCents")::int as all_time
      from "Invoice" i join "Member" m on m.id = i."memberId"
      where m."locationId" = ${location.id} and m.status::text in ('ACTIVE', 'FROZEN')
        and i.status in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')
      group by 1`,
    prisma.$queryRaw<Array<{ total: number; with_card: number }>>`
      select count(*)::int as total,
             (count(*) filter (where exists (
               select 1 from "PaymentMethod" p
               where p."memberId" = m.id and p."squareCardId" is not null and p.status <> 'EXPIRED'
                 and (p."expYear" is null or p."expYear" > ${year} or (p."expYear" = ${year} and (p."expMonth" is null or p."expMonth" >= ${month})))
             )))::int as with_card
      from "Member" m where m."locationId" = ${location.id} and m.status::text in ('CANCELLED', 'VISITOR')`,
  ]);

  const person = (m: { id: string; firstName: string; lastName: string; status: string; email: string; phone: string }, slug = location.slug): AlertPerson => ({
    id: m.id, name: fullName(m), status: m.status, email: m.email, phone: m.phone, locationSlug: slug,
  });
  const baseById = new Map(base.map((m) => [m.id, m]));

  /* ── Cards ─────────────────────────────────────────────────────────────── */
  const overdueMemberIds = [...new Set(overdue.map((i) => i.memberId))];
  const cardStatus = await getMemberCardStatus([...new Set([...base.map((m) => m.id), ...overdueMemberIds])], now);

  const breakdownCount: Record<string, number> = { OK: 0, COVERED: 0, FAILING: 0, NOT_LINKED: 0, EXPIRED: 0, NONE: 0 };
  const cardRows: CardAlertRow[] = [];
  const expiringSoon: ExpiringCardRow[] = [];
  for (const m of base) {
    const cs = cardStatus.get(m.id);
    const health: CardHealth = cs?.health ?? "NONE";
    if (cs?.coveredBy) breakdownCount.COVERED++;
    else breakdownCount[health]++;
    if (cs?.issue) {
      cardRows.push({
        ...person(m), issue: cs.issue, issueLabel: CARD_HEALTH_LABEL[cs.issue], card: cardText(cs.cards[0]),
        plan: m.plan_name, priceCents: m.price_cents, nextInvoiceDate: iso(m.next_invoice),
      });
      continue;
    }
    // Chargeable today, but every usable card runs out this month or next.
    const usable = (cs?.cards ?? []).filter((c) => cardChargeable(c, now));
    const left = usable.map((c) => monthsUntilExpiry(c, now));
    if (usable.length && left.every((n) => n != null && n <= EXPIRING_WITHIN_MONTHS)) {
      const last = usable.reduce((a, b) => ((monthsUntilExpiry(b, now) ?? 0) > (monthsUntilExpiry(a, now) ?? 0) ? b : a));
      expiringSoon.push({ ...person(m), card: cardText(last) ?? "Card", expires: `${String(last.expMonth).padStart(2, "0")}/${last.expYear}`, plan: m.plan_name, nextInvoiceDate: iso(m.next_invoice) });
    }
  }
  // Soonest bill first: those are the ones that will fail next.
  const byNextBill = (a: { nextInvoiceDate: string | null; name: string }, b: { nextInvoiceDate: string | null; name: string }) =>
    (a.nextInvoiceDate ?? "9999").localeCompare(b.nextInvoiceDate ?? "9999") || a.name.localeCompare(b.name);
  cardRows.sort(byNextBill);
  expiringSoon.sort(byNextBill);

  /* ── Failed payments ───────────────────────────────────────────────────── */
  const byAge = OVERDUE_BUCKETS.map((bucket) => ({ bucket, dollars: 0, invoices: 0, cents: 0 }));
  const payByMember = new Map<string, FailedPaymentRow>();
  for (const inv of overdue) {
    const owed = inv.totalCents - inv.refundedCents;
    if (owed <= 0) continue;
    const days = daysSince(inv.dueDate, now) ?? 0;
    const b = byAge[overdueBucket(days)];
    b.cents += owed;
    b.invoices++;
    let row = payByMember.get(inv.memberId);
    if (!row) {
      row = {
        ...person(inv.member, inv.member.location.slug), invoices: 0, owedCents: 0, oldestDue: inv.dueDate.toISOString(), daysOverdue: days, attempts: 0,
        reason: null, nextRetryAt: null, cardIssue: cardStatus.get(inv.memberId)?.issue ?? null,
      };
      payByMember.set(inv.memberId, row);
    }
    row.invoices++;
    row.owedCents += owed;
    row.attempts = Math.max(row.attempts, inv.attemptCount);
    if (days > row.daysOverdue) { row.daysOverdue = days; row.oldestDue = inv.dueDate.toISOString(); }
    if (!row.reason && inv.lastFailureReason) row.reason = inv.lastFailureReason; // newest first
    if (inv.nextRetryAt && (!row.nextRetryAt || inv.nextRetryAt.toISOString() < row.nextRetryAt)) row.nextRetryAt = inv.nextRetryAt.toISOString();
  }
  const paymentRows = [...payByMember.values()].sort((a, b) => b.owedCents - a.owedCents || a.name.localeCompare(b.name));

  /* ── At risk ───────────────────────────────────────────────────────────── */
  const active = base.filter((m) => m.status === "ACTIVE");
  const distribution = VISIT_GAP_BUCKETS.map((bucket) => ({ bucket, members: 0 }));
  const counts: Record<RiskLevel, number> = { HIGH: 0, MEDIUM: 0, WATCH: 0 };
  const riskRows: AtRiskRow[] = [];
  let monthlyDuesCents = 0;
  for (const m of active) {
    const gap = daysSince(m.last_visit, now);
    distribution[visitGapBucket(gap)].members++;
    const level = riskLevel(gap, daysSince(m.joinDate, now));
    if (!level) continue;
    counts[level]++;
    if (level !== "WATCH" && m.cadence === "MONTHLY") monthlyDuesCents += m.price_cents ?? 0;
    riskRows.push({
      ...person(m), level, daysSinceVisit: gap, lastVisitAt: iso(m.last_visit), visits90: m.v90, joinDate: iso(m.joinDate),
      plan: m.plan_name, priceCents: m.price_cents, churnScore: m.score == null ? null : Math.round(m.score),
    });
  }
  riskRows.sort((a, b) => RISK_RANK[a.level] - RISK_RANK[b.level] || (b.daysSinceVisit ?? 1e9) - (a.daysSinceVisit ?? 1e9) || a.name.localeCompare(b.name));

  /* ── Failed door opens ─────────────────────────────────────────────────── */
  const days = lastLocalDays(FAILED_OPEN_DAYS, location.timezone, now);
  const byDay = new Map(days.map((day) => [day, { day, gotIn: 0, notLetIn: 0 }]));
  const reasonCount = new Map<string, number>();
  const opensByMember = new Map<string, { attempts: number; notLetIn: number; lastAt: Date; lastGotIn: boolean; reasons: Map<string, number> }>();
  for (const d of denied) {
    const reason = d.reason || "UNKNOWN";
    reasonCount.set(reason, (reasonCount.get(reason) ?? 0) + 1);
    const slot = byDay.get(localDay(d.occurredAt, location.timezone));
    if (slot) { if (d.got_in) slot.gotIn++; else slot.notLetIn++; }
    const m = opensByMember.get(d.memberId) ?? { attempts: 0, notLetIn: 0, lastAt: d.occurredAt, lastGotIn: d.got_in, reasons: new Map<string, number>() };
    m.attempts++;
    if (!d.got_in) m.notLetIn++;
    m.lastAt = d.occurredAt; // rows are oldest first
    m.lastGotIn = d.got_in;
    m.reasons.set(reason, (m.reasons.get(reason) ?? 0) + 1);
    opensByMember.set(d.memberId, m);
  }
  const openMembers = opensByMember.size
    ? await prisma.member.findMany({
        where: { id: { in: [...opensByMember.keys()] } },
        select: { id: true, firstName: true, lastName: true, status: true, email: true, phone: true, kisiAccessEnabled: true, location: { select: { slug: true } } },
      })
    : [];
  const openRows: FailedOpenRow[] = openMembers
    .map((m) => {
      const o = opensByMember.get(m.id)!;
      const top = [...o.reasons.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return {
        ...person(m, m.location.slug), attempts: o.attempts, notLetIn: o.notLetIn, lastAt: o.lastAt.toISOString(), lastGotIn: o.lastGotIn,
        topReason: top === "UNKNOWN" ? "Not allowed" : deniedReasonLabel(top), phoneSide: PHONE_SIDE_REASONS.has(top), doorAccess: m.kisiAccessEnabled,
      };
    })
    .sort((a, b) => b.notLetIn - a.notLetIn || b.attempts - a.attempts || a.name.localeCompare(b.name));

  /* ── Top members ───────────────────────────────────────────────────────── */
  const lastSeen = (m: BaseRow) => (m.last_visit ? `last visit ${daysSince(m.last_visit, now) === 0 ? "today" : `${plural(daysSince(m.last_visit, now) ?? 0, "day")} ago`}` : "");
  const attendance = (pick: (m: BaseRow) => number): TopRow[] =>
    topBy(base, pick, TOP_N).map((m) => ({ id: m.id, name: fullName(m), status: m.status, locationSlug: location.slug, value: pick(m), detail: [m.plan_name, lastSeen(m)].filter(Boolean).join(" · ") }));
  const spendRows = spend.filter((s) => baseById.has(s.id));
  const spendTop = (pick: (s: { m12: number | null; all_time: number | null }) => number): TopRow[] =>
    topBy(spendRows, pick, TOP_N).map((s) => {
      const m = baseById.get(s.id)!;
      return { id: m.id, name: fullName(m), status: m.status, locationSlug: location.slug, value: pick(s), detail: [m.plan_name, m.joinDate ? `joined ${m.joinDate.getUTCFullYear()}` : ""].filter(Boolean).join(" · ") };
    });

  return {
    generatedAt: now.toISOString(),
    totals: { currentMembers: base.length, activeMembers: active.length, visited30: active.filter((m) => m.v30 > 0).length },
    failedPayments: {
      owedCents: paymentRows.reduce((s, r) => s + r.owedCents, 0),
      members: paymentRows.length,
      invoices: paymentRows.reduce((s, r) => s + r.invoices, 0),
      byAge: byAge.map((b) => ({ bucket: b.bucket, dollars: Math.round(b.cents / 100), invoices: b.invoices })),
      failedCharges30d: failedCharges.map((c) => ({ reason: c.failureReason ?? "No reason given", count: c._count._all })).sort((a, b) => b.count - a.count),
      rows: paymentRows,
    },
    cards: {
      breakdown: [
        { key: "OK", label: "Valid card", count: breakdownCount.OK },
        { key: "COVERED", label: "Covered by family payer", count: breakdownCount.COVERED },
        { key: "FAILING", label: CARD_HEALTH_LABEL.FAILING, count: breakdownCount.FAILING },
        { key: "NOT_LINKED", label: CARD_HEALTH_LABEL.NOT_LINKED, count: breakdownCount.NOT_LINKED },
        { key: "EXPIRED", label: CARD_HEALTH_LABEL.EXPIRED, count: breakdownCount.EXPIRED },
        { key: "NONE", label: CARD_HEALTH_LABEL.NONE, count: breakdownCount.NONE },
      ].filter((b) => b.count > 0),
      rows: cardRows,
      expiringSoon,
      pastMembers: { total: pastMembers[0]?.total ?? 0, withValidCard: pastMembers[0]?.with_card ?? 0 },
    },
    atRisk: { distribution, counts, monthlyDuesCents, rows: riskRows },
    failedOpens: {
      days: FAILED_OPEN_DAYS,
      attempts: denied.length,
      members: opensByMember.size,
      notLetIn: openRows.filter((r) => r.notLetIn > 0).length,
      byReason: [...reasonCount.entries()].map(([reason, count]) => ({ reason, label: reason === "UNKNOWN" ? "Not allowed" : deniedReasonLabel(reason), count })).sort((a, b) => b.count - a.count),
      byDay: [...byDay.values()],
      rows: openRows,
    },
    top: {
      attendance: { d30: attendance((m) => m.v30), d90: attendance((m) => m.v90), d365: attendance((m) => m.v365) },
      spend: { m12: spendTop((s) => s.m12 ?? 0), all: spendTop((s) => s.all_time ?? 0) },
    },
  };
}
