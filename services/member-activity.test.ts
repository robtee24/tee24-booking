import { describe, it, expect } from "vitest";
import { deniedReasonLabel, memberBookingWhere, mergeNewestFirst, phoneVariants, reservationSlot, type ActivityItem } from "./member-activity.service";

const item = (id: string, at: string, kind: ActivityItem["kind"] = "check-in"): ActivityItem => ({ id, kind, at, title: id, details: [], location: null, tone: "default" });

describe("phoneVariants", () => {
  it("covers every way the same number is stored", () => {
    const v = phoneVariants("(502) 555-1234");
    expect(v).toEqual(expect.arrayContaining(["+15025551234", "5025551234", "15025551234", "(502) 555-1234", "502-555-1234"]));
    expect(phoneVariants("+15025551234")).toEqual(expect.arrayContaining(["(502) 555-1234", "+15025551234"]));
  });
  it("gives nothing for a blank number, and keeps an odd one as typed", () => {
    expect(phoneVariants("")).toEqual([]);
    expect(phoneVariants(null)).toEqual([]);
    expect(phoneVariants("555-1234")).toEqual(["555-1234"]);
  });
});

describe("memberBookingWhere", () => {
  it("matches the member's own bookings, and unlinked ones made with their email or phone", () => {
    const w = memberBookingWhere({ id: "m1", email: "Pat@Example.com", phone: "(502) 555-1234" });
    expect(w.OR).toHaveLength(3);
    expect(w.OR![0]).toEqual({ memberId: "m1" });
    expect(w.OR![1]).toEqual({ memberId: null, email: { in: ["Pat@Example.com", "pat@example.com"] } });
    expect((w.OR![2] as { memberId: null; phone: { in: string[] } }).phone.in).toContain("+15025551234");
  });
  it("a booking linked to someone else is never pulled in by a shared email", () => {
    const w = memberBookingWhere({ id: "m1", email: "family@example.com", phone: null });
    // every email/phone branch requires the booking to be unlinked
    expect(w.OR!.slice(1).every((c) => (c as { memberId: unknown }).memberId === null)).toBe(true);
  });
  it("no contact details: only bookings linked by id", () => {
    expect(memberBookingWhere({ id: "m1", email: "", phone: null }).OR).toEqual([{ memberId: "m1" }]);
  });
});

describe("reservationSlot", () => {
  it("is written in the facility's time zone", () => {
    const start = new Date("2026-12-12T20:00:00Z");
    const end = new Date("2026-12-12T21:00:00Z");
    expect(reservationSlot(start, end, "America/New_York")).toBe("Sat, Dec 12, 2026, 3:00 – 4:00 PM");
    expect(reservationSlot(start, end, "America/Chicago")).toBe("Sat, Dec 12, 2026, 2:00 – 3:00 PM");
  });
  it("keeps AM/PM on both ends when the slot crosses noon", () => {
    expect(reservationSlot(new Date("2026-12-12T16:30:00Z"), new Date("2026-12-12T17:30:00Z"), "America/New_York")).toBe("Sat, Dec 12, 2026, 11:30 AM – 12:30 PM");
  });
});

describe("deniedReasonLabel", () => {
  it("uses plain wording, with a readable fallback", () => {
    expect(deniedReasonLabel("QUOTA_EXCEEDED")).toBe("Visit limit reached");
    expect(deniedReasonLabel("SOMETHING_NEW")).toBe("Something new");
    expect(deniedReasonLabel(null)).toBe("Not allowed");
  });
});

describe("mergeNewestFirst", () => {
  it("interleaves the sources newest first", () => {
    const r = mergeNewestFirst([[item("a", "2026-12-10T10:00:00.000Z"), item("c", "2026-12-08T10:00:00.000Z")], [item("b", "2026-12-09T10:00:00.000Z", "door")]], 10);
    expect(r.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(r.nextBefore).toBeNull();
  });
  it("cuts at the limit and says where to continue", () => {
    const r = mergeNewestFirst([[item("a", "2026-12-10T10:00:00.000Z"), item("b", "2026-12-09T10:00:00.000Z"), item("c", "2026-12-08T10:00:00.000Z")]], 2);
    expect(r.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(r.nextBefore).toBe("2026-12-09T10:00:00.000Z");
  });
  it("never splits items that happened at the same instant across pages", () => {
    const t = "2026-12-09T10:00:00.000Z";
    const r = mergeNewestFirst([[item("a", "2026-12-10T10:00:00.000Z"), item("b", t), item("d", "2026-12-01T10:00:00.000Z")], [item("c", t, "door")]], 2);
    expect(r.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(r.nextBefore).toBe(t);
  });
});
