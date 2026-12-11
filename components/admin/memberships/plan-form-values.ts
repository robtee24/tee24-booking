// Plain module (no "use client") so the server page can call planToFormValues().
// It used to live in PlanForm.tsx, a client file, and the plan edit page crashed calling it.

export type PlanFormValues = {
  name: string;
  description: string;
  productType: string;
  category: string;
  signupFee: string;
  price: string;
  billingCadence: string;
  durationDays: string;
  familyBundle: boolean;
  visitsPerPeriod: string;
  visitPeriod: string;
  extraVisit: string; // dollars charged for each visit beyond the allowance ("" = door locks at the limit)
  cancelOfferOnly: boolean;
  // Guests
  guestAddon: string; // dollars per guest per period (recurring)
  maxGuests: string;
  dayPassGuestPrices: string[]; // day pass: dollars per guest; membership: total dollars for 1, 2, 3 guests
  bayUnlimitedGuests: boolean; // no guest limit at the bay kiosk (PGA membership)
  sortOrder: string;
  archived: boolean;
};

export const EMPTY_PLAN: PlanFormValues = {
  name: "",
  description: "",
  productType: "RECURRING",
  category: "MEMBER",
  signupFee: "0",
  price: "0",
  billingCadence: "MONTHLY",
  durationDays: "",
  familyBundle: false,
  visitsPerPeriod: "",
  visitPeriod: "ROLLING_MONTH",
  extraVisit: "",
  cancelOfferOnly: false,
  guestAddon: "",
  maxGuests: "0",
  dayPassGuestPrices: ["", "", ""],
  bayUnlimitedGuests: false,
  sortOrder: "0",
  archived: false,
};

const dollars = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));
export const toCents = (v: string) => Math.round(Number(v) * 100) || 0;

/** Map a MembershipPlan row (as serialised to the client) into form values. */
export function planToFormValues(p: {
  name: string;
  description: string | null;
  productType: string;
  category: string;
  signupFeeCents: number;
  priceCents: number;
  billingCadence: string;
  durationDays: number | null;
  familyBundle: boolean;
  visitsPerPeriod: number | null;
  visitPeriod: string;
  extraVisitCents?: number | null;
  cancelOfferOnly?: boolean;
  guestAddonCents: number | null;
  maxGuests: number;
  dayPassGuestPricing: unknown;
  bayUnlimitedGuests?: boolean;
  sortOrder: number;
  archived: boolean;
}): PlanFormValues {
  const steps = Array.isArray(p.dayPassGuestPricing) ? (p.dayPassGuestPricing as number[]) : [];
  let tiers: string[];
  if (p.productType === "DAY_PASS") tiers = steps.map((c) => dollars(c));
  else {
    // Memberships are edited as the total add-on for 1, 2, 3 guests.
    const perGuest = steps.length ? steps : p.guestAddonCents != null ? Array.from({ length: Math.max(0, p.maxGuests) }, () => p.guestAddonCents!) : [];
    let sum = 0;
    tiers = perGuest.map((c) => dollars((sum += c)));
  }
  while (tiers.length < 3) tiers.push("");
  return {
    name: p.name,
    description: p.description ?? "",
    productType: p.productType,
    category: p.category,
    signupFee: dollars(p.signupFeeCents),
    price: dollars(p.priceCents),
    billingCadence: p.billingCadence,
    durationDays: p.durationDays?.toString() ?? "",
    familyBundle: p.familyBundle,
    visitsPerPeriod: p.visitsPerPeriod?.toString() ?? "",
    visitPeriod: p.visitPeriod || "ROLLING_MONTH",
    extraVisit: dollars(p.extraVisitCents),
    cancelOfferOnly: !!p.cancelOfferOnly,
    guestAddon: dollars(p.guestAddonCents),
    maxGuests: String(p.maxGuests ?? 0),
    dayPassGuestPrices: tiers,
    bayUnlimitedGuests: p.bayUnlimitedGuests === true,
    sortOrder: String(p.sortOrder ?? 0),
    archived: p.archived,
  };
}
