/**
 * Membership history worked out from the list of memberships: how many members there
 * were each month, who joined, who left, who came back, how long they stay and what
 * they are worth. No database or server imports, so all of it can be unit tested.
 *
 * Everything is counted per person per location. A change of plan, or a lapse of up to
 * 30 days, is the same membership carrying on; a longer break and the person is counted
 * as having left, and as a returning member if they start again. A member who moves from
 * one location to another counts as leaving the one and joining the other, so the
 * locations always add up to the figure for all of them.
 */
import { monthIndex, ymFromIndex, ymOf } from "@/lib/forecast";

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30.4375;
const MONTH_MS = DAY_MS * MONTH_DAYS;

/** A break longer than this between two memberships means the member left and came back. */
export const RETURN_GAP_DAYS = 30;

export type MembershipSpan = {
  memberId: string;
  locationId: string;
  planName: string;
  start: Date;
  /** When the membership ended. Null while it is still running. */
  end: Date | null;
};

/** One continuous run of membership for one person at one location. */
export type Stint = {
  memberId: string;
  locationId: string;
  /** The plan the run ended on (or is on now). */
  planName: string;
  startMs: number;
  /** Infinity while it is still running. */
  endMs: number;
  /** 1 for the person's first run at the location, 2 for the first time they came back, and so on. */
  order: number;
};

