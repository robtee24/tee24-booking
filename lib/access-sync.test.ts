// One door change is one message to the member, however many parts of the app
// ask for the door to be synced while it happens.
import { beforeEach, describe, expect, it, vi } from "vitest";

type MemberRow = { id: string; firstName: string; lastName: string; email: string; phone: string; kisiUserId: string | null; kisiAccessEnabled: boolean; kisiAccessReason: string | null; kisiAccessUpdatedAt: Date | null; locationId: string; organizationId: string };
const db = { member: null as unknown as MemberRow };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const announced: { kind: string; reason: unknown }[] = [];
const kisi = { created: 0 };

/** Behaves like the database: a conditional update changes the row only if it still matches. */
vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    member: {
      findUnique: async () => {
        await tick();
        return { ...db.member };
      },
      update: async ({ data }: { data: Partial<MemberRow> }) => {
        await tick();
        Object.assign(db.member, data);
        return { ...db.member };
      },
      updateMany: async ({ where, data }: { where: { kisiAccessEnabled?: boolean }; data: Partial<MemberRow> }) => {
        await tick();
        if (where.kisiAccessEnabled !== undefined && db.member.kisiAccessEnabled !== where.kisiAccessEnabled) return { count: 0 };
        Object.assign(db.member, data);
        return { count: 1 };
      },
    },
    memberKisiLink: { create: async () => ({}), updateMany: async () => ({ count: 0 }), count: async () => 1 },
    membershipPlan: { findMany: async () => [] },
  }),
}));
vi.mock("@/lib/kisi", () => ({
  kisiCreateUser: async () => {
    await tick(5); // the slow part: a call to the door system
    kisi.created++;
    return { id: 900 + kisi.created, memberId: 1 };
  },
  kisiSendCredentialLink: async () => ({ url: null }),
  kisiListUserGroups: async () => [],
  kisiAddUserToGroup: async () => undefined,
  kisiRemoveUserFromGroup: async () => undefined,
  kisiDeleteMember: async () => ({ kisiMemberId: 1 }),
}));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string, payload: { vars?: { reason?: unknown } }) => {
    announced.push({ kind, reason: payload.vars?.reason });
  },
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/migration-freeze", () => ({ isMigrationFrozen: () => false }));

import { applyAccessState, humanizeReason, type DesiredState } from "./access-sync";

const on: DesiredState = { enabled: true, reason: "signup_success", desiredGroupIds: [11] };
const off: DesiredState = { enabled: false, reason: "membership_cancelled", desiredGroupIds: [] };

beforeEach(() => {
  db.member = { id: "m1", firstName: "Pat", lastName: "Member", email: "pat@example.com", phone: "+15025550100", kisiUserId: null, kisiAccessEnabled: false, kisiAccessReason: "Membership cancelled", kisiAccessUpdatedAt: null, locationId: "loc1", organizationId: "org1" };
  announced.length = 0;
  kisi.created = 0;
});

describe("door access messages", () => {
  it("tells a returning member once, when three parts of one action sync their door together", async () => {
    // Adding a membership and charging it: the payment, the status change and the membership each ask.
    await Promise.all([applyAccessState("m1", on), applyAccessState("m1", on), applyAccessState("m1", on)]);
    await tick();
    expect(announced).toEqual([{ kind: "access.enabled", reason: "Signup completed" }]);
    expect(db.member.kisiAccessEnabled).toBe(true);
    expect(kisi.created).toBe(1); // and the door system is asked to add them once
  });

  it("says nothing when the door is already in the state asked for", async () => {
    db.member.kisiAccessEnabled = true;
    db.member.kisiUserId = "900";
    await applyAccessState("m1", on);
    await tick();
    expect(announced).toEqual([]);
  });

  it("still announces each real change: on, then off", async () => {
    await applyAccessState("m1", on);
    await applyAccessState("m1", off);
    await tick();
    expect(announced.map((a) => a.kind)).toEqual(["access.enabled", "access.disabled"]);
    expect(db.member.kisiAccessEnabled).toBe(false);
  });

  it("applies requests for one member in the order they were made", async () => {
    await Promise.all([applyAccessState("m1", on), applyAccessState("m1", off)]);
    await tick();
    expect(db.member.kisiAccessEnabled).toBe(false);
    expect(announced.map((a) => a.kind)).toEqual(["access.enabled", "access.disabled"]);
  });

  it("a signup's quiet sync stays quiet when a second sync follows it", async () => {
    // The welcome message already covers the door, so the payment syncs with announce: false.
    await Promise.all([applyAccessState("m1", on, { announce: false }), applyAccessState("m1", on)]);
    await tick();
    expect(announced).toEqual([]);
  });

  it("one request failing does not block the next for that member", async () => {
    const real = db.member;
    db.member = null as unknown as MemberRow; // first lookup blows up
    const first = applyAccessState("m1", on).catch((e: Error) => e);
    db.member = real;
    await first;
    await applyAccessState("m1", on);
    await tick();
    expect(announced.map((a) => a.kind)).toEqual(["access.enabled"]);
  });
});

describe("the reason a member is given", () => {
  it("says what they are waiting on when a required document is unsigned, not 'Signup completed'", () => {
    // The message read: "Your door access is now off (Signup completed)".
    expect(humanizeReason("doc_unsigned")).toBe("Waiting for a required document to be signed");
  });

  it("a new member waiting on their waiver hears nothing until it is signed, then once", async () => {
    const waiting: DesiredState = { enabled: false, reason: "doc_unsigned", desiredGroupIds: [] };
    db.member.kisiAccessReason = null;
    await applyAccessState("m1", waiting); // staff add them with a plan; the waiver has gone out
    await applyAccessState("m1", waiting); // any later check while it is still unsigned
    await tick();
    expect(announced).toEqual([]);
    expect(db.member.kisiAccessReason).toBe("Waiting for a required document to be signed"); // what staff see on the profile

    await applyAccessState("m1", on); // they sign
    await tick();
    expect(announced).toEqual([{ kind: "access.enabled", reason: "Required document signed" }]);
    expect(db.member.kisiAccessEnabled).toBe(true);
  });
});
