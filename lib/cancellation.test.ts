import { describe, expect, it } from "vitest";
import { CancelReasonError, MEMBER_CANCEL_REASONS, parseMemberCancelReason, visitAllowanceLabel } from "./cancellation";

describe("parseMemberCancelReason", () => {
  it("requires one of the listed reasons", () => {
    expect(() => parseMemberCancelReason("", "")).toThrow(CancelReasonError);
    expect(() => parseMemberCancelReason(undefined, "because")).toThrow(CancelReasonError);
    expect(() => parseMemberCancelReason("Made up", "")).toThrow(CancelReasonError);
  });

  it("stores the reason, with details after a colon", () => {
    expect(parseMemberCancelReason("Too expensive", "")).toBe("Too expensive");
    expect(parseMemberCancelReason(" Moving away ", "  To Nashville in March ")).toBe("Moving away: To Nashville in March");
  });

  it("needs an explanation for 'Something else'", () => {
    expect(() => parseMemberCancelReason("Something else", "")).toThrow(CancelReasonError);
    expect(() => parseMemberCancelReason("Something else", "ok")).toThrow(CancelReasonError);
    expect(parseMemberCancelReason("Something else", "Bought a home simulator")).toBe("Something else: Bought a home simulator");
  });

  it("caps the details", () => {
    const stored = parseMemberCancelReason("Too expensive", "x".repeat(2000));
    expect(stored.length).toBe("Too expensive: ".length + 500);
  });

  it("offers a short, unique list", () => {
    expect(new Set(MEMBER_CANCEL_REASONS).size).toBe(MEMBER_CANCEL_REASONS.length);
    expect(MEMBER_CANCEL_REASONS).toContain("Something else");
  });
});

describe("visitAllowanceLabel", () => {
  it("describes the allowance", () => {
    expect(visitAllowanceLabel(1, "ROLLING_MONTH")).toBe("1 visit a month");
    expect(visitAllowanceLabel(3)).toBe("3 visits a month");
    expect(visitAllowanceLabel(2, "ROLLING_WEEK")).toBe("2 visits a week");
    expect(visitAllowanceLabel(null)).toBeNull();
  });
});
