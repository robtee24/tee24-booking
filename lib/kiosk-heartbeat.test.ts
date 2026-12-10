import { describe, expect, it } from "vitest";
import { KIOSK_HEARTBEAT_EVERY_MS, kioskHeartbeatDue } from "@/lib/kiosk-heartbeat";

const now = new Date("2026-12-10T16:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const recorded = { lastSeenAt: ago(5_000), appVersion: "1.4.6", remoteNodeId: "node-1" };
const seen = { now, appVersion: "1.4.6", remoteNodeId: "node-1" };

describe("kioskHeartbeatDue", () => {
  it("writes the first time a kiosk is seen", () => {
    expect(kioskHeartbeatDue({ lastSeenAt: null, appVersion: null, remoteNodeId: null }, seen)).toBe(true);
  });

  it("does not write on every poll", () => {
    expect(kioskHeartbeatDue(recorded, seen)).toBe(false);
    expect(kioskHeartbeatDue({ ...recorded, lastSeenAt: ago(KIOSK_HEARTBEAT_EVERY_MS - 1) }, seen)).toBe(false);
  });

  it("writes once the last record is 30 seconds old — well inside the 2-minute online window", () => {
    expect(kioskHeartbeatDue({ ...recorded, lastSeenAt: ago(KIOSK_HEARTBEAT_EVERY_MS) }, seen)).toBe(true);
    expect(KIOSK_HEARTBEAT_EVERY_MS * 2).toBeLessThan(2 * 60 * 1000);
  });

  it("writes straight away when the kiosk reports a new app version or remote-support id", () => {
    expect(kioskHeartbeatDue(recorded, { ...seen, appVersion: "1.4.7" })).toBe(true);
    expect(kioskHeartbeatDue(recorded, { ...seen, remoteNodeId: "node-2" })).toBe(true);
  });

  it("does not treat a poll that omits the version or id as a change", () => {
    expect(kioskHeartbeatDue(recorded, { now, appVersion: null, remoteNodeId: null })).toBe(false);
  });
});
