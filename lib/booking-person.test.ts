import { describe, expect, it } from "vitest";
import { checkBookingLimits, identifyByFrom, isSamePerson, last10, personConditions, phoneSpellings } from "./booking-person";

const NOW = new Date("2026-12-11T15:00:00Z");
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
const held = (startH: number, endH: number, locationId = "lou") => ({ start: at(startH), end: at(endH), locationId });
const limits = { now: NOW, locationId: "lou", maxActive: 3, maxSimultaneous: 1, maxConsecutive: 2 };

describe("who a reservation belongs to", () => {
  it("compares phone numbers on their last ten digits, however they were typed", () => {
    expect(last10("+1 (502) 555-0101")).toBe("5025550101");
    expect(last10("502.555.0101")).toBe("5025550101");
    expect(last10(null)).toBe("");
    expect(phoneSpellings("5025550101")).toContain("(502) 555-0101");
    expect(phoneSpellings("5025550101")).toContain("502-555-0101");
    expect(phoneSpellings("555")).toEqual([]);
  });

  it("matches on the member record, the email or the phone number", () => {
    const me = { memberId: "m1", email: "Sam@Example.com ", phone: "(502) 555-0101" };
    expect(isSamePerson(me, { memberId: "m1", email: "", phone: "" })).toBe(true);
    expect(isSamePerson(me, { memberId: null, email: "sam@example.com", phone: "" })).toBe(true);
    expect(isSamePerson(me, { memberId: "m2", email: "other@example.com", phone: "+15025550101" })).toBe(true);
    expect(isSamePerson(me, { memberId: "m2", email: "other@example.com", phone: "+15025550199" })).toBe(false);
    // A reservation with no contact details never matches someone with none either.
    expect(isSamePerson({ memberId: null, email: "", phone: "" }, { memberId: null, email: "", phone: "" })).toBe(false);
  });

  it("builds the same test for the database", () => {
    const or = personConditions({ memberId: "m1", email: "Sam@Example.com", phone: "(502) 555-0101" })!;
    expect(or).toContainEqual({ memberId: "m1" });
    expect(or).toContainEqual({ email: { equals: "sam@example.com", mode: "insensitive" } });
    expect(or).toContainEqual({ phone: { endsWith: "5025550101" } });
    expect(or.some((c) => Array.isArray((c.phone as { in?: string[] })?.in) && (c.phone as { in: string[] }).in.includes("(502) 555-0101"))).toBe(true);
    expect(personConditions({ memberId: null, email: " ", phone: "555" })).toBeNull();
  });

  it("follows the club's setting for guests, and always counts the member record", () => {
    expect(identifyByFrom("either")).toBe("EMAIL_OR_PHONE");
    expect(identifyByFrom("email")).toBe("EMAIL");
    expect(identifyByFrom("phone")).toBe("PHONE");
    expect(identifyByFrom(null)).toBe("EMAIL_OR_PHONE");
    const me = { memberId: "m1", email: "sam@example.com", phone: "5025550101" };
    expect(personConditions(me, "EMAIL")).toHaveLength(2);
    expect(isSamePerson(me, { memberId: null, email: "", phone: "5025550101" }, "EMAIL")).toBe(false);
    expect(isSamePerson(me, { memberId: "m1", email: "", phone: "" }, "EMAIL")).toBe(true);
  });
});

describe("one bay at a time", () => {
  it("refuses a reservation that overlaps one they already have", () => {
    expect(checkBookingLimits({ ...limits, held: [held(2, 3)], start: at(2.5), end: at(3.5) })).toEqual({ rule: "SIMULTANEOUS" });
    expect(checkBookingLimits({ ...limits, held: [held(2, 3)], start: at(1), end: at(4) })).toEqual({ rule: "SIMULTANEOUS" });
  });

  it("counts a reservation at another club: one person cannot be in both", () => {
    expect(checkBookingLimits({ ...limits, held: [held(2, 3, "clk")], start: at(2), end: at(3) })).toEqual({ rule: "SIMULTANEOUS" });
  });

  it("allows one that starts as the other ends", () => {
    expect(checkBookingLimits({ ...limits, held: [held(2, 3)], start: at(3), end: at(4) })).toBeNull();
    expect(checkBookingLimits({ ...limits, held: [held(2, 3)], start: at(1), end: at(2) })).toBeNull();
  });
});

describe("three reservations at a time", () => {
  it("refuses a fourth while three are still to come or under way", () => {
    const three = [held(-0.5, 0.5), held(24, 25), held(48, 49, "clk")];
    expect(checkBookingLimits({ ...limits, held: three, start: at(72), end: at(73) })).toEqual({ rule: "ACTIVE", count: 3, max: 3 });
  });

  it("frees a place as soon as one finishes", () => {
    const three = [held(-2, -1), held(24, 25), held(48, 49)];
    expect(checkBookingLimits({ ...limits, held: three, start: at(72), end: at(73) })).toBeNull();
  });
});

describe("back-to-back reservations", () => {
  it("allows two in a row and refuses a third, on either side", () => {
    expect(checkBookingLimits({ ...limits, held: [held(2, 3)], start: at(3), end: at(4) })).toBeNull();
    expect(checkBookingLimits({ ...limits, held: [held(1, 2), held(2, 3)], start: at(3), end: at(4) })).toEqual({ rule: "CONSECUTIVE", chain: 3, max: 2 });
    expect(checkBookingLimits({ ...limits, held: [held(3, 4), held(4, 5)], start: at(2), end: at(3) })).toEqual({ rule: "CONSECUTIVE", chain: 3, max: 2 });
    expect(checkBookingLimits({ ...limits, held: [held(1, 2), held(3, 4)], start: at(2), end: at(3) })).toEqual({ rule: "CONSECUTIVE", chain: 3, max: 2 });
  });

  it("does not chain across a gap or across clubs", () => {
    expect(checkBookingLimits({ ...limits, held: [held(0, 1), held(1, 2)], start: at(2.5), end: at(3.5) })).toBeNull();
    expect(checkBookingLimits({ ...limits, held: [held(1, 2, "clk"), held(2, 3, "clk")], start: at(3), end: at(4) })).toBeNull();
  });
});

describe("rules that are switched off", () => {
  it("skips a limit set to 0", () => {
    const many = [held(1, 2), held(2, 3), held(3, 4), held(24, 25)];
    expect(checkBookingLimits({ ...limits, maxActive: 0, maxSimultaneous: 0, maxConsecutive: 0, held: many, start: at(2), end: at(3) })).toBeNull();
  });
});
