// lib/bay-check.ts
//
// The three questions the bay kiosk asks after sign-in (kiosk 1.5.7+):
//
//   1. Is the bay clean?                       no  -> what is there
//   2. Was anything left behind?               yes -> what
//   3. Does everything appear to be working?   no  -> what is not
//
// A bay that is not clean, something left behind and something not working
// each raise a notification for staff. The group that had the bay before is
// texted when the bay was left dirty (only for what they could have picked up:
// trash, cans, nicotine pouches, broken tees) and when something was left
// behind.
//
// Kept free of database and network code so the rules can be tested directly.

export const DIRTY_ITEMS = ["TRASH", "CANS", "NICOTINE_POUCHES", "BROKEN_TEES", "DIRT", "OTHER"] as const;
export const LEFT_ITEMS = ["CLUBS", "CLOTHING", "HEADPHONES", "ELECTRONICS", "OTHER"] as const;
export const BROKEN_ITEMS = ["PROJECTOR", "SIMULATOR", "MONITOR", "HITTING_MAT", "SCREEN"] as const;

export type DirtyItem = (typeof DIRTY_ITEMS)[number];
export type LeftItem = (typeof LEFT_ITEMS)[number];
export type BrokenItem = (typeof BROKEN_ITEMS)[number];

/** As shown on the kiosk and to staff. */
export const DIRTY_LABELS: Record<DirtyItem, string> = {
  TRASH: "General trash",
  CANS: "Cans",
  NICOTINE_POUCHES: "Nicotine pouches",
  BROKEN_TEES: "Broken tees",
  DIRT: "Dirt",
  OTHER: "Other",
};
export const LEFT_LABELS: Record<LeftItem, string> = {
  CLUBS: "Clubs",
  CLOTHING: "Clothing",
  HEADPHONES: "Headphones",
  ELECTRONICS: "Electronics",
  OTHER: "Other",
};
export const BROKEN_LABELS: Record<BrokenItem, string> = {
  PROJECTOR: "Projector",
  SIMULATOR: "Simulator",
  MONITOR: "Computer monitor",
  HITTING_MAT: "Hitting mat",
  SCREEN: "Screen",
};

/** What the previous group is asked to pick up next time. Dirt and "other" are not theirs to be texted about. */
const DIRTY_TEXT_WORDS: Partial<Record<DirtyItem, string>> = {
  TRASH: "trash",
  CANS: "cans",
  NICOTINE_POUCHES: "nicotine pouches",
  BROKEN_TEES: "broken tees",
};
const LEFT_TEXT_WORDS: Partial<Record<LeftItem, string>> = {
  CLUBS: "clubs",
  CLOTHING: "clothing",
  HEADPHONES: "headphones",
  ELECTRONICS: "electronics",
};

export const LEFT_OTHER_MAX = 200;

export type BayCheckAnswers = {
  clean: boolean;
  dirtyItems: DirtyItem[];
  leftBehind: boolean;
  leftItems: LeftItem[];
  /** What they typed for "other". For staff only. */
  leftOther: string | null;
  workingOrder: boolean;
  brokenItems: BrokenItem[];
};

function pick<T extends string>(raw: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(raw)) return [];
  const given = new Set(raw.map((x) => String(x).trim().toUpperCase()));
  // In the order of the list on the kiosk, each once.
  return allowed.filter((a) => given.has(a));
}

/**
 * What the kiosk sent, checked. Null when any of the three questions has no
 * yes or no. Details are only kept for an answer that reports a problem.
 */
export function parseBayCheck(raw: unknown): BayCheckAnswers | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.clean !== "boolean" || typeof r.leftBehind !== "boolean" || typeof r.workingOrder !== "boolean") return null;
  const leftItems = r.leftBehind ? pick(r.leftItems, LEFT_ITEMS) : [];
  const other = typeof r.leftOther === "string" ? r.leftOther.replace(/\s+/g, " ").trim().slice(0, LEFT_OTHER_MAX) : "";
  return {
    clean: r.clean,
    dirtyItems: r.clean ? [] : pick(r.dirtyItems, DIRTY_ITEMS),
    leftBehind: r.leftBehind,
    leftItems,
    leftOther: r.leftBehind && leftItems.includes("OTHER") && other ? other : null,
    workingOrder: r.workingOrder,
    brokenItems: r.workingOrder ? [] : pick(r.brokenItems, BROKEN_ITEMS),
  };
}