/** Join each person's memberships at a location into continuous runs. */
export function memberStints(rows: MembershipSpan[], gapDays = RETURN_GAP_DAYS): Stint[] {
  const groups = new Map<string, MembershipSpan[]>();
  for (const r of rows) {
    const key = `${r.memberId}|${r.locationId}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const gap = gapDays * DAY_MS;
  const out: Stint[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.start.getTime() - b.start.getTime());
    let cur: Stint | null = null;
    let order = 0;
    for (const r of list) {
      const startMs = r.start.getTime();
      // An end before the start is a data slip: treat the membership as ending the moment it began.
      const endMs = r.end ? Math.max(r.end.getTime(), startMs) : Infinity;
      if (cur && startMs <= cur.endMs + gap) {
        if (endMs >= cur.endMs) {
          cur.endMs = endMs;
          cur.planName = r.planName;
        }
        continue;
      }
      if (cur) out.push(cur);
      order += 1;
      cur = { memberId: r.memberId, locationId: r.locationId, planName: r.planName, startMs, endMs, order };
    }
    if (cur) out.push(cur);
  }
  return out;
}

/* ── Month by month ─────────────────────────────────────────────────────── */

export type MemberMonth = {
  ym: string;
  /** Members at the start of the month (the end of the month before). */
  start: number;
  /** Members at the end of the month, frozen ones included. The current month is to date. */
  active: number;
  /** Memberships started in the month: first-time and returning together. */
  gained: number;
  /** People starting their first membership at the location. */
  firstTime: number;
  /** People starting again after having left. */
  returning: number;
  /** Memberships that ended in the month. */
  lost: number;
  /** Lost as a share of the members at the start of the month. Null when the month started with none. */
  churnPct: number | null;
};

/** The month a membership start falls in: the 1st at midnight belongs to the month it opens. */
const startIndex = (ms: number) => monthIndex(ymOf(new Date(ms)));
/** The month a membership end falls in: an end at midnight on the 1st closes the month before. */
const endIndex = (ms: number) => monthIndex(ymOf(new Date(ms - 1)));

const hasStarted = (s: Stint, nowMs: number) => s.startMs < nowMs;
const hasEnded = (s: Stint, nowMs: number) => s.endMs <= nowMs;

/** The first month any membership started in, or null when there are none. */
export function firstMonthIndex(stints: Stint[], now = new Date()): number | null {
  const started = stints.filter((s) => hasStarted(s, now.getTime()));
  return started.length ? Math.min(...started.map((s) => startIndex(s.startMs))) : null;
}

/**
 * One row a month from `fromIndex` (default: the first membership) through the current month.
 * Each month adds up: start + gained − lost = active.
 */
export function memberMonths(stints: Stint[], now = new Date(), fromIndex?: number): MemberMonth[] {
  const nowMs = now.getTime();
  const first = fromIndex ?? firstMonthIndex(stints, now);
  if (first == null) return [];
  const last = monthIndex(ymOf(now));
  const span = last - first + 1;
  if (span <= 0) return [];
  const firstTime = new Array<number>(span).fill(0);
  const returning = new Array<number>(span).fill(0);
  const lost = new Array<number>(span).fill(0);
  let before = 0; // members carried in from before `first`
  for (const s of stints) {
    if (!hasStarted(s, nowMs)) continue;
    const i = startIndex(s.startMs) - first;
    const ended = hasEnded(s, nowMs);
    const j = ended ? endIndex(s.endMs) - first : null;
    if (i < 0) {
      if (j == null || j >= 0) before += 1;
    } else if (s.order === 1) firstTime[i] += 1;
    else returning[i] += 1;
    if (j != null && j >= 0) lost[Math.min(j, span - 1)] += 1;
  }
  const out: MemberMonth[] = [];
  let running = before;
  for (let i = 0; i < span; i++) {
    const start = running;
    const gained = firstTime[i] + returning[i];
    running = start + gained - lost[i];
    out.push({ ym: ymFromIndex(first + i), start, active: running, gained, firstTime: firstTime[i], returning: returning[i], lost: lost[i], churnPct: start > 0 ? (lost[i] / start) * 100 : null });
  }
  return out;
}

/* ── Averages ───────────────────────────────────────────────────────────── */

export type MonthlyAverage = {
  /** How many finished months the average is over. */
  months: number;
  /** Average share of members leaving a month. Null when no month in the window started with members. */
  churnPct: number | null;
  joined: number;
  firstTime: number;
  returning: number;
  lost: number;
  /** Average change in members a month. */
  net: number;
};

/** Averages over the last `count` finished months (all of them when `count` is null). The current month is never included. */
export function monthlyAverage(months: MemberMonth[], currentYm: string, count: number | null): MonthlyAverage {
  const finished = months.filter((m) => m.ym < currentYm);
  const use = count == null ? finished : finished.slice(-count);
  const n = use.length;
  const mean = (pick: (m: MemberMonth) => number) => (n ? use.reduce((s, m) => s + pick(m), 0) / n : 0);
  const withChurn = use.filter((m) => m.churnPct != null);
  return {
    months: n,
    churnPct: withChurn.length ? withChurn.reduce((s, m) => s + (m.churnPct ?? 0), 0) / withChurn.length : null,
    joined: mean((m) => m.gained),
    firstTime: mean((m) => m.firstTime),
    returning: mean((m) => m.returning),
    lost: mean((m) => m.lost),
    net: mean((m) => m.gained - m.lost),
  };
}

export type MemberYear = {
  year: string;
  /** False for the current year: it is to date. */
  complete: boolean;
  months: number;
  startMembers: number;
  endMembers: number;
  firstTime: number;
  returning: number;
  lost: number;
  /** Average share leaving a month, over the year's finished months. */
  churnPct: number | null;
};

/** The same history a year at a time. */
export function memberYears(months: MemberMonth[], currentYm: string): MemberYear[] {
  const years = [...new Set(months.map((m) => m.ym.slice(0, 4)))].sort();
  return years.map((year) => {
    const rows = months.filter((m) => m.ym.startsWith(year));
    const finished = rows.filter((m) => m.ym < currentYm && m.churnPct != null);
    return {
      year,
      complete: year < currentYm.slice(0, 4),
      months: rows.length,
      startMembers: rows[0].start,
      endMembers: rows[rows.length - 1].active,
      firstTime: rows.reduce((s, m) => s + m.firstTime, 0),
      returning: rows.reduce((s, m) => s + m.returning, 0),
      lost: rows.reduce((s, m) => s + m.lost, 0),
      churnPct: finished.length ? finished.reduce((s, m) => s + (m.churnPct ?? 0), 0) / finished.length : null,
    };
  });
}

/* ── How long members stay ──────────────────────────────────────────────── */

const mean = (values: number[]) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);
const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round1 = (n: number | null) => (n == null ? null : Math.round(n * 10) / 10);

export const STAY_BUCKETS = ["Under 1 month", "1–3 months", "3–6 months", "6–12 months", "1–2 years", "Over 2 years"] as const;
const stayBucket = (months: number) => (months < 1 ? 0 : months < 3 ? 1 : months < 6 ? 2 : months < 12 ? 3 : months < 24 ? 4 : 5);

export const TENURE_BUCKETS = ["Under 3 months", "3–6 months", "6–12 months", "1–2 years", "Over 2 years"] as const;

export type MembershipLength = {
  /** Memberships that have ended. */
  ended: number;
  /** How long an ended membership lasted, in months. */
  meanMonths: number | null;
  medianMonths: number | null;
  /** Memberships running now, and how long they have been running. */
  running: number;
  runningMeanMonths: number | null;
  /** People who are no longer members, and all the months they were (every membership they held, added up). */
  peopleLeft: number;
  perPersonMeanMonths: number | null;
  /** Ended memberships by how long they lasted. */
  byStay: { bucket: string; members: number }[];
  /** Running memberships by how long they have been running. */
  tenure: { bucket: string; members: number }[];
};

export function membershipLength(stints: Stint[], now = new Date()): MembershipLength {
  const nowMs = now.getTime();
  const ended: number[] = [];
  const running: number[] = [];
  const byStay = STAY_BUCKETS.map((bucket) => ({ bucket: bucket as string, members: 0 }));
  const tenure = TENURE_BUCKETS.map((bucket) => ({ bucket: bucket as string, members: 0 }));
  const people = new Map<string, { months: number; here: boolean }>();
  for (const s of stints) {
    if (!hasStarted(s, nowMs)) continue;
    const over = hasEnded(s, nowMs);
    const months = ((over ? s.endMs : nowMs) - s.startMs) / MONTH_MS;
    const key = `${s.memberId}|${s.locationId}`;
    const p = people.get(key) ?? { months: 0, here: false };
    p.months += months;
    if (!over) p.here = true;
    people.set(key, p);
    if (over) {
      ended.push(months);
      byStay[stayBucket(months)].members += 1;
    } else {
      running.push(months);
      tenure[months < 3 ? 0 : months < 6 ? 1 : months < 12 ? 2 : months < 24 ? 3 : 4].members += 1;
    }
  }
  const gone = [...people.values()].filter((p) => !p.here).map((p) => p.months);
  return {
    ended: ended.length,
    meanMonths: round1(mean(ended)),
    medianMonths: round1(median(ended)),
    running: running.length,
    runningMeanMonths: round1(mean(running)),
    peopleLeft: gone.length,
    perPersonMeanMonths: round1(mean(gone)),
    byStay,
    tenure,
  };
}

/**
 * Share of memberships still running N months after they started (N = 1…24).
 *
 * Worked out a month at a time: of the memberships that got through month N−1 and started at
 * least N months ago, the share that also got through month N, multiplied along. Every month
 * uses all the memberships old enough to tell, so the long marks are not left to the handful
 * of oldest memberships alone, and the line can only go down. `members` is how many
 * memberships started at least N months ago.
 */
export function retentionCurve(stints: Stint[], now = new Date(), minimum = 20): { month: number; pct: number; members: number }[] {
  const nowMs = now.getTime();
  const out: { month: number; pct: number; members: number }[] = [];
  let kept = 1;
  for (let k = 1; k <= 24; k++) {
    const need = k * MONTH_MS;
    let eligible = 0;
    let reached = 0; // got through month k−1
    let through = 0; // and through month k
    for (const s of stints) {
      if (nowMs - s.startMs < need) continue;
      eligible += 1;
      const lasted = Math.min(s.endMs, nowMs) - s.startMs;
      if (lasted < need - MONTH_MS) continue;
      reached += 1;
      if (lasted >= need) through += 1;
    }
    if (eligible < minimum || reached === 0) break;
    kept *= through / reached;
    out.push({ month: k, pct: Math.round(kept * 1000) / 10, members: eligible });
  }
  return out;
}

/* ── Members who come back ──────────────────────────────────────────────── */

export type ReturningMembers = {
  /** People who have left at least once. */
  leftEver: number;
  /** Of those, the ones who started again. */
  cameBack: number;
  /** cameBack as a share of leftEver, 0–100. Null when nobody has left. */
  pct: number | null;
  /** Members today, and how many of them have been members before. */
  membersNow: number;
  returnedNow: number;
  returnedNowPct: number | null;
  /** How long a returning member was away, in months (median). */
  medianAwayMonths: number | null;
};

export function returningMembers(stints: Stint[], now = new Date()): ReturningMembers {
  const nowMs = now.getTime();
  const people = new Map<string, Stint[]>();
  for (const s of stints) {
    if (!hasStarted(s, nowMs)) continue;
    const key = `${s.memberId}|${s.locationId}`;
    const list = people.get(key);
    if (list) list.push(s);
    else people.set(key, [s]);
  }
  let leftEver = 0;
  let cameBack = 0;
  let membersNow = 0;
  let returnedNow = 0;
  const away: number[] = [];
  for (const list of people.values()) {
    list.sort((a, b) => a.startMs - b.startMs);
    if (list.some((s) => hasEnded(s, nowMs))) leftEver += 1;
    if (list.length > 1) cameBack += 1;
    const last = list[list.length - 1];
    if (!hasEnded(last, nowMs)) {
      membersNow += 1;
      if (last.order > 1) returnedNow += 1;
    }
    for (let i = 1; i < list.length; i++) away.push((list[i].startMs - list[i - 1].endMs) / MONTH_MS);
  }
  return {
    leftEver,
    cameBack,
    pct: leftEver > 0 ? (cameBack / leftEver) * 100 : null,
    membersNow,
    returnedNow,
    returnedNowPct: membersNow > 0 ? (returnedNow / membersNow) * 100 : null,
    medianAwayMonths: round1(median(away)),
  };
}

/* ── Joining months, followed ───────────────────────────────────────────── */

export type Cohort = {
  ym: string;
  joined: number;
  /** Share whose membership lasted at least this many months. Null until every member of the month has had the chance. */
  kept: { months: number; pct: number | null }[];
  /** Share who are members today. */
  herePct: number;
};

export const COHORT_MARKS = [1, 3, 6, 12] as const;

/** The members who started in each of the last `count` months, and how many of them stayed. Newest month last. */
export function joinCohorts(stints: Stint[], now = new Date(), count = 18): Cohort[] {
  const nowMs = now.getTime();
  const last = monthIndex(ymOf(now));
  const byMonth = new Map<number, Stint[]>();
  for (const s of stints) {
    if (!hasStarted(s, nowMs)) continue;
    const i = startIndex(s.startMs);
    if (i <= last - count || i > last) continue;
    const list = byMonth.get(i);
    if (list) list.push(s);
    else byMonth.set(i, [s]);
  }
  const out: Cohort[] = [];
  for (let i = last - count + 1; i <= last; i++) {
    const list = byMonth.get(i) ?? [];
    if (list.length === 0) continue;
    // The month's last joiner started before the end of the month, so everyone has had N months once that end is N months back.
    const monthEnd = Date.UTC(Math.floor((i + 1) / 12), (i + 1) % 12, 1);
    out.push({
      ym: ymFromIndex(i),
      joined: list.length,
      kept: COHORT_MARKS.map((months) => ({
        months,
        pct: nowMs - monthEnd >= months * MONTH_MS ? (list.filter((s) => Math.min(s.endMs, nowMs) - s.startMs >= months * MONTH_MS).length / list.length) * 100 : null,
      })),
      herePct: (list.filter((s) => !hasEnded(s, nowMs)).length / list.length) * 100,
    });
  }
  return out;
}

/* ── By plan, and through the year ──────────────────────────────────────── */

export type PlanStay = { plan: string; membersNow: number; left12: number; meanStayMonths: number | null };

/** Each plan: members on it now, how many left it in the last 12 months, and how long those who left had stayed. */
export function stayByPlan(stints: Stint[], now = new Date()): PlanStay[] {
  const nowMs = now.getTime();
  const yearAgo = nowMs - 365 * DAY_MS;
  const plans = new Map<string, { membersNow: number; left12: number; stays: number[] }>();
  for (const s of stints) {
    if (!hasStarted(s, nowMs)) continue;
    const p = plans.get(s.planName) ?? { membersNow: 0, left12: 0, stays: [] };
    if (hasEnded(s, nowMs)) {
      p.stays.push((s.endMs - s.startMs) / MONTH_MS);
      if (s.endMs > yearAgo) p.left12 += 1;
    } else p.membersNow += 1;
    plans.set(s.planName, p);
  }
  return [...plans.entries()]
    .map(([plan, p]) => ({ plan, membersNow: p.membersNow, left12: p.left12, meanStayMonths: round1(mean(p.stays)) }))
    .sort((a, b) => b.membersNow - a.membersNow || b.left12 - a.left12);
}

const CALENDAR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** What an average January, February… looks like: members joining and leaving, over the finished months on record. Empty with under a year of history. */
export function seasonalPattern(months: MemberMonth[], currentYm: string): { label: string; joined: number; lost: number; years: number }[] {
  const finished = months.filter((m) => m.ym < currentYm);
  if (finished.length < 12) return [];
  return CALENDAR.map((label, i) => {
    const rows = finished.filter((m) => Number(m.ym.slice(5, 7)) - 1 === i);
    const n = rows.length;
    return { label, joined: n ? rows.reduce((s, m) => s + m.gained, 0) / n : 0, lost: n ? rows.reduce((s, m) => s + m.lost, 0) / n : 0, years: n };
  });
}

/* ── What members have paid ─────────────────────────────────────────────── */

export type PaidGroup = { people: number; averageCents: number | null };
export type PaidPerMember = {
  /** Everyone who has ever held a membership. */
  everyone: PaidGroup;
  /** People who are no longer members: what a member came to in the end. */
  left: PaidGroup;
  /** Members today: what they have paid so far. */
  current: PaidGroup;
};

/**
 * What an average member has paid, from the payments themselves. `paid` is everything a person
 * has paid at a location less refunds, keyed `memberId|locationId`.
 */
export function paidPerMember(stints: Stint[], paid: Map<string, number>, now = new Date()): PaidPerMember {
  const nowMs = now.getTime();
  const here = new Map<string, boolean>();
  for (const s of stints) {
    if (!hasStarted(s, nowMs)) continue;
    const key = `${s.memberId}|${s.locationId}`;
    here.set(key, (here.get(key) ?? false) || !hasEnded(s, nowMs));
  }
  const group = (keys: string[]): PaidGroup => ({ people: keys.length, averageCents: keys.length ? keys.reduce((s, k) => s + (paid.get(k) ?? 0), 0) / keys.length : null });
  const all = [...here.keys()];
  return { everyone: group(all), left: group(all.filter((k) => !here.get(k))), current: group(all.filter((k) => here.get(k))) };
}

/* ── Everything, for one set of locations ───────────────────────────────── */

export type MemberAnalytics = {
  currentYm: string;
  months: MemberMonth[];
  /** Averages over the last 3, 6 and 12 finished months, and over all of them. */
  average: { m3: MonthlyAverage; m6: MonthlyAverage; m12: MonthlyAverage; all: MonthlyAverage };
  years: MemberYear[];
  length: MembershipLength;
  /** How long a member stays at the rate members have been leaving over the last 12 months (100 ÷ the monthly share). */
  impliedStayMonths: number | null;
  retention: { month: number; pct: number; members: number }[];
  returning: ReturningMembers;
  /** Of the memberships started in the last 12 finished months, the share that were people coming back. */
  returningJoinsPct: number | null;
  cohorts: Cohort[];
  plans: PlanStay[];
  seasons: { label: string; joined: number; lost: number; years: number }[];
  paid: PaidPerMember | null;
};

export function buildMemberAnalytics(rows: MembershipSpan[], now = new Date(), paid?: Map<string, number> | null): MemberAnalytics {
  const stints = memberStints(rows);
  const currentYm = ymOf(now);
  const months = memberMonths(stints, now);
  const m12 = monthlyAverage(months, currentYm, 12);
  return {
    currentYm,
    months,
    average: { m3: monthlyAverage(months, currentYm, 3), m6: monthlyAverage(months, currentYm, 6), m12, all: monthlyAverage(months, currentYm, null) },
    years: memberYears(months, currentYm),
    length: membershipLength(stints, now),
    impliedStayMonths: m12.churnPct != null && m12.churnPct > 0 ? 100 / m12.churnPct : null,
    retention: retentionCurve(stints, now),
    returning: returningMembers(stints, now),
    returningJoinsPct: m12.joined > 0 ? (m12.returning / m12.joined) * 100 : null,
    cohorts: joinCohorts(stints, now),
    plans: stayByPlan(stints, now),
    seasons: seasonalPattern(months, currentYm),
    paid: paid ? paidPerMember(stints, paid, now) : null,
  };
}
