// Guest add-on pricing: memberships are tiered (1 guest $25, 2 guests $40,
// 3 guests $50 a month); the day pass prices each guest ($15, $10, $5).
import { describe, expect, it } from "vitest";
import { guestCentsFor, guestIncrementCents, guestTierCents, guestTotalsCents, maxGuestsFor } from "@/lib/membership-pricing";

const tinCup = { productType: "RECURRING", guestAddonCents: 2500, maxGuests: 3, dayPassGuestPricing: [2500, 1500, 1000] };
const flat = { productType: "RECURRING", guestAddonCents: 2500, maxGuests: 3, dayPassGuestPricing: null };
const gilmore = { productType: "DAY_PASS", guestAddonCents: null, maxGuests: 3, dayPassGuestPricing: [1500, 1000, 500] };
const noGuests = { productType: "RECURRING", guestAddonCents: null, maxGuests: 0, dayPassGuestPricing: null };

describe("member guest tiers", () => {
  it("charges $25, $40 and $50 a month for 1, 2 and 3 guests", () => {
    expect(guestCentsFor(tinCup, 0)).toBe(0);
    expect(guestCentsFor(tinCup, 1)).toBe(2500);
    expect(guestCentsFor(tinCup, 2)).toBe(4000);
    expect(guestCentsFor(tinCup, 3)).toBe(5000);
    expect(guestTotalsCents(tinCup)).toEqual([2500, 4000, 5000]);
    expect(guestIncrementCents(tinCup, 2)).toBe(1500);
    expect(guestIncrementCents(tinCup, 3)).toBe(1000);
  });

  it("never prices more guests than the plan allows", () => {
    expect(maxGuestsFor(tinCup)).toBe(3);
    expect(guestCentsFor(tinCup, 7)).toBe(5000);
    expect(maxGuestsFor({ ...tinCup, maxGuests: 2 })).toBe(2);
    expect(guestTotalsCents({ ...tinCup, maxGuests: 2 })).toEqual([2500, 4000]);
  });

  it("still charges the same for every guest on a plan with no tiers", () => {
    expect(guestCentsFor(flat, 3)).toBe(7500);
    expect(guestTierCents(flat)).toEqual([2500, 2500, 2500]);
    expect(maxGuestsFor(flat)).toBe(3);
  });

  it("leaves the day pass and guest-less plans as they were", () => {
    expect(guestCentsFor(gilmore, 3)).toBe(3000);
    expect(guestTotalsCents(gilmore)).toEqual([1500, 2500, 3000]);
    expect(maxGuestsFor(noGuests)).toBe(0);
    expect(guestCentsFor(noGuests, 2)).toBe(0);
    expect(guestTotalsCents(noGuests)).toEqual([]);
  });
});
