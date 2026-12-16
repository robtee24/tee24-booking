/**
 * Narrowing a company message list: "only people who…" and "leave out people who…".
 *
 * Four things can be used either way: how long ago a cancelled member cancelled, home state,
 * age, and the leagues someone was in. Every person has a value for each (or "not on file",
 * which can be picked like any other value), so a rule is always just a list of values:
 *
 *   ONLY   → keep the people whose value is on the list
 *   EXCEPT → drop the people whose value is on the list
 *
 * No database access here: the page and the server share these definitions.
 */

export const UNKNOWN = "UNKNOWN";

export const RULE_KEYS = ["cancelled", "state", "age", "league"] as const;
export type RuleKey = (typeof RULE_KEYS)[number];
export type RuleMode = "ONLY" | "EXCEPT";
export type AudienceRule = { mode: RuleMode; values: string[] };
export type AudienceRules = Partial<Record<RuleKey, AudienceRule>>;

/* ───────────────────────────── How long ago they cancelled ───────────────────────────── */

/** `maxDays` is the last day (counted from the cancellation) that still falls in the group. */
export const CANCEL_BUCKETS = [
  { key: "D30", label: "Last 30 days", maxDays: 30 },
  { key: "M1_3", label: "1 to 3 months ago", maxDays: 90 },
  { key: "M3_6", label: "3 to 6 months ago", maxDays: 180 },
  { key: "M6_12", label: "6 to 12 months ago", maxDays: 365 },
  { key: "Y1_2", label: "1 to 2 years ago", maxDays: 730 },
  { key: "Y2_PLUS", label: "Over 2 years ago", maxDays: Infinity },
] as const;

export function cancelBucket(cancelledAt: Date | string | null | undefined, now: Date): string {
  if (!cancelledAt) return UNKNOWN;
  const at = new Date(cancelledAt).getTime();
  if (Number.isNaN(at)) return UNKNOWN;
  // A cancellation dated in the future (set to end later) counts as the most recent group.
  const days = Math.max(0, Math.floor((now.getTime() - at) / 86_400_000));
  return CANCEL_BUCKETS.find((b) => days <= b.maxDays)!.key;
}

/* ───────────────────────────── Age ───────────────────────────── */

export const AGE_BANDS = [
  { key: "U18", label: "Under 18", min: 0, max: 17 },
  { key: "A18_24", label: "18 to 24", min: 18, max: 24 },
  { key: "A25_34", label: "25 to 34", min: 25, max: 34 },
  { key: "A35_44", label: "35 to 44", min: 35, max: 44 },
  { key: "A45_54", label: "45 to 54", min: 45, max: 54 },
  { key: "A55_64", label: "55 to 64", min: 55, max: 64 },
  { key: "A65_PLUS", label: "65 and over", min: 65, max: 110 },
] as const;

/** Age in whole years. Birth dates are stored as a calendar day, so the day is read in UTC. null when there is no believable birth date. */
export function ageFromDob(dob: Date | string | null | undefined, now: Date): number | null {
  if (!dob) return null;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return null;
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) age--;
  return age >= 0 && age <= 110 ? age : null;
}

export function ageBand(age: number | null | undefined): string {
  if (age == null) return UNKNOWN;
  return AGE_BANDS.find((b) => age >= b.min && age <= b.max)?.key ?? UNKNOWN;
}

/* ───────────────────────────── Home state ───────────────────────────── */

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
const STATE_BY_NAME = new Map(Object.entries(US_STATES).map(([code, name]) => [name.toUpperCase().replace(/[^A-Z]/g, ""), code]));

/**
 * The two-letter state for whatever was typed on the address ("ky", "Kentucky", "IN.").
 * null when it is blank or not a US state, which the list shows as "not on file".
 */
export function normalizeState(raw: string | null | undefined): string | null {
  const letters = (raw ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!letters) return null;
  if (letters.length === 2) return letters in US_STATES ? letters : null;
  return STATE_BY_NAME.get(letters) ?? null;
}

/* ───────────────────────────── Leagues ───────────────────────────── */

/**
 * League fees taken before leagues moved into the app (winter 2025-26) exist only as invoice
 * lines such as "Winter League Prize Eligibility". Everyone who paid one is filed under this key.
 */
export const LEGACY_LEAGUE = "LEGACY";
export const isLegacyLeagueLine = (description: string) => /league.*eligibility/i.test(description);

/* ───────────────────────────── Rules ───────────────────────────── */

const VALID: Record<Exclude<RuleKey, "league">, (v: string) => boolean> = {
  cancelled: (v) => v === UNKNOWN || CANCEL_BUCKETS.some((b) => b.key === v),
  state: (v) => v === UNKNOWN || v in US_STATES,
  age: (v) => v === UNKNOWN || AGE_BANDS.some((b) => b.key === v),
};

