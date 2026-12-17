// Membership history: who joined, who left, who came back and how long they stay.
import { describe, expect, it } from "vitest";
import {
  type Stint, buildMemberAnalytics, joinCohorts, memberMonths, memberStints, memberYears, membershipLength, monthlyAverage, paidPerMember, retentionCurve, returningMembers, seasonalPattern, stayByPlan,
  type MembershipSpan,
} from "@/lib/member-analytics";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const m = (memberId: string, start: string, end: string | null = null, extra: Partial<MembershipSpan> = {}): MembershipSpan => ({ memberId, locationId: "lou", planName: "The Tin Cup", start: day(start), end: end ? day(end) : null, ...extra });
const NOW = new Date("2026-06-15T12:00:00Z");

describe("memberStints", () => {
  it("treats a change of plan as the same membership carrying on", () => {
    const stints = memberStints([m("a", "2026-01-10", "2026-03-10"), m("a", "2026-03-10", null, { planName: "The Noonan" })]);
    expect(stints).toHaveLength(1);
    expect(stints[0]).toMatchObject({ order: 1, planName: "The Noonan", endMs: Infinity });
    expect(new Date(stints[0].startMs).toISOString().slice(0, 10)).toBe("2026-01-10");
  });

  it("bridges a lapse of up to 30 days, and no longer", () => {
    expect(memberStints([m("a", "2026-01-01", "2026-02-01"), m("a", "2026-03-03", null)])).toHaveLength(1); // 30 days
    const apart = memberStints([m("a", "2026-01-01", "2026-02-01"), m("a", "2026-03-04", null)]); // 31 days
    expect(apart.map((s) => s.order)).toEqual([1, 2]);
  });

  it("keeps two memberships held at once as one, ending when the later one ends", () => {
    const stints = memberStints([m("a", "2026-01-01", "2026-05-01"), m("a", "2026-02-01", "2026-03-01")]);
    expect(stints).toHaveLength(1);
    expect(new Date(stints[0].endMs).toISOString().slice(0, 10)).toBe("2026-05-01");
  });

  it("counts a member who moves to another location as leaving one and joining the other", () => {
    const stints = memberStints([m("a", "2026-01-01", "2026-03-01"), m("a", "2026-03-01", null, { locationId: "clk" })]);
    expect(stints.map((s) => [s.locationId, s.order, Number.isFinite(s.endMs)])).toEqual([["lou", 1, true], ["clk", 1, false]]);
  });

  it("survives a membership whose end is before its start", () => {
    const [s] = memberStints([m("a", "2026-03-10", "2026-03-01")]);
    expect(s.endMs).toBe(s.startMs);
  });
});

describe("memberMonths", () => {
  const rows = [
    m("a", "2026-01-05"), // still here
    m("b", "2026-01-20", "2026-03-10"), // left in March
    m("c", "2026-02-01", "2026-02-20"), // joined and left inside February
    m("b", "2026-05-02"), // back in May, after 53 days away
    m("d", "2026-06-01"), // joined on the 1st of the current month
  ];
  const months = memberMonths(memberStints(rows), NOW);

  it("counts joins, returns and leavers in the month they happened", () => {
    expect(months.map((x) => [x.ym, x.start, x.firstTime, x.returning, x.lost, x.active])).toEqual([
      ["2026-01", 0, 2, 0, 0, 2],
      ["2026-02", 2, 1, 0, 1, 2],
      ["2026-03", 2, 0, 0, 1, 1],
      ["2026-04", 1, 0, 0, 0, 1],
      ["2026-05", 1, 0, 1, 0, 2],
      ["2026-06", 2, 1, 0, 0, 3],
    ]);
  });

  it("adds up every month: start + joined − left = end", () => {
    for (const x of months) expect(x.start + x.gained - x.lost).toBe(x.active);
    for (let i = 1; i < months.length; i++) expect(months[i].start).toBe(months[i - 1].active);
  });

  it("gives the share leaving against the members the month started with", () => {
    expect(months[0].churnPct).toBeNull(); // nobody to lose
    expect(months[1].churnPct).toBe(50);
    expect(months[2].churnPct).toBe(50);
    expect(months[3].churnPct).toBe(0);
  });

  it("puts a start at midnight on the 1st in the month it opens, and an end then in the month it closes", () => {
    const edge = memberMonths(memberStints([m("a", "2026-02-01", "2026-04-01")]), NOW);
    expect(edge.map((x) => [x.ym, x.gained, x.lost, x.active]).slice(0, 4)).toEqual([["2026-02", 1, 0, 1], ["2026-03", 0, 1, 0], ["2026-04", 0, 0, 0], ["2026-05", 0, 0, 0]]);
  });

  it("leaves out a membership that has not started yet", () => {
    const future = memberMonths(memberStints([m("a", "2026-05-01"), m("z", "2026-07-01")]), NOW);
    expect(future.at(-1)).toMatchObject({ ym: "2026-06", active: 1 });
  });

  it("the locations add up to all of them, month by month", () => {
    const both = [...rows, m("e", "2026-02-10", "2026-04-15", { locationId: "clk" }), m("a", "2026-03-01", null, { locationId: "clk" })];
    const stints = memberStints(both);
    const all = memberMonths(stints, NOW);
    const first = 2026 * 12;
    const lou = memberMonths(stints.filter((s) => s.locationId === "lou"), NOW, first);
    const clk = memberMonths(stints.filter((s) => s.locationId === "clk"), NOW, first);
    expect(lou).toHaveLength(all.length);
    for (let i = 0; i < all.length; i++) {
      for (const key of ["start", "active", "gained", "firstTime", "returning", "lost"] as const) expect(lou[i][key] + clk[i][key]).toBe(all[i][key]);
    }
  });

  it("carries in members from before the first month asked for", () => {
    const later = memberMonths(memberStints(rows), NOW, 2026 * 12 + 3); // from April
    expect(later[0]).toMatchObject({ ym: "2026-04", start: 1, active: 1 });
  });

  it("is empty with no memberships", () => {
    expect(memberMonths([], NOW)).toEqual([]);
  });
});

