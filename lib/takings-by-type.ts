/**
 * Payments by what they were for, this month so far beside the year so far: the overview's
 * "What came in" table. Pure and framework-free so it can be unit tested.
 *
 * Each payment arrives already sorted (the rule lives with Billing → Today and Month, see
 * `categorizePayment`), so a figure here is the same figure as on those pages.
 */
import { DAY_CATEGORIES, GUEST_SOURCES, type DayCategory, type GuestSource, type PaymentPart } from "@/lib/billing-day";

/** The types of charge always listed, even with nothing against them yet. */
export const HEADLINE_TYPES: readonly DayCategory[] = ["New memberships", "Renewals", "Day passes", "Additional guests", "Shop"];

export type TypeFigures = { monthPayments: number; monthCents: number; yearPayments: number; yearCents: number };
export type TypeLine = TypeFigures & {
  category: DayCategory;
  /** "Additional guests" only: the same money by where the guest was added. */
  guestSources?: Array<TypeFigures & { source: GuestSource }>;
};
export type PeriodTotals = { payments: number; grossCents: number; refunds: number; refundedCents: number; netCents: number };
export type TakingsByType = {
  /**
   * In the fixed category order: the headline types always, the others when there was money
   * in them this year. A payment split across two types is counted under each, so the counts
   * can add up to more than the period's `payments`; the amounts always add up to `grossCents`.
   */
  lines: TypeLine[];
  month: PeriodTotals;
  year: PeriodTotals;
  /** Payments counted under more than one type. */
  splitPayments: number;
};

export type TakingRow = { amountCents: number; category: DayCategory; parts?: PaymentPart[]; /** Taken in the month in progress at its club. */ inMonth: boolean };
export type TakingRefundRow = { amountCents: number; settled: boolean; inMonth: boolean };

const NO_FIGURES: TypeFigures = { monthPayments: 0, monthCents: 0, yearPayments: 0, yearCents: 0 };
const NO_PERIOD: PeriodTotals = { payments: 0, grossCents: 0, refunds: 0, refundedCents: 0, netCents: 0 };

/** Adds the year's payments and refunds up by type. Every row given is in the year; `inMonth` marks this month's. */
export function takingsByType(rows: { payments: TakingRow[]; refunds: TakingRefundRow[] }): TakingsByType {
  const byCategory = new Map<DayCategory, TypeFigures>();
  const bySource = new Map<GuestSource, TypeFigures>();
  const month = { ...NO_PERIOD };
  const year = { ...NO_PERIOD };
  let splitPayments = 0;

  const add = <K>(map: Map<K, TypeFigures>, key: K, cents: number, inMonth: boolean) => {
    const f = map.get(key) ?? { ...NO_FIGURES };
    f.yearPayments += 1;
    f.yearCents += cents;
    if (inMonth) {
      f.monthPayments += 1;
      f.monthCents += cents;
    }
    map.set(key, f);
  };

  for (const p of rows.payments) {
    for (const t of p.inMonth ? [year, month] : [year]) {
      t.payments += 1;
      t.grossCents += p.amountCents;
      t.netCents += p.amountCents;
    }
    const parts = p.parts?.length ? p.parts : [{ category: p.category, guestSource: null, cents: p.amountCents }];
    if (parts.length > 1) splitPayments += 1;
    for (const part of parts) {
      add(byCategory, part.category, part.cents, p.inMonth);
      if (part.category === "Additional guests") add(bySource, part.guestSource ?? "Other guest fees", part.cents, p.inMonth);
    }
  }
  for (const r of rows.refunds) {
    if (!r.settled) continue;
    for (const t of r.inMonth ? [year, month] : [year]) {
      t.refunds += 1;
      t.refundedCents += r.amountCents;
      t.netCents -= r.amountCents;
    }
  }

  const guestSources = GUEST_SOURCES.filter((g) => bySource.has(g)).map((source) => ({ source, ...bySource.get(source)! }));
  const lines: TypeLine[] = DAY_CATEGORIES.filter((c) => byCategory.has(c) || HEADLINE_TYPES.includes(c)).map((category) => ({
    category,
    ...(byCategory.get(category) ?? NO_FIGURES),
    ...(category === "Additional guests" && guestSources.length ? { guestSources } : {}),
  }));
  return { lines, month, year, splitPayments };
}

export const NO_TAKINGS_BY_TYPE: TakingsByType = takingsByType({ payments: [], refunds: [] });
