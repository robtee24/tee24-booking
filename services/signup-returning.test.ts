// Past members signing up again: which record a verified number points at, and
// what the form can skip because it's already on file.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPrisma: () => ({}) }));

import { applyOnFile, isMinorOn, maskEmail, onFileFor, pickReturning, type ReturningMember } from "@/services/signup-returning.service";

const rec = (over: Partial<{ id: string; status: string; hasLiveSubscription: boolean; photoUrl: string | null; updatedAt: Date }> = {}) => ({
  id: "m1",
  status: "CANCELLED",
  hasLiveSubscription: false,
  photoUrl: "https://example.test/p.jpg" as string | null,
  updatedAt: new Date("2026-06-01"),
  ...over,
});

const full: Omit<ReturningMember["member"], "id" | "status" | "updatedAt"> = {
  firstName: "Pat",
  lastName: "Mulligan",
  email: "pat@example.com",
  dob: new Date("1988-04-12"),
  gender: "Male",
  addressLine1: "1 Fairway Dr",
  addressLine2: null,
  city: "Louisville",
  state: "KY",
  zip: "40202",
  photoUrl: "https://example.test/p.jpg",
};

describe("pickReturning", () => {
  it("treats an unknown number as a new sign-up", () => {
    expect(pickReturning([])).toEqual({ kind: "new" });
  });

  it("lets a cancelled member or a past visitor sign up again on their record", () => {
    expect(pickReturning([rec()])).toMatchObject({ kind: "returning", record: { id: "m1" } });
    expect(pickReturning([rec({ status: "VISITOR" })])).toMatchObject({ kind: "returning" });
  });

  it("sends anyone who still has a membership to sign in instead", () => {
    expect(pickReturning([rec({ status: "ACTIVE", hasLiveSubscription: true })])).toEqual({ kind: "current" });
    expect(pickReturning([rec({ status: "FROZEN", hasLiveSubscription: true })])).toEqual({ kind: "current" });
    // A sign-up that was started but not paid for.
    expect(pickReturning([rec({ status: "PENDING", hasLiveSubscription: true })])).toEqual({ kind: "current" });
    // An old record and a current one share the number: the membership wins.
    expect(pickReturning([rec(), rec({ id: "m2", status: "ACTIVE", hasLiveSubscription: true })])).toEqual({ kind: "current" });
  });

  it("picks the record with a photo, then the most recently used, when a number is on two old records", () => {
    const older = rec({ id: "old", updatedAt: new Date("2025-01-01") });
    const newerNoPhoto = rec({ id: "bare", photoUrl: null, updatedAt: new Date("2026-11-01") });
    expect(pickReturning([newerNoPhoto, older])).toMatchObject({ record: { id: "old" } });
    expect(pickReturning([older, rec({ id: "new", updatedAt: new Date("2026-11-01") })])).toMatchObject({ record: { id: "new" } });
  });
});

describe("onFileFor", () => {
  it("marks everything a complete record already has", () => {
    expect(onFileFor(full, true)).toEqual({ name: true, email: true, dob: true, gender: true, address: true, photo: true, emergencyContact: true });
  });

  it("asks only for what is missing", () => {
    const got = onFileFor({ ...full, gender: null, zip: null, photoUrl: null }, false);
    expect(got).toEqual({ name: true, email: true, dob: true, gender: false, address: false, photo: false, emergencyContact: false });
  });
});

describe("applyOnFile", () => {
  const returning = (over: Partial<typeof full> = {}): ReturningMember => {
    const member = { id: "m1", status: "CANCELLED", updatedAt: new Date(), ...full, ...over };
    return { member, onFile: onFileFor(member, false), signedDocumentIds: [], card: null };
  };

  it("uses the name, email, birthdate and address on file, whatever was typed", () => {
    const body: Record<string, unknown> = { firstName: "Someone", lastName: "Else", email: "other@example.com", dob: "2001-01-01", gender: "FEMALE", city: "Elsewhere" };
    applyOnFile(body, returning());
    expect(body).toMatchObject({ firstName: "Pat", lastName: "Mulligan", email: "pat@example.com", dob: "1988-04-12", addressLine1: "1 Fairway Dr", city: "Louisville", state: "KY", zip: "40202" });
    // Sex is left as it is on the record rather than rewritten.
    expect(body.gender).toBeUndefined();
  });

  it("keeps what was typed for anything the record doesn't have", () => {
    const body: Record<string, unknown> = { gender: "MALE", addressLine1: "9 New St", city: "Clarksville", state: "IN", zip: "47129" };
    applyOnFile(body, returning({ gender: null, addressLine1: null, city: null, state: null, zip: null }));
    expect(body).toMatchObject({ firstName: "Pat", gender: "MALE", addressLine1: "9 New St", city: "Clarksville", state: "IN", zip: "47129" });
  });
});

describe("helpers", () => {
  it("masks an email down to its first letter and domain", () => {
    expect(maskEmail("pat.mulligan@gmail.com")).toBe("p•••@gmail.com");
    expect(maskEmail("")).toBeNull();
    expect(maskEmail("not-an-email")).toBeNull();
  });

  it("knows who is under 18 from the birthdate on file", () => {
    const today = new Date("2026-12-11T12:00:00Z");
    expect(isMinorOn(new Date("2008-12-11"), today)).toBe(false);
    expect(isMinorOn(new Date("2008-12-12"), today)).toBe(true);
    expect(isMinorOn(null, today)).toBe(false);
  });
});