describe("averages and years", () => {
  const rows = [m("a", "2025-11-05"), m("b", "2025-12-20", "2026-03-10"), m("c", "2026-02-01", "2026-02-20"), m("b", "2026-05-02"), m("d", "2026-06-01")];
  const months = memberMonths(memberStints(rows), NOW);

  it("averages finished months only, never the month in progress", () => {
    const avg = monthlyAverage(months, "2026-06", 3); // March, April, May
    expect(avg.months).toBe(3);
    expect(avg.joined).toBeCloseTo(1 / 3);
    expect(avg.returning).toBeCloseTo(1 / 3);
    expect(avg.firstTime).toBe(0);
    expect(avg.lost).toBeCloseTo(1 / 3);
    expect(avg.churnPct).toBeCloseTo((50 + 0 + 0) / 3);
    expect(monthlyAverage(months, "2026-06", null).months).toBe(7); // Nov through May
  });

  it("skips months that started with nobody when averaging the share leaving", () => {
    const avg = monthlyAverage(months, "2026-06", null);
    // November started empty; December through May: 0, 0, 50 (c in Feb: 1 of 2), 50, 0, 0.
    expect(avg.churnPct).toBeCloseTo(100 / 6);
  });

  it("has no average with no finished month", () => {
    expect(monthlyAverage(months, "2025-11", 12)).toMatchObject({ months: 0, churnPct: null, joined: 0 });
  });

  it("sums a year and marks the current one as to date", () => {
    const years = memberYears(months, "2026-06");
    expect(years.map((y) => [y.year, y.complete, y.firstTime, y.returning, y.lost, y.startMembers, y.endMembers])).toEqual([
      ["2025", true, 2, 0, 0, 0, 2],
      ["2026", false, 2, 1, 2, 2, 3],
    ]);
  });
});

