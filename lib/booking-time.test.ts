import { describe, expect, it } from "vitest";
import { addDaysYmd, addMinutes, bookingDays, bookingWindow, bookingWindowEndYmd, hhmmInTz, hhmmLabel, minutesLabel, money, ymdInTz, ymdLabel } from "./booking-time";

describe("club calendar", () => {
  it("reads the day and time at the club, not where the visitor is", () => {
    const at = new Date("2026-12-13T03:30:00Z"); // 10:30 PM the night before in Louisville
    expect(ymdInTz(at, "America/New_York")).toBe("2026-12-12");
    expect(hhmmInTz(at, "America/New_York")).toBe("22:30");
    expect(hhmmInTz(new Date("2026-12-13T05:00:00Z"), "America/New_York")).toBe("00:00");
  });

  it("steps days across month and year ends", () => {
    expect(addDaysYmd("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysYmd("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("labels days and times", () => {
    expect(ymdLabel("2026-12-12")).toBe("Sat, Dec 12");
    expect(hhmmLabel("00:00")).toBe("12:00 AM");
    expect(hhmmLabel("12:30")).toBe("12:30 PM");
    expect(hhmmLabel("18:00")).toBe("6:00 PM");
  });
});

describe("booking window", () => {
  it("adds the session length", () => {
    expect(addMinutes("18:00", 90)).toEqual({ time: "19:30", dayOffset: 0 });
    expect(bookingWindow("2026-12-12", "18:00", 60)).toEqual({ startLocal: "2026-12-12T18:00:00", endLocal: "2026-12-12T19:00:00" });
  });

  it("rolls into the next day past midnight", () => {
    expect(bookingWindow("2026-12-31", "23:00", 120)).toEqual({ startLocal: "2026-12-31T23:00:00", endLocal: "2027-01-01T01:00:00" });
  });
});

describe("labels", () => {
  it("names session lengths", () => {
    expect([30, 60, 90, 120, 180].map(minutesLabel)).toEqual(["30 min", "1 hr", "1.5 hrs", "2 hrs", "3 hrs"]);
  });

  it("prints money without needless cents", () => {
    expect(money(5000)).toBe("$50");
    expect(money(5150)).toBe("$51.50");
    expect(money(0)).toBe("$0");
  });
});

describe("days open for reservations", () => {
  it("runs one calendar month ahead, to the same date next month", () => {
    expect(bookingWindowEndYmd("2026-12-11")).toBe("2027-01-11");
    expect(bookingWindowEndYmd("2026-06-01")).toBe("2026-07-01");
    const days = bookingDays("2026-12-11");
    expect(days[0]).toBe("2026-12-11");
    expect(days[days.length - 1]).toBe("2027-01-11");
    expect(days).toHaveLength(32);
    expect(new Set(days).size).toBe(days.length);
  });

  it("stops at the end of a shorter month", () => {
    expect(bookingWindowEndYmd("2027-01-31")).toBe("2027-02-28");
    expect(bookingWindowEndYmd("2028-01-30")).toBe("2028-02-29");
    expect(bookingWindowEndYmd("2026-08-31")).toBe("2026-09-30");
    expect(bookingDays("2027-01-31")).toHaveLength(29);
    expect(bookingDays("2027-02-01")).toHaveLength(29);
  });
});