/** Does any answer report a problem? */
export function hasProblem(a: BayCheckAnswers): boolean {
  return !a.clean || a.leftBehind || !a.workingOrder;
}

/** "trash", "trash and cans", "trash, cans and broken tees". */
export function wordList(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The name a text opens with. A reservation made at the kiosk before names were kept says "Walk-in". */
export function greetingName(firstName: string | null | undefined): string {
  const name = (firstName ?? "").trim().split(/\s+/)[0] ?? "";
  if (!name || name.toLowerCase() === "walk-in") return "there";
  return name;
}

/**
 * The text asking the previous group to pick up after themselves, or null when
 * nothing they could have picked up was reported (only dirt, or "other").
 */
export function dirtyText(input: { firstName: string | null | undefined; bayNumber: number; items: DirtyItem[] }): string | null {
  const words = input.items.map((i) => DIRTY_TEXT_WORDS[i]).filter((w): w is string => !!w);
  if (!words.length) return null;
  return `Hi ${greetingName(input.firstName)}, Rob from Tee24 here. The group that came to bay ${input.bayNumber} after you reported it was dirty. In the future, can you help us keep Tee24 clean by picking up any ${wordList(words)}? Thanks.`;
}

/**
 * The text telling the previous group something was left behind. What was
 * typed for "other" never goes in it: that is one customer's words about
 * another, and staff see it instead.
 */
export function leftBehindText(input: { firstName: string | null | undefined; bayNumber: number; items: LeftItem[] }): string {
  const words = input.items.map((i) => LEFT_TEXT_WORDS[i]).filter((w): w is string => !!w);
  const open = `Hi ${greetingName(input.firstName)}, Rob from Tee24 here. The group that came to bay ${input.bayNumber} after you let us know`;
  if (!words.length) return `${open} something was left behind. If you are missing anything, reply to this text and we will help you get it back.`;
  if (input.items.includes("OTHER")) words.push("something else");
  return `${open} ${wordList(words)} ${words.length === 1 && words[0] === "clothing" ? "was" : "were"} left behind. If that is yours, reply to this text and we will help you get it back.`;
}

// ---------- What needs an action (Notifications -> Surveys) ----------

export type SurveyFlagKind = "CLEANING" | "LEFT_BEHIND" | "DAMAGE";
export type SurveyFlag = {
  kind: SurveyFlagKind;
  /** "Cleaning", "Left behind", "Damage" */
  label: string;
  /** What was ticked, as a sentence for staff. */
  detail: string;
};

const named = (items: string[], map: Record<string, string>) => items.map((i) => map[i] ?? i).filter(Boolean);
const sentence = (words: string[]) => {
  const s = wordList(words.map((w, i) => (i === 0 ? w : w.toLowerCase())));
  return s ? `${s}.` : "";
};

/**
 * The answers on a saved survey that need someone to do something: clean the
 * bay, deal with what was left behind, look at what is not working. Empty for
 * a bay that was reported in good order.
 */
export function surveyFlags(r: {
  clean: boolean;
  dirtyItems: string[];
  leftBehind: boolean;
  leftItems: string[];
  leftOther: string | null;
  workingOrder: boolean;
  brokenItems: string[];
}): SurveyFlag[] {
  const out: SurveyFlag[] = [];
  if (!r.clean) {
    out.push({ kind: "CLEANING", label: "Cleaning", detail: sentence(named(r.dirtyItems, DIRTY_LABELS)) || "The bay was not clean. Nothing was ticked." });
  }
  if (r.leftBehind) {
    const typed = (r.leftOther ?? "").trim();
    // What they typed says what "Other" is.
    const items = named(typed ? r.leftItems.filter((i) => i !== "OTHER") : r.leftItems, LEFT_LABELS);
    const what = sentence(items);
    out.push({ kind: "LEFT_BEHIND", label: "Left behind", detail: [what, typed ? `They wrote: “${typed}”` : ""].filter(Boolean).join(" ") || "Something was left behind. Nothing was ticked." });
  }
  if (!r.workingOrder) {
    out.push({ kind: "DAMAGE", label: "Damage", detail: sentence(named(r.brokenItems, BROKEN_LABELS)) || "Something is not working. Nothing was ticked." });
  }
  return out;
}

// ---------- When a text goes out ----------

/** No texts between 9 PM and 9 AM at the club, unless the group only just left. */
export const TEXT_QUIET_START_HOUR = 21;
export const TEXT_QUIET_END_HOUR = 9;
/** A group that left this recently is still up: they are told straight away, whatever the hour. */
export const JUST_LEFT_MS = 60 * 60_000;

function clubClock(at: Date, timeZone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { hour: num("hour") % 24, minute: num("minute") };
}

/**
 * When a text to the previous group may be sent. The club is open all night,
 * so a report can come in at 3 AM about a group that played the evening
 * before: that text waits until 9 AM. A group that left within the hour is
 * told now (they can still turn round for what they left).
 */
export function bayCheckTextDueAt(input: { now: Date; previousEnd: Date; timeZone?: string | null }): Date {
  const { now, previousEnd } = input;
  if (now.getTime() - previousEnd.getTime() <= JUST_LEFT_MS) return now;
  const { hour, minute } = clubClock(now, input.timeZone || "America/New_York");
  let waitMinutes = 0;
  if (hour >= TEXT_QUIET_START_HOUR) waitMinutes = (24 - hour + TEXT_QUIET_END_HOUR) * 60 - minute;
  else if (hour < TEXT_QUIET_END_HOUR) waitMinutes = (TEXT_QUIET_END_HOUR - hour) * 60 - minute;
  if (waitMinutes <= 0) return now;
  const due = new Date(now.getTime() + waitMinutes * 60_000);
  due.setUTCSeconds(0, 0);
  return due;
}

// ---------- What staff are told ----------

export type BayCheckNotice = {
  kind: "bay.check-dirty" | "bay.check-left-behind" | "bay.check-not-working";
  severity: "INFO" | "WARN";
  title: string;
  body: string;
};

const labels = <T extends string>(items: T[], map: Record<T, string>) => items.map((i) => map[i].toLowerCase()).join(", ");

/**
 * One notification for each answer that reports a problem.
 *
 * `previous` is the group that had the bay before, when there is one;
 * `dirtyTexted` / `leftTexted` say what happened to their text: "sent",
 * "held" (waiting for 9 AM), or why none went.
 */
export function bayCheckNotices(input: {
  answers: BayCheckAnswers;
  bayNumber: number;
  /** "Sam R." */
  reporter: string;
  /** "3:12 PM" */
  when: string;
  /** "Pat L." */
  previous: string | null;
  dirtyTexted: string;
  leftTexted: string;
}): BayCheckNotice[] {
  const { answers: a, bayNumber, reporter, when } = input;
  const who = reporter.trim() || "The group";
  // "Pat L." already ends in a full stop.
  const before = input.previous ? `The group before was ${input.previous.trim().replace(/\.$/, "")}.` : "We could not tell who had the bay before.";
  const out: BayCheckNotice[] = [];
  if (!a.clean) {
    out.push({
      kind: "bay.check-dirty",
      severity: "WARN",
      title: `Bay ${bayNumber} was reported dirty`,
      body: `${who} signed in at ${when} and said the bay was not clean${a.dirtyItems.length ? `: ${labels(a.dirtyItems, DIRTY_LABELS)}` : ""}. ${before} ${input.dirtyTexted}`.trim(),
    });
  }
  if (a.leftBehind) {
    const what = a.leftItems.length ? `: ${labels(a.leftItems, LEFT_LABELS)}` : "";
    const typed = a.leftOther ? ` They wrote: "${a.leftOther}".` : "";
    out.push({
      kind: "bay.check-left-behind",
      severity: "WARN",
      title: `Bay ${bayNumber}: something was left behind`,
      body: `${who} signed in at ${when} and said something was left behind${what}.${typed} ${before} ${input.leftTexted}`.trim(),
    });
  }
  if (!a.workingOrder) {
    out.push({
      kind: "bay.check-not-working",
      severity: "WARN",
      title: `Bay ${bayNumber}: something is not working`,
      body: `${who} signed in at ${when} and said not everything is in working order${a.brokenItems.length ? `: ${labels(a.brokenItems, BROKEN_LABELS)}` : ""}.`,
    });
  }
  return out;
}