describe("how long members stay", () => {
  const rows = [
    m("a", "2025-06-15"), // running 12 months
    m("b", "2026-01-01", "2026-03-01"), // about 2 months
    m("c", "2025-01-01", "2025-07-01"), // about 6 months
    m("c", "2026-01-01", "2026-02-01"), // back for 1 month, gone again
    m("d", "2026-05-15"), // running 1 month
  ];
  const stints = memberStints(rows);

  it("averages memberships that have ended, and separately the ones still running", () => {
    const len = membershipLength(stints, NOW);
    expect(len.ended).toBe(3);
    expect(len.meanMonths).toBeCloseTo((59 + 181 + 31) / 30.4375 / 3, 1);
    expect(len.medianMonths).toBeCloseTo(59 / 30.4375, 1);
    expect(len.running).toBe(2);
    expect(len.runningMeanMonths).toBeCloseTo((365.5 + 31.5) / 30.4375 / 2, 1);
  });

  it("adds a returning member's memberships together for the time one person stays in all", () => {
    const len = membershipLength(stints, NOW);
    expect(len.peopleLeft).toBe(2); // b and c
    expect(len.perPersonMeanMonths).toBeCloseTo((59 + (181 + 31)) / 30.4375 / 2, 1);
  });

  it("sorts ended memberships by how long they lasted and running ones by how long so far", () => {
    const len = membershipLength(stints, NOW);
    expect(Object.fromEntries(len.byStay.map((b) => [b.bucket, b.members]))).toMatchObject({ "Under 1 month": 0, "1–3 months": 2, "3–6 months": 1 });
    expect(Object.fromEntries(len.tenure.map((b) => [b.bucket, b.members]))).toMatchObject({ "Under 3 months": 1, "1–2 years": 1 });
  });

  it("measures retention on each membership, so a member who left and came back was not there in between", () => {
    const curve = retentionCurve(stints, NOW, 1);
    // 3 months on: a kept; b (2 months), c first (6 months) kept, c second (1 month) not; d too new.
    expect(curve.find((r) => r.month === 3)).toEqual({ month: 3, pct: 50, members: 4 });
    expect(retentionCurve(stints, NOW)).toEqual([]); // under 20 memberships: not shown
  });

  it("never shows more members staying at a later month than at an earlier one", () => {
    // Old memberships that all lasted, and a recent batch that mostly left early: looking only at
    // the memberships old enough for each mark would make the line climb where the old ones take over.
    const day = 86_400_000;
    const at = (daysAgo: number) => NOW.getTime() - daysAgo * day;
    const mk = (i: number, startDaysAgo: number, lastedDays: number | null): Stint => ({ memberId: `m${i}`, locationId: "L", planName: "Plan", startMs: at(startDaysAgo), endMs: lastedDays === null ? Number.POSITIVE_INFINITY : at(startDaysAgo - lastedDays), order: 1 });
    const many = [
      ...Array.from({ length: 30 }, (_, i) => mk(i, 720, null)),
      ...Array.from({ length: 60 }, (_, i) => mk(100 + i, 300, i < 45 ? 45 : null)),
    ];
    const curve = retentionCurve(many, NOW);
    expect(curve.length).toBeGreaterThan(12);
    for (let i = 1; i < curve.length; i++) expect(curve[i].pct).toBeLessThanOrEqual(curve[i - 1].pct);
    expect(curve.find((r) => r.month === 1)!.pct).toBe(100);
    expect(curve.find((r) => r.month === 2)!.pct).toBe(50); // 45 of 90 gone in their second month
    expect(curve.find((r) => r.month === 12)!.pct).toBe(50); // and nobody since
  });
});

describe("members who come back", () => {
  it("counts who left, who came back, and who among today's members had been before", () => {
    const rows = [m("a", "2025-06-15"), m("b", "2026-01-01", "2026-03-01"), m("c", "2025-01-01", "2025-07-01"), m("c", "2026-01-01"), m("d", "2025-01-01", "2025-03-01"), m("d", "2025-09-01", "2025-11-01")];
    const r = returningMembers(memberStints(rows), NOW);
    expect(r).toMatchObject({ leftEver: 3, cameBack: 2, membersNow: 2, returnedNow: 1 });
    expect(r.pct).toBeCloseTo(66.7, 1);
    expect(r.returnedNowPct).toBe(50);
    expect(r.medianAwayMonths).toBeCloseTo(184 / 30.4375, 1); // both were away six months
  });

  it("has no percentage when nobody has left", () => {
    expect(returningMembers(memberStints([m("a", "2026-01-01")]), NOW)).toMatchObject({ leftEver: 0, cameBack: 0, pct: null, medianAwayMonths: null });
  });
});

describe("joining months", () => {
  const rows = [m("a", "2026-01-05"), m("b", "2026-01-20", "2026-03-25"), m("c", "2026-01-25", "2026-02-10"), m("d", "2026-05-20")];
  const cohorts = joinCohorts(memberStints(rows), NOW);

  it("follows the members who started in a month", () => {
    const jan = cohorts.find((c) => c.ym === "2026-01")!;
    expect(jan.joined).toBe(3);
    expect(jan.kept.map((k) => [k.months, k.pct == null ? null : Math.round(k.pct)])).toEqual([[1, 67], [3, 33], [6, null], [12, null]]);
    expect(Math.round(jan.herePct)).toBe(33);
  });

  it("shows nothing for a mark the month's members have not all reached", () => {
    const may = cohorts.find((c) => c.ym === "2026-05")!;
    expect(may.kept.every((k) => k.pct == null)).toBe(true); // May ended two weeks ago
    expect(may.herePct).toBe(100);
  });

  it("skips months nobody joined in", () => {
    expect(cohorts.map((c) => c.ym)).toEqual(["2026-01", "2026-05"]);
  });
});

