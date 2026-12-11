/**
 * Discounts a team member adds while switching a membership (admin only).
 *
 *  - "signup":  taken off what is charged today for the switch, once.
 *  - "ongoing": taken off the new price on every renewal, so it also lowers
 *               the prorated difference charged today.
 *
 * A discount is either one from the Discounts list ("standard") or typed in on
 * the spot ("custom"). Several can be added; like every other discount in the
 * system they are each worked out on the same amount and capped at it.
 */
export type SwitchDiscountTiming = "signup" | "ongoing";
export type SwitchDiscountTerms = { type: "PERCENT" | "FIXED"; value: number };

export type SwitchDiscountInput =
  | { kind: "standard"; discountId: string; timing: SwitchDiscountTiming }
  | ({ kind: "custom"; label: string | null; timing: SwitchDiscountTiming } & SwitchDiscountTerms);

export const MAX_SWITCH_DISCOUNTS = 8;

export class SwitchDiscountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwitchDiscountError";
  }
}

/** Read the discounts sent with a switch. Anything malformed is refused rather than guessed at. */
export function parseSwitchDiscounts(raw: unknown): SwitchDiscountInput[] {
  if (raw == null || raw === "") return [];
  if (!Array.isArray(raw)) throw new SwitchDiscountError("Discounts must be a list");
  if (raw.length > MAX_SWITCH_DISCOUNTS) throw new SwitchDiscountError(`Add at most ${MAX_SWITCH_DISCOUNTS} discounts to one switch`);
  const seen = new Set<string>();
  return raw.map((item, i): SwitchDiscountInput => {
    const row = (item ?? {}) as Record<string, unknown>;
    const n = i + 1;
    const timing = row.timing;
    if (timing !== "signup" && timing !== "ongoing") throw new SwitchDiscountError(`Discount ${n}: choose signup or ongoing`);
    if (row.kind === "standard") {
      const discountId = typeof row.discountId === "string" ? row.discountId.trim() : "";
      if (!discountId) throw new SwitchDiscountError(`Discount ${n}: choose a discount`);
      if (seen.has(discountId)) throw new SwitchDiscountError(`Discount ${n}: that discount is already on this switch`);
      seen.add(discountId);
      return { kind: "standard", discountId, timing };
    }
    if (row.kind === "custom") {
      const type = row.type;
      if (type !== "PERCENT" && type !== "FIXED") throw new SwitchDiscountError(`Discount ${n}: choose percent or dollars`);
      const value = Number(row.value);
      if (!Number.isInteger(value) || value <= 0) throw new SwitchDiscountError(`Discount ${n}: enter an amount${type === "PERCENT" ? " (whole percent)" : ""}`);
      if (type === "PERCENT" && value > 100) throw new SwitchDiscountError(`Discount ${n}: a percent discount cannot be more than 100`);
      if (type === "FIXED" && value > 1_000_000) throw new SwitchDiscountError(`Discount ${n}: that amount is too large`);
      const label = typeof row.label === "string" ? row.label.trim().slice(0, 80) || null : null;
      return { kind: "custom", type, value, label, timing };
    }
    throw new SwitchDiscountError(`Discount ${n}: choose a standard or custom discount`);
  });
}

/** "50% off" / "$10 off" / "$12.50 off". */
export function switchDiscountLabel(d: SwitchDiscountTerms): string {
  if (d.type === "PERCENT") return `${d.value}% off`;
  return `$${(d.value / 100).toFixed(d.value % 100 === 0 ? 0 : 2)} off`;
}

/**
 * What each discount takes off `baseCents`. Each is worked out on the full
 * amount (so two 25% discounts are 50%, not 43.75%) and together they never
 * take off more than the amount itself: later ones get whatever is left.
 */
export function splitDiscountCents(discounts: SwitchDiscountTerms[], baseCents: number): number[] {
  let left = Math.max(0, Math.round(baseCents));
  const base = left;
  return discounts.map((d) => {
    const want = d.type === "PERCENT" ? Math.round((base * Math.min(100, Math.max(0, d.value))) / 100) : Math.max(0, d.value);
    const take = Math.min(left, want);
    left -= take;
    return take;
  });
}
