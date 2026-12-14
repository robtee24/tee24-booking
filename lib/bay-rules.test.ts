import { describe, expect, it } from "vitest";
import { bayKindLabel, eligibleBaysInOrder, groupBaysFullMessage, isSameDayAtClub, type BayInfo } from "./bay-rules";

// Louisville's layout: bay 1 left-handed single, 2–8 right-handed singles, 9–14 group bays.
const bays: BayInfo[] = [
  { number: 9, kind: "GROUP", handedness: null },
  { number: 1, kind: "SINGLE", handedness: "LH" },
  { number: 3, kind: "SINGLE", handedness: "RH" },
  { number: 2, kind: "SINGLE", handedness: "RH" },
  { number: 10, kind: "GROUP", handedness: null },
];

describe("eligibleBaysInOrder", () => {
  it("gives a group only group bays", () => {
    expect(eligibleBaysInOrder(bays, "GROUP")).toEqual([9, 10]);
    expect(eligibleBaysInOrder(bays, "GROUP", "LH")).toEqual([9, 10]);
  });

  it("keeps a right-handed single in right-handed single bays", () => {
    expect(eligibleBaysInOrder(bays, "SINGLE", "RH")).toEqual([2, 3]);
  });

  it("treats a single with no hand given as right-handed", () => {
    expect(eligibleBaysInOrder(bays, "SINGLE")).toEqual([2, 3]);
  });

  it("offers a left-handed single the left-handed bay first, then group bays", () => {
    expect(eligibleBaysInOrder(bays, "SINGLE", "LH")).toEqual([1, 9, 10]);
  });

  it("falls back to group bays when a club has no left-handed single bay", () => {
    const noLefty = bays.filter((b) => b.handedness !== "LH");
    expect(eligibleBaysInOrder(noLefty, "SINGLE", "LH")).toEqual([9, 10]);
  });

  it("doesn't offer a right-handed single a group bay ahead of the day, even when no single bay exists", () => {
    expect(eligibleBaysInOrder(bays.filter((b) => b.kind === "GROUP"), "SINGLE", "RH")).toEqual([]);
    expect(eligibleBaysInOrder(bays, "SINGLE", "RH", { sameDay: false })).toEqual([2, 3]);
  });
});

describe("eligibleBaysInOrder for a same-day reservation", () => {
  const today = { sameDay: true };

  it("opens the group bays to a right-handed single, after the single bays for their hand", () => {
    expect(eligibleBaysInOrder(bays, "SINGLE", "RH", today)).toEqual([2, 3, 9, 10]);
    expect(eligibleBaysInOrder(bays, "SINGLE", undefined, today)).toEqual([2, 3, 9, 10]);
  });

  it("still never offers a single the other hand's single bay", () => {
    expect(eligibleBaysInOrder(bays, "SINGLE", "RH", today)).not.toContain(1);
    expect(eligibleBaysInOrder(bays, "SINGLE", "LH", today)).toEqual([1, 9, 10]);
  });

  it("gives a single the group bays when the club has no single bay for them", () => {
    expect(eligibleBaysInOrder(bays.filter((b) => b.kind === "GROUP"), "SINGLE", "RH", today)).toEqual([9, 10]);
  });

  it("changes nothing for a group", () => {
    expect(eligibleBaysInOrder(bays, "GROUP", undefined, today)).toEqual([9, 10]);
  });
});

describe("isSameDayAtClub", () => {
  const tz = "America/New_York";
  const now = new Date("2026-12-14T17:00:00Z"); // Dec 14, noon Eastern

  it("is the calendar day at the club, not in UTC", () => {
    expect(isSameDayAtClub(new Date("2026-12-14T23:00:00Z"), now, tz)).toBe(true); // 6 PM today
    expect(isSameDayAtClub(new Date("2026-12-15T04:30:00Z"), now, tz)).toBe(true); // 11:30 PM today (already the 15th in UTC)
    expect(isSameDayAtClub(new Date("2026-12-15T05:00:00Z"), now, tz)).toBe(false); // midnight: tomorrow
    expect(isSameDayAtClub(new Date("2026-12-15T23:00:00Z"), now, tz)).toBe(false); // 6 PM tomorrow
  });

  it("goes by the day, not by how soon the reservation is", () => {
    const lateTonight = new Date("2026-12-15T04:40:00Z"); // 11:40 PM on the 14th
    expect(isSameDayAtClub(new Date("2026-12-15T05:30:00Z"), lateTonight, tz)).toBe(false); // 12:30 AM, less than an hour away
  });
});

describe("labels", () => {
  it("names the bay type", () => {
    expect(bayKindLabel({ kind: "GROUP", handedness: null })).toBe("Group bay");
    expect(bayKindLabel({ kind: "SINGLE", handedness: "LH" })).toBe("Single bay · left-handed");
    expect(bayKindLabel({ kind: "SINGLE", handedness: "RH" })).toBe("Single bay · right-handed");
  });

  it("tells a group where to look when group bays are full", () => {
    expect(groupBaysFullMessage("6:00 PM")).toBe(
      "No group bays are available at 6:00 PM. Take a look at the single bays instead. Single bays are set up for right-handed or left-handed play only.",
    );
    expect(groupBaysFullMessage()).toMatch(/^No group bays are available\. /);
  });
});