describe("plans, seasons and what members paid", () => {
  it("lists each plan with its members now and those who left in the last 12 months", () => {
    const rows = [m("a", "2025-06-15"), m("b", "2026-01-01", "2026-03-01"), m("c", "2024-01-01", "2024-07-01"), m("d", "2026-02-01", null, { planName: "The Noonan" })];
    expect(stayByPlan(memberStints(rows), NOW)).toEqual([
      { plan: "The Tin Cup", membersNow: 1, left12: 1, meanStayMonths: 4 },
      { plan: "The Noonan", membersNow: 1, left12: 0, meanStayMonths: null },
    ]);
  });

  it("averages each calendar month over the years on record, and waits for a year of history", () => {
    const rows = [m("a", "2024-01-10", "2024-04-10"), m("b", "2025-01-10", "2025-04-20"), m("c", "2025-01-15")];
    const months = memberMonths(memberStints(rows), NOW);
    const seasons = seasonalPattern(months, "2026-06");
    expect(seasons.find((s) => s.label === "Jan")).toEqual({ label: "Jan", joined: 1, lost: 0, years: 3 });
    // April 2024 and April 2025 each lost one; April 2026 lost nobody.
    const april = seasons.find((s) => s.label === "Apr")!;
    expect(april.years).toBe(3);
    expect(april.lost).toBeCloseTo(2 / 3);
    expect(seasonalPattern(months.slice(-6), "2026-06")).toEqual([]);
  });

  it("averages what was paid by members who have left and by those still here", () => {
    const rows = [m("a", "2025-06-15"), m("b", "2026-01-01", "2026-03-01"), m("c", "2025-01-01", "2025-07-01")];
    const paid = new Map([["a|lou", 120000], ["b|lou", 19000], ["c|lou", 57000]]);
    const p = paidPerMember(memberStints(rows), paid, NOW);
    expect(p.left).toEqual({ people: 2, averageCents: 38000 });
    expect(p.current).toEqual({ people: 1, averageCents: 120000 });
    expect(p.everyone.people).toBe(3);
    expect(p.everyone.averageCents).toBeCloseTo(196000 / 3);
  });

  it("counts a member with no payment on record as having paid nothing", () => {
    const p = paidPerMember(memberStints([m("a", "2026-01-01", "2026-02-01")]), new Map(), NOW);
    expect(p.left).toEqual({ people: 1, averageCents: 0 });
    expect(p.current).toEqual({ people: 0, averageCents: null });
  });
});

describe("buildMemberAnalytics", () => {
  it("puts it together, and works out the stay implied by the share leaving", () => {
    const rows: MembershipSpan[] = [];
    // Ten members from mid 2025; one leaves in each of the first five months of 2026.
    for (let i = 0; i < 10; i++) rows.push(m(`m${i}`, "2025-06-01", i < 5 ? `2026-0${i + 1}-15` : null));
    const a = buildMemberAnalytics(rows, NOW);
    expect(a.months.at(-1)).toMatchObject({ ym: "2026-06", active: 5 });
    expect(a.average.m12.months).toBe(12);
    // Jan–May lose 1 of 10, 9, 8, 7, 6; July–December lose nobody; June 2025 started with no members, so it is not averaged.
    const expected = (10 + 100 / 9 + 12.5 + 100 / 7 + 100 / 6) / 11;
    expect(a.average.m12.churnPct).toBeCloseTo(expected);
    expect(a.impliedStayMonths).toBeCloseTo(100 / expected);
    expect(a.returningJoinsPct).toBe(0);
    expect(a.paid).toBeNull();
  });

  it("is empty, not broken, with no memberships", () => {
    const a = buildMemberAnalytics([], NOW);
    expect(a.months).toEqual([]);
    expect(a.average.m12).toMatchObject({ months: 0, churnPct: null });
    expect(a.impliedStayMonths).toBeNull();
    expect(a.returningJoinsPct).toBeNull();
    expect(a.returning.pct).toBeNull();
  });
});
