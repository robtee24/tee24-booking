// types/availability.ts
export type TimeSlot = {
  slotKey: string;
  start: string; // ISO UTC e.g. "2025-12-10T14:00:00.000Z"
  end: string;   // ISO UTC
  availableCount: number;
};

export type StartTimes = Record<number, string[]>;

export type AvailableBaysResult = {
  availableCount: number;
  freeBayNumbers: number[]; // Sorted ascending for predictable assignment
};

/** A start time when every group bay is taken but a single bay is still open. */
export type GroupFullTime = { time: string; RH: boolean; LH: boolean };

export type AvailabilityResult = {
  startTimes: StartTimes;
  slots?: TimeSlot[];
  /**
   * Free bays for the party, in assignment order (the first one is the bay that
   * gets assigned). e.g. "2025-12-10T14:00:00Z|60" → [1,9,10]
   */
  freeBaysBySlot?: Record<string, number[]>;
  /** Every bookable bay at the club, so screens can label "Bay 9 · Group bay". Sent with freeBaysBySlot. */
  bays?: { number: number; kind: string; handedness: string | null }[];
  /**
   * GROUP requests only, by duration: start times with no group bay free but a
   * single bay open (and for which hand), so the screen can say so.
   */
  groupFullTimes?: Record<number, GroupFullTime[]>;
  /** The day asked about is today at the club, so group bays are open to singles (lib/bay-rules). */
  sameDay?: boolean;
};

export type AvailabilityRequest = {
  locationSlug: string;
  date: string; // YYYY-MM-DD (interpreted as UTC)
  kind: "SINGLE" | "GROUP";
  hand?: "RH" | "LH";
  includeSlots?: boolean;
  includeFreeBays?: boolean;
  /** When set, these lengths are offered instead of the location's step/min/max. */
  durations?: number[];
};