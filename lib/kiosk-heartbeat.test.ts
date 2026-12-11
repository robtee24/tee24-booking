import { describe, expect, it } from "vitest";
import { KIOSK_HEARTBEAT_EVERY_MS, kioskHeartbeatDue, parseUpdateBlocked } from "@/lib/kiosk-heartbeat";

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

  it("writes straight away when the kiosk reports an update Windows will not install, and when that clears", () => {
    expect(kioskHeartbeatDue(recorded, { ...seen, updateBlocked: "1.5.4" })).toBe(true);
    expect(kioskHeartbeatDue({ ...recorded, updateBlockedVersion: "1.5.4" }, { ...seen, updateBlocked: "1.5.4" })).toBe(false);
    expect(kioskHeartbeatDue({ ...recorded, updateBlockedVersion: "1.5.4" }, { ...seen, updateBlocked: "1.5.5" })).toBe(true);
    expect(kioskHeartbeatDue({ ...recorded, updateBlockedVersion: "1.5.4" }, { ...seen, updateBlocked: null })).toBe(true);
  });

  it("leaves a blocked update alone when the kiosk says nothing about it (kiosks before 1.5.3)", () => {
    expect(kioskHeartbeatDue({ ...recorded, updateBlockedVersion: "1.5.4" }, seen)).toBe(false);
    expect(kioskHeartbeatDue({ ...recorded, updateBlockedVersion: null }, { ...seen, updateBlocked: null })).toBe(false);
  });
});

describe("parseUpdateBlocked", () => {
  it("tells 'not mentioned' from 'nothing blocked' from a version", () => {
    expect(parseUpdateBlocked(null)).toBeUndefined();
    expect(parseUpdateBlocked("")).toBeNull();
    expect(parseUpdateBlocked("  ")).toBeNull();
    expect(parseUpdateBlocked(" 1.5.4 ")).toBe("1.5.4");
    expect(parseUpdateBlocked("x".repeat(100))).toHaveLength(40);
  });
});
