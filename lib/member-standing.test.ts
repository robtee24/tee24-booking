import { describe, expect, it } from "vitest";
import { isGuestMembershipName, isGuestPlan, statusWhenGuestPassStarts, statusWhenNoMembershipLeft } from "./member-standing";

describe("isGuestPlan", () => {
  it("treats The Gilmore pass as a guest pass and The Gilmore Plus as a membership", () => {
    expect(isGuestPlan({ category: "VISITOR" })).toBe(true); // The Gilmore
    expect(isGuestPlan({ category: "MEMBER" })).toBe(false); // The Gilmore Plus, The Tin Cup, The Noonan
    expect(isGuestPlan(null)).toBe(false);
  });
});

describe("isGuestMembershipName", () => {
  it("tells the pass from the membership by name", () => {
    expect(isGuestMembershipName("The Gilmore")).toBe(true);
    expect(isGuestMembershipName("Gilmore Unlimited Day Pass | 24 Hour Door Access Sent After Purchase")).toBe(true);
    expect(isGuestMembershipName("The Gilmore Plus")).toBe(false);
    expect(isGuestMembershipName("The Gilmore Plus + Guest")).toBe(false);
    expect(isGuestMembershipName("The Tin Cup")).toBe(false);
    expect(isGuestMembershipName(null)).toBe(false);
  });
});

describe("statusWhenGuestPassStarts", () => {
  it("makes a new buyer, a returning former member and a wrongly active record a guest", () => {
    expect(statusWhenGuestPassStarts("PENDING", false)).toBe("VISITOR");
    expect(statusWhenGuestPassStarts("CANCELLED", false)).toBe("VISITOR");
    expect(statusWhenGuestPassStarts("ACTIVE", false)).toBe("VISITOR");
    expect(statusWhenGuestPassStarts("VISITOR", false)).toBeNull();
  });

  it("leaves a member who also buys a pass a member", () => {
    expect(statusWhenGuestPassStarts("ACTIVE", true)).toBeNull();
    expect(statusWhenGuestPassStarts("FROZEN", true)).toBeNull();
    expect(statusWhenGuestPassStarts("PENDING", true)).toBe("ACTIVE");
  });
});

describe("statusWhenNoMembershipLeft", () => {
  it("keeps a guest a guest when their pass ends", () => {
    expect(statusWhenNoMembershipLeft("VISITOR", { guestPlan: true }, false)).toBeNull();
    expect(statusWhenNoMembershipLeft("ACTIVE", { guestPlan: true }, false)).toBe("VISITOR");
    expect(statusWhenNoMembershipLeft("PENDING", { guestPlan: true }, false)).toBe("VISITOR");
    expect(statusWhenNoMembershipLeft("CANCELLED", { guestPlan: true }, false)).toBeNull();
  });

  it("makes a member whose membership ends a cancelled member", () => {
    expect(statusWhenNoMembershipLeft("ACTIVE", { guestPlan: false }, false)).toBe("CANCELLED");
    expect(statusWhenNoMembershipLeft("FROZEN", { guestPlan: false }, false)).toBe("CANCELLED");
    expect(statusWhenNoMembershipLeft("CANCELLED", { guestPlan: false }, false)).toBeNull();
  });

  it("treats someone whose membership ends while a pass is live as a guest, so the door still opens", () => {
    expect(statusWhenNoMembershipLeft("ACTIVE", { guestPlan: false }, true)).toBe("VISITOR");
    expect(statusWhenNoMembershipLeft("VISITOR", { guestPlan: false }, true)).toBeNull();
  });

  it("never touches a merged record", () => {
    expect(statusWhenNoMembershipLeft("MERGED", { guestPlan: false }, false)).toBeNull();
  });
});
