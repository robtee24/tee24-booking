import { describe, expect, it } from "vitest";
import { bayKindLabel, eligibleBaysInOrder, groupBaysFullMessage, type BayInfo } from "./bay-rules";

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

  it("never offers a right-handed single a group bay, even when no single bay exists", () => {
    expect(eligibleBaysInOrder(bays.filter((b) => b.kind === "GROUP"), "SINGLE", "RH")).toEqual([]);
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
