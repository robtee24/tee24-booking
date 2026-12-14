/**
 * Which bays a party may be given, and in what order. One rule for every
 * booking surface (website, member app, auto-assignment and "pick a different bay").
 *
 *  - A group plays in a group bay. It is never auto-assigned a single bay; when
 *    the group bays are full the booking screens point the party at single bays
 *    (which are set up for one handedness only).
 *  - A single plays in a single bay set up for their hand first.
 *  - A single booking for the same calendar day (today at the club) may take a
 *    group bay as well: one that is still open on the day is theirs to use.
 *    Further ahead, group bays are kept for groups.
 *  - A left-handed single may take a group bay on any day, when no left-handed
 *    single bay is free.
 *
 * The first free bay in the returned order is the one that gets assigned, so a
 * single is only put in a group bay when no single bay for their hand is free
 * (they can still pick a group bay themselves).
 */
export type BayInfo = { number: number; kind: string; handedness: string | null };
export type PartyKind = "SINGLE" | "GROUP";
export type Hand = "RH" | "LH";

const byNumber = (a: BayInfo, b: BayInfo) => a.number - b.number;

export type BayRuleOptions = {
  /** The reservation is for today at the club: group bays are open to singles. */
  sameDay?: boolean;
};

export function eligibleBaysInOrder(bays: BayInfo[], kind: PartyKind, hand?: Hand, opts: BayRuleOptions = {}): number[] {
  const groups = bays.filter((b) => b.kind === "GROUP").sort(byNumber);
  const singles = bays.filter((b) => b.kind === "SINGLE").sort(byNumber);
  if (kind === "GROUP") return groups.map((b) => b.number);
  if (hand === "LH") return [...singles.filter((b) => b.handedness === "LH"), ...groups].map((b) => b.number);
  // Right-handed, or no hand given: any single bay that isn't set up left-handed.
  const own = singles.filter((b) => b.handedness !== "LH");
  return [...own, ...(opts.sameDay ? groups : [])].map((b) => b.number);
}

/** Is a reservation starting at `start` for the calendar day it is `now` at the club? */
export function isSameDayAtClub(start: Date, now: Date, tz: string): boolean {
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return day(start) === day(now);
}

/** "Single bay · right-handed", "Group bay". */
export function bayKindLabel(bay: Pick<BayInfo, "kind" | "handedness">): string {
  if (bay.kind === "GROUP") return "Group bay";
  return bay.handedness === "LH" ? "Single bay · left-handed" : "Single bay · right-handed";
}

/** Shown to a single booking for today. */
export const SAME_DAY_GROUP_BAY_NOTE = "Booking for today, so group bays are open to you as well.";
/** Shown to a single booking further ahead. */
export const GROUP_BAY_LATER_NOTE = "Group bays open up to single players on the day. Book on the day you play to use one.";

export const SINGLE_BAY_NOTE = "Single bays are set up for right-handed or left-handed play only.";

export function groupBaysFullMessage(timeLabel?: string | null): string {
  return `No group bays are available${timeLabel ? ` at ${timeLabel}` : ""}. Take a look at the single bays instead. ${SINGLE_BAY_NOTE}`;
}
