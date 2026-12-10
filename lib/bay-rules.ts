/**
 * Which bays a party may be given, and in what order. One rule for every
 * booking surface (website, member app, auto-assignment and "pick a different bay").
 *
 *  - A group plays in a group bay. It is never auto-assigned a single bay; when
 *    the group bays are full the booking screens point the party at single bays
 *    (which are set up for one handedness only).
 *  - A right-handed single plays in a right-handed single bay, and nowhere else.
 *  - A left-handed single plays in a left-handed single bay first. When none is
 *    free they may take a group bay.
 *
 * The first free bay in the returned order is the one that gets assigned.
 */
export type BayInfo = { number: number; kind: string; handedness: string | null };
export type PartyKind = "SINGLE" | "GROUP";
export type Hand = "RH" | "LH";

const byNumber = (a: BayInfo, b: BayInfo) => a.number - b.number;

export function eligibleBaysInOrder(bays: BayInfo[], kind: PartyKind, hand?: Hand): number[] {
  const groups = bays.filter((b) => b.kind === "GROUP").sort(byNumber);
  const singles = bays.filter((b) => b.kind === "SINGLE").sort(byNumber);
  if (kind === "GROUP") return groups.map((b) => b.number);
  if (hand === "LH") return [...singles.filter((b) => b.handedness === "LH"), ...groups].map((b) => b.number);
  // Right-handed, or no hand given: any single bay that isn't set up left-handed.
  return singles.filter((b) => b.handedness !== "LH").map((b) => b.number);
}

/** "Single bay · right-handed", "Group bay". */
export function bayKindLabel(bay: Pick<BayInfo, "kind" | "handedness">): string {
  if (bay.kind === "GROUP") return "Group bay";
  return bay.handedness === "LH" ? "Single bay · left-handed" : "Single bay · right-handed";
}

export const SINGLE_BAY_NOTE = "Single bays are set up for right-handed or left-handed play only.";

export function groupBaysFullMessage(timeLabel?: string | null): string {
  return `No group bays are available${timeLabel ? ` at ${timeLabel}` : ""}. Take a look at the single bays instead. ${SINGLE_BAY_NOTE}`;
}
