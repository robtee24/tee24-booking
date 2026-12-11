import { describe, expect, it } from "vitest";
import { kioskSwitches, kioskVersionAtLeast } from "./kiosk-switches";

const ON = { bayAppEnabled: true, bayAppWalkInBooking: true, bayAppGuestEnforcement: true, bayAppAutoCancelOnTimeout: true, bayAppUnlockMinutes: 10, timezone: "America/Chicago" };

describe("kioskVersionAtLeast", () => {
  it("compares versions by number, not by text", () => {
    expect(kioskVersionAtLeast("1.5.1", "1.5.1")).toBe(true);
    expect(kioskVersionAtLeast("1.5.2", "1.5.1")).toBe(true);
    expect(kioskVersionAtLeast("1.10.0", "1.5.1")).toBe(true);
    expect(kioskVersionAtLeast("2.0.0", "1.5.1")).toBe(true);
    expect(kioskVersionAtLeast("33.4.11", "1.5.1")).toBe(true); // the kiosk run from source reports Electron's version
    expect(kioskVersionAtLeast("1.5.0", "1.5.1")).toBe(false);
    expect(kioskVersionAtLeast("1.4.7", "1.5.1")).toBe(false);
    expect(kioskVersionAtLeast("1.5", "1.5.1")).toBe(false);
  });

  it("treats a missing or unreadable version as older", () => {
    expect(kioskVersionAtLeast(null, "1.5.1")).toBe(false);
    expect(kioskVersionAtLeast("", "1.5.1")).toBe(false);
    expect(kioskVersionAtLeast("dev", "1.5.1")).toBe(false);
  });
});

describe("kioskSwitches", () => {
  it("leaves the location's switches alone for a kiosk on 1.5.1 or later", () => {
    expect(kioskSwitches(ON, "1.5.1", "1.5.1")).toEqual(ON);
    expect(kioskSwitches({ ...ON, bayAppGuestEnforcement: false }, "1.6.0", "1.5.1").bayAppGuestEnforcement).toBe(false);
  });

  it("turns every switch off for an older kiosk and keeps the other settings", () => {
    for (const v of ["1.5.0", "1.4.7", null]) {
      expect(kioskSwitches(ON, v, "1.5.1")).toEqual({
        bayAppEnabled: false,
        bayAppWalkInBooking: false,
        bayAppGuestEnforcement: false,
        bayAppAutoCancelOnTimeout: false,
        bayAppUnlockMinutes: 10,
        timezone: "America/Chicago",
      });
    }
  });

  it("only touches the switches that were selected", () => {
    expect(kioskSwitches({ bayAppGuestEnforcement: true }, "1.5.0", "1.5.1")).toEqual({ bayAppGuestEnforcement: false });
  });
});
