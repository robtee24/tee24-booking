/**
 * Pure pieces of the billing "Today" page: which calendar day is being looked at,
 * what a payment was for, what happened to a membership that day, and the day's
 * totals. No database or server imports, so all of it can be unit tested.
 */
import { fromZonedTime } from "date-fns-tz";
import { addDaysYmd, ymdInTz } from "@/lib/booking-time";
import { isSignupInvoice } from "@/lib/signup-invoice";

export const DEFAULT_DAY_TZ = "America/New_York";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day written as YYYY-MM-DD ("2026-02-30" is not one). */
export function isYmd(raw: string | null | undefined): raw is string {
  if (!raw || !YMD.test(raw)) return false;
  const d = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw;
}

export type ResolvedDay = { day: string; today: string; isToday: boolean; prev: string; next: string | null };

/**
 * The day to show. Defaults to today at the club; a day that is missing, malformed
 * or still to come falls back to today, because nothing has been billed on it yet.
 */
export function resolveDay(raw: string | null | undefined, now: Date, timeZone: string): ResolvedDay {
  const today = ymdInTz(now, safeTz(timeZone));
  const day = isYmd(raw) && raw <= today ? raw : today;
  return { day, today, isToday: day === today, prev: addDaysYmd(day, -1), next: day < today ? addDaysYmd(day, 1) : null };
}

/** The instants a calendar day starts and ends at the club (`end` is the start of the next day). */
export function dayWindow(day: string, timeZone: string): { start: Date; end: Date } {
  const tz = safeTz(timeZone);
  return { start: fromZonedTime(`${day}T00:00:00`, tz), end: fromZonedTime(`${addDaysYmd(day, 1)}T00:00:00`, tz) };
}

export function safeTz(timeZone: string | null | undefined): string {
  if (!timeZone) return DEFAULT_DAY_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return DEFAULT_DAY_TZ;
  }
}

/** "Friday, December 11, 2026" */
export function dayLongLabel(day: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

/** "9:41 AM" at the club. */
export function clockLabel(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: safeTz(timeZone) }).format(at);
}

/** "Jan 3" for a date stored as a calendar day (UTC midnight or noon). */
export function calendarDayLabel(at: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(at);
}

/* ── What a payment was for ─────────────────────────────────────────────── */

export const DAY_CATEGORIES = [
  "New memberships",
  "Renewals",
  "Upgrades and add-ons",
  "Day passes",
  "Additional guests",
  "Extra visits",
  "Lessons",
  "League",
  "Shop",
  "Cancellation fees",
  "Other",
] as const;
export type DayCategory = (typeof DAY_CATEGORIES)[number];

// "The Gilmore Plus" is a monthly membership; "The Gilmore" on its own is the day pass.
const MEMBERSHIP_WORDS = /(membership|tin cup|mcavoy|noonan|gilmore plus|dues)/i;

/**
 * Sorts a payment by what was sold. The same rules as the organization's
 * "What the money was for" chart, with membership dues split into a member's
 * first payment and a renewal.
 */
export function categorizePayment(p: {
  /** Invoice description (or the plan name when there is none). */
  description: string | null | undefined;
  productType: string | null | undefined;
  /** The invoice is the guest fee for a reservation. */
  isGuestBooking?: boolean;
  /** The payment belongs to a shop sale. */
  isSale?: boolean;
  /** The membership this payment is for started on the day being shown. */
  startedThatDay?: boolean;
}): DayCategory {
  const t = p.description ?? "";
  if (p.isSale) return "Shop";
  if (/^(early cancellation|cancellation fee) — /i.test(t)) return "Cancellation fees";
  if (/^extra visit/i.test(t)) return "Extra visits";
  if (p.productType === "DAY_PASS" || /(day pass|range pass|gilmore(?! plus)|first time visit)/i.test(t)) return "Day passes";
  // Moving to a membership with a guest ("Upgrade to + Guest") is an upgrade, not a guest's fee for a visit.
  if (/^upgrade to |rest of current period/i.test(t)) return "Upgrades and add-ons";
  if (p.isGuestBooking || (/guest/i.test(t) && !MEMBERSHIP_WORDS.test(t) && !/party/i.test(t))) return "Additional guests";
  if (/lesson/i.test(t)) return "Lessons";
  if (/league/i.test(t)) return "League";
  if (p.productType === "RECURRING" || MEMBERSHIP_WORDS.test(t)) return p.startedThatDay || isSignupInvoice({ description: t }) ? "New memberships" : "Renewals";
  return "Other";
}

/* ── Additional guests: where the guest was added ───────────────────────── */

/**
 * Money paid for guests who came along for one visit, by where the guest was added.
 * A guest who is part of a monthly membership ("Tin Cup + Guest") is membership dues, not this.
 */
export const GUEST_SOURCES = ["Added to a member's reservation", "Day pass guests", "Added at the kiosk", "Unauthorized guest charges", "Other guest fees"] as const;
export type GuestSource = (typeof GUEST_SOURCES)[number];

