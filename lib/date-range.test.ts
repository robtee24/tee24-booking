import { describe, expect, it } from "vitest";
import { rangeBounds, rangeDates } from "@/components/admin/staff/DateRangeSelect";

describe("date ranges", () => {
  const now = new Date(2026, 11, 10, 13, 0, 0);

  it("12 months runs from the same day last year through today", () => {
    const b = rangeBounds("12m", now);
    expect(b.start).toEqual(new Date(2025, 11, 10));
    expect(rangeDates(b)).toBe("Dec 10, 2025 – Dec 10, 2026");
  });

  it("year to date starts on January 1", () => {
    expect(rangeDates(rangeBounds("ytd", now))).toBe("Jan 1, 2026 – Dec 10, 2026");
  });

  it("shows one date when the range is a single day", () => {
    expect(rangeDates({ start: new Date(2026, 11, 10), end: new Date(2026, 11, 10, 13) })).toBe("Dec 10, 2026");
  });
});
