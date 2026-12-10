import { describe, expect, it } from "vitest";
import { freeBaysByTime } from "./mobile-booking.service";

describe("freeBaysByTime", () => {
  it("keys free bays by session length and club time, keeping assignment order", () => {
    const bySlot = {
      "2026-12-12T23:00:00.000Z|60": [2, 3, 4],
      "2026-12-12T23:00:00.000Z|90": [3, 4],
      "2026-12-12T23:30:00.000Z|60": [1, 10, 11],
    };
    expect(freeBaysByTime(bySlot, "America/New_York")).toEqual({
      "60": { "18:00": [2, 3, 4], "18:30": [1, 10, 11] },
      "90": { "18:00": [3, 4] },
    });
  });

  it("uses the club's clock, not UTC", () => {
    expect(freeBaysByTime({ "2026-12-12T23:00:00.000Z|60": [5] }, "America/Chicago")).toEqual({ "60": { "17:00": [5] } });
  });

  it("skips keys it can't read", () => {
    expect(freeBaysByTime({ "nonsense": [1], "not-a-date|60": [2] }, "America/New_York")).toEqual({});
  });
});