export const GUEST_SOURCE_HINTS: Record<GuestSource, string> = {
  "Added to a member's reservation": "A member brought more guests than their plan includes, booked in the app or on the website",
  "Day pass guests": "Guests added to a day pass when it was bought",
  "Added at the kiosk": "Guests added on the bay kiosk during a visit",
  "Unauthorized guest charges": "Charged for players who were not covered",
  "Other guest fees": "Guest passes and guest fees invoiced by hand",
};

/** The guest add-on line on a day pass invoice ("Guest add-on — 2 guests (today)"). */
const GUEST_LINE = /^guest add-on/i;

/** Where an "Additional guests" payment came from. */
export function guestSource(p: {
  description: string | null | undefined;
  /** The note the system leaves on a guest fee invoice, which says where it was raised. */
  adminNotes?: string | null;
  isGuestBooking?: boolean;
}): GuestSource {
  const t = p.description ?? "";
  if (/^added at the bay kiosk/i.test(p.adminNotes ?? "")) return "Added at the kiosk";
  if (/unauthori[sz]ed/i.test(t)) return "Unauthorized guest charges";
  if (p.isGuestBooking || /^member app reservation/i.test(p.adminNotes ?? "") || /^playing guest fee/i.test(t)) return "Added to a member's reservation";
  return "Other guest fees";
}

/** One slice of a payment: most payments are a single slice, a day pass bought with guests is two. */
export type PaymentPart = { category: DayCategory; guestSource: GuestSource | null; cents: number };

/**
 * Splits a payment by what it paid for. Only a day pass bought with guests is split: the guests' share
 * of the invoice lines is taken out of "Day passes" and shown under "Additional guests". Tax, card fees
 * and discounts follow the lines in proportion, so the parts always add up to the payment.
 */
export function paymentParts(p: {
  amountCents: number;
  category: DayCategory;
  productType: string | null | undefined;
  description: string | null | undefined;
  adminNotes?: string | null;
  isGuestBooking?: boolean;
  lines?: Array<{ description: string; totalCents: number }>;
}): PaymentPart[] {
  if (p.category === "Additional guests") return [{ category: p.category, guestSource: guestSource(p), cents: p.amountCents }];
  if (p.category === "Day passes" && p.productType === "DAY_PASS" && p.lines?.length) {
    const all = p.lines.reduce((s, l) => s + Math.max(0, l.totalCents), 0);
    const guests = p.lines.reduce((s, l) => s + (GUEST_LINE.test(l.description) ? Math.max(0, l.totalCents) : 0), 0);
    const share = all > 0 ? Math.min(p.amountCents, Math.round((p.amountCents * guests) / all)) : 0;
    if (share > 0) {
      return [
        ...(p.amountCents - share > 0 ? [{ category: p.category, guestSource: null, cents: p.amountCents - share }] : []),
        { category: "Additional guests" as const, guestSource: "Day pass guests" as const, cents: share },
      ];
    }
  }
  return [{ category: p.category, guestSource: null, cents: p.amountCents }];
}

/* ── What happened to a membership that day ─────────────────────────────── */

export type CancellationKind = "ended" | "scheduled" | "requested";

/**
 * - ended:     the membership stopped that day.
 * - scheduled: it was set that day to end later (and still is, or has since ended).
 * - requested: the member asked that day and no one has acted on it yet.
 * Null when a cancellation started that day was undone afterwards.
 */
export function classifyCancellation(
  s: { status: string; cancelledAt: Date | null; cancelRequestedAt: Date | null; scheduledThatDay: boolean },
  window: { start: Date; end: Date },
): CancellationKind | null {
  const inDay = (d: Date | null) => d != null && d >= window.start && d < window.end;
  if (inDay(s.cancelledAt)) return "ended";
  const setToEnd = s.status === "CANCEL_SCHEDULED" || (s.status === "CANCELLED" && s.cancelledAt != null && s.cancelledAt >= window.end);
  if (setToEnd && (s.scheduledThatDay || inDay(s.cancelRequestedAt))) return "scheduled";
  if (inDay(s.cancelRequestedAt) && s.status !== "CANCELLED" && s.status !== "CANCEL_SCHEDULED") return "requested";
  return null;
}

/** A membership's price as cents per month, whatever its billing period. */
export function perMonthCents(priceCents: number, cadence: string | null | undefined): number {
  const c = (cadence ?? "").toUpperCase();
  if (c === "YEARLY" || c === "ANNUAL") return Math.round(priceCents / 12);
  if (c === "QUARTERLY") return Math.round(priceCents / 3);
  if (c === "WEEKLY") return Math.round((priceCents * 52) / 12);
  return priceCents;
}

/* ── Totals ─────────────────────────────────────────────────────────────── */

export type DayTotals = {
  payments: number;
  grossCents: number;
  /** Refunds that went back (pending ones are listed but not counted). */
  refunds: number;
  refundedCents: number;
  netCents: number;
  taxCents: number;
  surchargeCents: number;
  /** Payments that did not go through, and how many of those invoices have been paid since. */
  failures: number;
  failedCents: number;
  failuresRecovered: number;
  writeOffs: number;
  writtenOffCents: number;
  newMemberships: number;
  newMonthlyCents: number;
  ended: number;
  endedMonthlyCents: number;
  scheduled: number;
  requested: number;
};