/** Clean up whatever the browser sent. A rule with nothing picked is no rule at all. */
export function normalizeRules(raw: unknown): AudienceRules {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: AudienceRules = {};
  for (const key of RULE_KEYS) {
    const rule = r[key] as { mode?: unknown; values?: unknown } | null | undefined;
    if (!rule || typeof rule !== "object" || (rule.mode !== "ONLY" && rule.mode !== "EXCEPT") || !Array.isArray(rule.values)) continue;
    const ok = key === "league" ? (v: string) => v.length > 0 && v.length <= 64 : VALID[key];
    const values = [...new Set(rule.values.filter((v): v is string => typeof v === "string").filter(ok))].slice(0, 100);
    if (values.length) out[key] = { mode: rule.mode, values };
  }
  return out;
}

/** What a rule looks at for one person. */
export type RuleFacts = {
  /** Only cancelled members have a cancellation to go by. */
  isCancelled: boolean;
  cancelledAt: Date | string | null;
  /** Two-letter state, already normalized. */
  state: string | null;
  age: number | null;
  /** Keys of the leagues they were in (a League id, or LEGACY_LEAGUE). */
  leagues: string[];
};

/** The values a person has for one rule. null when the rule does not concern them at all. */
export function ruleValues(key: RuleKey, f: RuleFacts, now: Date): string[] | null {
  if (key === "cancelled") return f.isCancelled ? [cancelBucket(f.cancelledAt, now)] : null;
  if (key === "state") return [f.state ?? UNKNOWN];
  if (key === "age") return [ageBand(f.age)];
  return f.leagues;
}

export type RuleVerdict = "KEEP" | "NOT_INCLUDED" | "LEFT_OUT";

/**
 * Does this person stay on the list? LEFT_OUT (an "except" rule matched) is told apart from
 * NOT_INCLUDED (an "only" rule did not) because someone left out on purpose is also kept from
 * slipping back in through a second record with the same address.
 */
export function judge(f: RuleFacts, rules: AudienceRules, now: Date): RuleVerdict {
  let verdict: RuleVerdict = "KEEP";
  for (const key of RULE_KEYS) {
    const rule = rules[key];
    if (!rule || rule.values.length === 0) continue;
    const mine = ruleValues(key, f, now);
    if (mine === null) continue;
    const hit = mine.some((v) => rule.values.includes(v));
    if (rule.mode === "EXCEPT" && hit) return "LEFT_OUT";
    if (rule.mode === "ONLY" && !hit) verdict = "NOT_INCLUDED";
  }
  return verdict;
}

const NOT_ON_FILE: Record<RuleKey, string> = { cancelled: "no date on file", state: "not on file", age: "not on file", league: "" };

export function ruleValueLabel(key: RuleKey, value: string, leagueName: (key: string) => string = (k) => k): string {
  if (value === UNKNOWN && key !== "league") return NOT_ON_FILE[key];
  if (key === "cancelled") return CANCEL_BUCKETS.find((b) => b.key === value)?.label.toLowerCase() ?? value;
  if (key === "age") return AGE_BANDS.find((b) => b.key === value)?.label.toLowerCase() ?? value;
  if (key === "league") return leagueName(value);
  return value;
}

/** One plain sentence per rule, for the "are you sure" step and the record of what was sent. */
export function describeRules(rules: AudienceRules, leagueName: (key: string) => string = (k) => k): string[] {
  const out: string[] = [];
  for (const key of RULE_KEYS) {
    const rule = rules[key];
    if (!rule || rule.values.length === 0) continue;
    const only = rule.mode === "ONLY";
    const order = key === "cancelled" ? CANCEL_BUCKETS.map((b) => b.key as string) : key === "age" ? AGE_BANDS.map((b) => b.key as string) : null;
    const sorted = order ? [...rule.values].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99)) : [...rule.values].sort((a, b) => (a === UNKNOWN ? 1 : b === UNKNOWN ? -1 : a.localeCompare(b)));
    const list = sorted.map((v) => ruleValueLabel(key, v, leagueName)).join(", ");
    if (key === "cancelled") out.push(`Cancelled members, ${only ? "only" : "except"} if they cancelled: ${list}`);
    else if (key === "state") out.push(`${only ? "Only" : "Leaving out"} home state: ${list}`);
    else if (key === "age") out.push(`${only ? "Only" : "Leaving out"} ages: ${list}`);
    else out.push(`${only ? "Only" : "Leaving out"} people who were in: ${list}`);
  }
  return out;
}
