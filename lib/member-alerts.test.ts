import { describe, expect, it } from "vitest";
import { daysSince, lastLocalDays, localDay, overdueBucket, riskLevel, topBy, visitGapBucket, VISIT_GAP_BUCKETS, OVERDUE_BUCKETS } from "./member-alerts";

const NOW = new Date("2026-12-10T22:00:00Z");

describe("daysSince", () => {
  it("counts whole days and never goes negative", () => {
    expect(daysSince("2026-12-10T01:00:00Z", NOW)).toBe(0);
    expect(daysSince("2026-12-08T23:00:00Z", NOW)).toBe(1);
    expect(daysSince("2026-11-10T22:00:00Z", NOW)).toBe(30);
    expect(daysSince("2027-01-01T00:00:00Z", NOW)).toBe(0);
    expect(daysSince(null, NOW)).toBeNull();
  });
});

describe("visitGapBucket", () => {
  it("places each gap in its bucket", () => {
    const label = (d: number | null) => VISIT_GAP_BUCKETS[visitGapBucket(d)];
    expect(label(0)).toBe("0–7 days");
    expect(label(7)).toBe("0–7 days");
    expect(label(8)).toBe("8–14 days");
    expect(label(30)).toBe("15–30 days");
    expect(label(31)).toBe("31–60 days");
    expect(label(90)).toBe("61–90 days");
    expect(label(91)).toBe("Over 90 days");
    expect(label(null)).toBe("Never visited");
  });
});

describe("riskLevel", () => {
  it("grades by time since the last visit", () => {
    expect(riskLevel(3, 400)).toBeNull();
    expect(riskLevel(14, 400)).toBeNull();
    expect(riskLevel(15, 400)).toBe("WATCH");
    expect(riskLevel(30, 400)).toBe("WATCH");
    expect(riskLevel(31, 400)).toBe("MEDIUM");
    expect(riskLevel(60, 400)).toBe("MEDIUM");
    expect(riskLevel(61, 400)).toBe("HIGH");
  });
  it("gives a new member two weeks before worrying", () => {
    expect(riskLevel(null, 5)).toBeNull();
    expect(riskLevel(null, 20)).toBe("WATCH");
    expect(riskLevel(null, 45)).toBe("HIGH");
    expect(riskLevel(null, null)).toBe("HIGH");
  });
});

describe("overdueBucket", () => {
  it("groups overdue invoices by age", () => {
    const label = (d: number) => OVERDUE_BUCKETS[overdueBucket(d)];
    expect(label(0)).toBe("Up to 7 days");
    expect(label(8)).toBe("8–30 days");
    expect(label(45)).toBe("31–60 days");
    expect(label(75)).toBe("61–90 days");
    expect(label(200)).toBe("Over 90 days");
  });
});

describe("local days", () => {
  it("uses the club's day, not UTC", () => {
    expect(localDay("2026-12-11T03:30:00Z", "America/New_York")).toBe("2026-12-10");
    expect(localDay("2026-12-11T05:30:00Z", "America/New_York")).toBe("2026-12-11");
  });
  it("lists the last days oldest first", () => {
    expect(lastLocalDays(3, "America/New_York", NOW)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
  });
});

describe("topBy", () => {
  it("ranks, drops zeros and keeps ties in order", () => {
    const rows = [{ n: "a", v: 2 }, { n: "b", v: 5 }, { n: "c", v: 0 }, { n: "d", v: 5 }, { n: "e", v: 1 }];
    expect(topBy(rows, (r) => r.v, 3).map((r) => r.n)).toEqual(["b", "d", "a"]);
  });
});
