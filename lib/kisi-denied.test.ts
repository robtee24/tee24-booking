import { describe, expect, it } from "vitest";
import { kisiDeniedReason } from "./kisi-denied";

describe("kisiDeniedReason", () => {
  it("maps the codes Kisi sends", () => {
    expect(kisiDeniedReason({ error_code: "a3995f" })).toBe("OUT_OF_RANGE");
    expect(kisiDeniedReason({ error_code: "BB4BFF" })).toBe("BLUETOOTH_OFF");
    expect(kisiDeniedReason({ code: "fac004" })).toBe("DOOR_UNAVAILABLE");
    expect(kisiDeniedReason({ error_code: "fcd8ef" })).toBe("NO_KISI_ACCESS");
  });
  it("reads the sentence when the code is new", () => {
    expect(kisiDeniedReason({ error_code: "zzzzzz", error_message: "A B (a@b.co) failed to unlock lock X because they were too far away." })).toBe("OUT_OF_RANGE");
    expect(kisiDeniedReason({ message: "… because their location could not be determined (Bluetooth disabled)." })).toBe("BLUETOOTH_OFF");
    expect(kisiDeniedReason({ message: "… because their location could not be determined (GPS unauthorized)." })).toBe("LOCATION_REQUIRED");
    expect(kisiDeniedReason({ message: "… because their location could not be determined." })).toBe("LOCATION_UNKNOWN");
  });
  it("falls back to a generic reason", () => {
    expect(kisiDeniedReason({ error_code: "zzzzzz", message: "something new" })).toBe("KISI_REFUSED");
    expect(kisiDeniedReason({})).toBe("KISI_REFUSED");
  });
});
