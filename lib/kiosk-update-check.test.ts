import { describe, expect, it } from "vitest";
import { isNewerVersion, versionFromLatestYml } from "../bay-app/src/main/update-check";

// The bay kiosk's "New Update Available" (bay-app/src/main/update-check.ts). The
// kiosk has no test runner of its own; the file is pure, so it is tested here.

const LATEST_YML = `version: 1.5.2
files:
  - url: Tee24-Bay-Kiosk-Setup-1.5.2.exe
    sha512: suNGV+HtZSHqTW0QeW7+sxFnYWDaZPujC07iG2Ia3ChDGnEGCFxa8zGunZa4p+QYk3a+ciir5ibMrWHI/kd7Bw==
    size: 82326464
path: Tee24-Bay-Kiosk-Setup-1.5.2.exe
sha512: suNGV+HtZSHqTW0QeW7+sxFnYWDaZPujC07iG2Ia3ChDGnEGCFxa8zGunZa4p+QYk3a+ciir5ibMrWHI/kd7Bw==
releaseDate: '2026-12-11T14:56:23.210Z'
`;

describe("versionFromLatestYml", () => {
  it("reads the version of the latest release", () => {
    expect(versionFromLatestYml(LATEST_YML)).toBe("1.5.2");
  });

  it("reads a quoted version and Windows line endings", () => {
    expect(versionFromLatestYml("version: '1.6.0'\r\npath: x.exe\r\n")).toBe("1.6.0");
    expect(versionFromLatestYml('version: "2.0.10"\n')).toBe("2.0.10");
  });

  it("is null for anything that is not a latest.yml", () => {
    expect(versionFromLatestYml("")).toBeNull();
    expect(versionFromLatestYml("<html><body>Not Found</body></html>")).toBeNull();
    expect(versionFromLatestYml("version: latest\n")).toBeNull();
    expect(versionFromLatestYml("  version: 1.5.2\n")).toBeNull(); // nested under something else
    expect(versionFromLatestYml(undefined as unknown as string)).toBeNull();
  });
});

describe("isNewerVersion", () => {
  it("is true only for a later version", () => {
    expect(isNewerVersion("1.5.8", "1.5.7")).toBe(true);
    expect(isNewerVersion("1.6.0", "1.5.9")).toBe(true);
    expect(isNewerVersion("2.0.0", "1.99.99")).toBe(true);
    expect(isNewerVersion("1.5.10", "1.5.9")).toBe(true); // by number, not by text
  });

  it("is false for the same or an earlier version", () => {
    expect(isNewerVersion("1.5.7", "1.5.7")).toBe(false);
    // A test PC on a pre-release build that is ahead of what the bays are offered.
    expect(isNewerVersion("1.5.2", "1.5.7")).toBe(false);
    expect(isNewerVersion("1.4.99", "1.5.0")).toBe(false);
  });

  it("puts a finished release after its own pre-release, and nothing else", () => {
    expect(isNewerVersion("1.6.0", "1.6.0-beta.1")).toBe(true);
    expect(isNewerVersion("1.6.0-beta.1", "1.6.0")).toBe(false);
    expect(isNewerVersion("1.6.0-beta.2", "1.6.0-beta.1")).toBe(false);
  });

  it("is false when either side cannot be read", () => {
    expect(isNewerVersion("", "1.5.7")).toBe(false);
    expect(isNewerVersion("latest", "1.5.7")).toBe(false);
    expect(isNewerVersion("1.5", "1.5.7")).toBe(false);
    expect(isNewerVersion("1.5.8", "")).toBe(false);
  });
});
