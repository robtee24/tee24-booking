import { describe, expect, it } from "vitest";
import { backdatedStart, parseSwitchStart, SwitchStartError } from "./switch-start";

describe("parseSwitchStart", () => {
  it("defaults to the standing rule", () => {
    expect(parseSwitchStart(undefined, undefined)).toEqual({ when: "auto" });
    expect(parseSwitchStart(null, "2026-12-11")).toEqual({ when: "auto" });
    expect(parseSwitchStart("", null)).toEqual({ when: "auto" });
    expect(parseSwitchStart("auto", null)).toEqual({ when: "auto" });
  });

  it("reads today and the start of the period", () => {
    expect(parseSwitchStart("now", null)).toEqual({ when: "now" });
    expect(parseSwitchStart("period", "ignored")).toEqual({ when: "period" });
  });

  it("needs a real date for a chosen day", () => {
    expect(parseSwitchStart("date", " 2026-12-11 ")).toEqual({ when: "date", date: "2026-12-11" });
    for (const bad of [undefined, "", "12/11/2026", "2026-13-40", "2026-02-31", 20261211]) expect(() => parseSwitchStart("date", bad)).toThrow(SwitchStartError);
  });

  it("refuses anything else", () => {
    expect(() => parseSwitchStart("yesterday", null)).toThrow("Choose when the switch starts");
    expect(() => parseSwitchStart(5, null)).toThrow(SwitchStartError);
  });
});

describe("backdatedStart", () => {
  const tz = "America/New_York";
  // Joined Dec 11 at 11:39 AM Eastern; paid through Jan 11.
  const period = { start: new Date("2026-12-11T16:39:00Z"), end: new Date("2027-01-11T16:39:00Z") };
  const now = new Date("2026-12-13T23:30:00Z"); // Dec 13, 6:30 PM Eastern

  it("uses the moment the period began for its first day", () => {
    expect(backdatedStart(period, "2026-12-11", now, tz)).toBe(period.start);
  });

  it("uses the start of the day at the club for a day inside the period", () => {
    expect(backdatedStart(period, "2026-12-12", now, tz).toISOString()).toBe("2026-12-12T05:00:00.000Z");
  });

  it("is simply now for today", () => {
    expect(backdatedStart(period, "2026-12-13", now, tz)).toBe(now);
  });

  it("goes by the day at the club, not in UTC", () => {
    // 9 PM Eastern on Dec 13 is already Dec 14 in UTC: Dec 14 is still tomorrow at the club.
    const late = new Date("2026-12-14T02:00:00Z");
    expect(backdatedStart(period, "2026-12-13", late, tz)).toBe(late);
    expect(() => backdatedStart(period, "2026-12-14", late, tz)).toThrow("can't start in the future");
  });

  it("can't go back before the period or forward past today", () => {
    expect(() => backdatedStart(period, "2026-12-10", now, tz)).toThrow("The switch can go back as far as Dec 11, 2026");
    expect(() => backdatedStart(period, "2026-12-14", now, tz)).toThrow("can't start in the future");
  });
});