export const NO_DAY_TOTALS: DayTotals = {
  payments: 0, grossCents: 0, refunds: 0, refundedCents: 0, netCents: 0, taxCents: 0, surchargeCents: 0,
  failures: 0, failedCents: 0, failuresRecovered: 0, writeOffs: 0, writtenOffCents: 0,
  newMemberships: 0, newMonthlyCents: 0, ended: 0, endedMonthlyCents: 0, scheduled: 0, requested: 0,
};

export type DayRows = {
  /** `parts` splits a payment that paid for more than one thing; without it the whole payment is its `category`. */
  payments: Array<{ locationId: string; amountCents: number; taxCents: number; surchargeCents: number; category: DayCategory; parts?: PaymentPart[] }>;
  refunds: Array<{ locationId: string; amountCents: number; settled: boolean }>;
  failures: Array<{ locationId: string; amountCents: number; recovered: boolean }>;
  writeOffs: Array<{ locationId: string; amountCents: number }>;
  newMemberships: Array<{ locationId: string; monthlyCents: number }>;
  cancellations: Array<{ locationId: string; kind: CancellationKind; monthlyCents: number }>;
};

export type DaySummary = {
  total: DayTotals;
  byLocation: Map<string, DayTotals>;
  /**
   * Payments by what they were for, in the fixed category order, empty categories left out.
   * A payment split across two categories is counted under each, so the counts can add up to
   * more than `total.payments`; the amounts always add up to `total.grossCents`.
   */
  categories: DayCategoryLine[];
};

export type DayCategoryLine = {
  category: DayCategory;
  payments: number;
  cents: number;
  /** "Additional guests" only: the same money by where the guest was added. */
  guestSources?: Array<{ source: GuestSource; payments: number; cents: number }>;
};

/** Adds the day's rows up, overall and per location. */
export function summarizeDay(rows: DayRows): DaySummary {
  const total: DayTotals = { ...NO_DAY_TOTALS };
  const byLocation = new Map<string, DayTotals>();
  const both = (locationId: string): DayTotals[] => {
    let t = byLocation.get(locationId);
    if (!t) byLocation.set(locationId, (t = { ...NO_DAY_TOTALS }));
    return [total, t];
  };
  const byCategory = new Map<DayCategory, { payments: number; cents: number }>();
  const bySource = new Map<GuestSource, { payments: number; cents: number }>();

  for (const p of rows.payments) {
    for (const t of both(p.locationId)) {
      t.payments += 1;
      t.grossCents += p.amountCents;
      t.netCents += p.amountCents;
      t.taxCents += p.taxCents;
      t.surchargeCents += p.surchargeCents;
    }
    for (const part of p.parts?.length ? p.parts : [{ category: p.category, guestSource: null, cents: p.amountCents }]) {
      const c = byCategory.get(part.category) ?? { payments: 0, cents: 0 };
      c.payments += 1;
      c.cents += part.cents;
      byCategory.set(part.category, c);
      if (part.category !== "Additional guests") continue;
      const source = part.guestSource ?? "Other guest fees";
      const g = bySource.get(source) ?? { payments: 0, cents: 0 };
      g.payments += 1;
      g.cents += part.cents;
      bySource.set(source, g);
    }
  }
  for (const r of rows.refunds) {
    if (!r.settled) continue;
    for (const t of both(r.locationId)) {
      t.refunds += 1;
      t.refundedCents += r.amountCents;
      t.netCents -= r.amountCents;
    }
  }
  for (const f of rows.failures) {
    for (const t of both(f.locationId)) {
      t.failures += 1;
      t.failedCents += f.amountCents;
      if (f.recovered) t.failuresRecovered += 1;
    }
  }
  for (const w of rows.writeOffs) {
    for (const t of both(w.locationId)) {
      t.writeOffs += 1;
      t.writtenOffCents += w.amountCents;
    }
  }
  for (const m of rows.newMemberships) {
    for (const t of both(m.locationId)) {
      t.newMemberships += 1;
      t.newMonthlyCents += m.monthlyCents;
    }
  }
  for (const c of rows.cancellations) {
    for (const t of both(c.locationId)) {
      if (c.kind === "ended") {
        t.ended += 1;
        t.endedMonthlyCents += c.monthlyCents;
      } else if (c.kind === "scheduled") t.scheduled += 1;
      else t.requested += 1;
    }
  }

  const guestSources = GUEST_SOURCES.filter((g) => bySource.has(g)).map((source) => ({ source, ...bySource.get(source)! }));
  const categories: DayCategoryLine[] = DAY_CATEGORIES.filter((c) => byCategory.has(c)).map((category) => ({
    category,
    ...byCategory.get(category)!,
    ...(category === "Additional guests" ? { guestSources } : {}),
  }));
  return { total, byLocation, categories };
}
