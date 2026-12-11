import { describe, expect, it } from "vitest";
import { checkInDay } from "./check-in-day";

describe("checkInDay", () => {
  it("runs midnight to midnight at the club, not in UTC", () => {
    // 9:30 PM on Dec 11 in Louisville is already Dec 12 in UTC.
    const d = checkInDay(new Date("2026-12-12T02:30:00Z"), "America/New_York");
    expect(d.day).toBe("2026-12-11");
    expect(d.start.toISOString()).toBe("2026-12-11T05:00:00.000Z");
    expect(d.end.toISOString()).toBe("2026-12-12T05:00:00.000Z");
  });

  it("puts a door open before midnight and a bay sign-in after it on different days", () => {
    const door = checkInDay(new Date("2026-12-12T04:55:00Z"), "America/New_York");
    const bay = checkInDay(new Date("2026-12-12T05:05:00Z"), "America/New_York");
    expect(door.day).toBe("2026-12-11");
    expect(bay.day).toBe("2026-12-12");
    expect(door.end).toEqual(bay.start);
  });

  it("covers the 23- and 25-hour days when the clocks change", () => {
    const spring = checkInDay(new Date("2026-03-08T15:00:00Z"), "America/New_York");
    expect((spring.end.getTime() - spring.start.getTime()) / 3_600_000).toBe(23);
    const fall = checkInDay(new Date("2026-11-01T15:00:00Z"), "America/New_York");
    expect((fall.end.getTime() - fall.start.getTime()) / 3_600_000).toBe(25);
  });

  it("falls back to Eastern time when a club has no time zone", () => {
    expect(checkInDay(new Date("2026-12-12T02:30:00Z"), null).day).toBe("2026-12-11");
  });
});
