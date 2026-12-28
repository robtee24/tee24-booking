// Door access and money owed. The door comes off the moment a payment fails and
// the person is removed from Kisi; it comes back when the payment is made. It also
// stays off after an unpaid renewal has been cancelled, until the next one is paid.
import { beforeEach, describe, expect, it, vi } from "vitest";

type MemberRow = { id: string; firstName: string; lastName: string; email: string; phone: string; kisiUserId: string | null; kisiAccessEnabled: boolean; kisiAccessReason: string | null; kisiAccessUpdatedAt: Date | null; locationId: string; organizationId: string };
type SubRow = { id: string; memberId: string; locationId: string; status: string; startDate: Date; missedRenewals: number; billedToMemberId: string | null; familyOfSubscriptionId: string | null; plan: { productType: string; kisiDoorGroups: Record<string, number[]> | null; visitsPerPeriod: number | null } };
type InvoiceRow = { id: string; memberId: string; subscriptionId: string | null; status: string };

const db = { members: [] as MemberRow[], subs: [] as SubRow[], invoices: [] as InvoiceRow[] };
const announced: { memberId: string; kind: string; reason: unknown }[] = [];
const kisi = { created: [] as string[], deleted: [] as string[] };

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
    const value = row[key];
    if (cond === null || typeof cond !== "object") return value === cond;
    const c = cond as { in?: unknown[]; not?: unknown; gt?: number };
    if (c.in) return c.in.includes(value);
    if ("not" in c) return value !== c.not;
    if (c.gt !== undefined) return (value as number) > c.gt;
    throw new Error(`where not handled: ${key}`);
  });
}

const prisma = {
  member: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const m = db.members.find((x) => x.id === where.id);
      if (!m) return null;
      return {
        ...m,
        membershipSubscriptions: db.subs.filter((s) => s.memberId === m.id && ["ACTIVE", "CANCEL_SCHEDULED", "COMP"].includes(s.status)),
        documentAssignments: [],
        invoices: db.invoices.filter((i) => i.memberId === m.id && ["PAST_DUE", "FAILED"].includes(i.status)),
      };
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<MemberRow> }) => Object.assign(db.members.find((m) => m.id === where.id)!, data),
    // Like the database: the row changes only if it still matches.
    updateMany: async ({ where, data }: { where: { id: string; kisiAccessEnabled?: boolean }; data: Partial<MemberRow> }) => {
      const m = db.members.find((x) => x.id === where.id)!;
      if (where.kisiAccessEnabled !== undefined && m.kisiAccessEnabled !== where.kisiAccessEnabled) return { count: 0 };
      Object.assign(m, data);
      return { count: 1 };
    },
  },
  membershipSubscription: {
    count: async ({ where }: { where: Record<string, unknown> }) => db.subs.filter((s) => matches(s, where)).length,
    findMany: async ({ where }: { where: Record<string, unknown> }) => db.subs.filter((s) => matches(s, where)),
  },
  invoice: { count: async ({ where }: { where: Record<string, unknown> }) => db.invoices.filter((i) => matches(i, where)).length },
  memberKisiLink: { create: async () => ({}), updateMany: async () => ({ count: 0 }), count: async () => 1 },
  membershipPlan: { findMany: async () => [] },
};

vi.mock("@/lib/db", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/kisi", () => ({
  kisiCreateUser: async ({ email }: { email: string }) => {
    kisi.created.push(email);
    return { id: 900 + kisi.created.length, memberId: 1 };
  },
  kisiSendCredentialLink: async () => ({ url: null }),
  kisiListUserGroups: async () => [],
  kisiAddUserToGroup: async () => undefined,
  kisiRemoveUserFromGroup: async () => undefined,
  kisiDeleteMember: async ({ email }: { email: string }) => {
    kisi.deleted.push(email);
    return { kisiMemberId: 1 };
  },
}));
vi.mock("@/lib/events", () => ({
  emitMemberEvent: async (kind: string, payload: { memberId: string; vars?: { reason?: unknown } }) => {
    announced.push({ memberId: payload.memberId, kind, reason: payload.vars?.reason });
  },
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/migration-freeze", () => ({ isMigrationFrozen: () => false }));

import { computeDesiredAccessState, humanizeReason, syncAccessForPayer } from "./access-sync";

const member = (id: string, over: Partial<MemberRow> = {}): MemberRow => ({
  id, firstName: id, lastName: "Member", email: `${id}@example.com`, phone: "+15025550100", kisiUserId: "501",
  kisiAccessEnabled: true, kisiAccessReason: "Signup completed", kisiAccessUpdatedAt: null, locationId: "loc1", organizationId: "org1", ...over,
});
const sub = (id: string, memberId: string, over: Partial<SubRow> = {}): SubRow => ({
  id, memberId, locationId: "loc1", status: "ACTIVE", startDate: new Date("2026-01-01T00:00:00Z"), missedRenewals: 0, billedToMemberId: null, familyOfSubscriptionId: null,
  plan: { productType: "RECURRING", kisiDoorGroups: { loc1: [11] }, visitsPerPeriod: null }, ...over,
});
const pastDue = (memberId: string, subscriptionId: string | null = null): InvoiceRow => ({ id: `inv_${memberId}`, memberId, subscriptionId, status: "PAST_DUE" });
const row = (id: string) => db.members.find((m) => m.id === id)!;
/** Door changes run in the background; give them a moment. */
const settled = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  db.members = [member("pat")];
  db.subs = [sub("s_pat", "pat")];
  db.invoices = [];
  announced.length = 0;
  kisi.created.length = 0;
  kisi.deleted.length = 0;
});

describe("who should have door access", () => {
  it("a member who is paid up does", async () => {
    expect(await computeDesiredAccessState("pat")).toMatchObject({ enabled: true, desiredGroupIds: [11] });
  });

  it("a member with a failed payment does not, from the moment it fails", async () => {
    db.invoices = [pastDue("pat", "s_pat")];
    expect(await computeDesiredAccessState("pat")).toMatchObject({ enabled: false, reason: "payment_failed" });
    expect(humanizeReason("payment_failed")).toBe("Payment failed");
  });

  it("a member whose unpaid renewal was cancelled stays out until the next renewal is paid", async () => {
    db.subs = [sub("s_pat", "pat", { missedRenewals: 1 })];
    expect(await computeDesiredAccessState("pat")).toMatchObject({ enabled: false, reason: "payment_failed" });
    // The next renewal is paid: the count goes back to 0 and the door comes back.
    db.subs[0].missedRenewals = 0;
    expect(await computeDesiredAccessState("pat")).toMatchObject({ enabled: true });
  });

  it("a family member follows the person who pays", async () => {
    db.members.push(member("kid"));
    db.subs.push(sub("s_kid", "kid", { billedToMemberId: "pat", familyOfSubscriptionId: "s_pat" }));
    expect(await computeDesiredAccessState("kid")).toMatchObject({ enabled: true });

    db.invoices = [pastDue("pat", "s_pat")];
    expect(await computeDesiredAccessState("kid")).toMatchObject({ enabled: false, reason: "payment_failed" });

    db.invoices = [];
    db.subs[0].missedRenewals = 1;
    expect(await computeDesiredAccessState("kid")).toMatchObject({ enabled: false, reason: "payment_failed" });
  });
});

describe("when the bill changes", () => {
  beforeEach(() => {
    db.members.push(member("kid", { kisiUserId: "502" }));
    db.subs.push(sub("s_kid", "kid", { billedToMemberId: "pat", familyOfSubscriptionId: "s_pat" }));
  });

  it("a failed payment removes the payer and their family from Kisi; only the family get the door message", async () => {
    db.invoices = [pastDue("pat", "s_pat")];
    await syncAccessForPayer("pat", { announce: false });
    await settled();

    expect(row("pat")).toMatchObject({ kisiAccessEnabled: false, kisiUserId: null, kisiAccessReason: "Payment failed" });
    expect(row("kid")).toMatchObject({ kisiAccessEnabled: false, kisiUserId: null });
    expect(kisi.deleted.sort()).toEqual(["kid@example.com", "pat@example.com"]);
    // The payer is told by the "payment failed" message instead.
    expect(announced).toEqual([{ memberId: "kid", kind: "access.disabled", reason: "Payment failed" }]);
  });

  it("making the payment puts everyone back in Kisi and tells them", async () => {
    db.invoices = [pastDue("pat", "s_pat")];
    await syncAccessForPayer("pat", { announce: false });
    await settled();
    announced.length = 0;

    db.invoices = []; // paid
    await syncAccessForPayer("pat");
    await settled();

    expect(row("pat")).toMatchObject({ kisiAccessEnabled: true });
    expect(row("kid")).toMatchObject({ kisiAccessEnabled: true });
    expect(row("pat").kisiUserId).not.toBeNull();
    expect(kisi.created.sort()).toEqual(["kid@example.com", "pat@example.com"]);
    expect(announced.map((a) => `${a.memberId} ${a.kind}`).sort()).toEqual(["kid access.enabled", "pat access.enabled"]);
  });

  it("a second failure while the door is already off changes nothing and says nothing", async () => {
    db.invoices = [pastDue("pat", "s_pat")];
    await syncAccessForPayer("pat", { announce: false });
    await settled();
    announced.length = 0;
    kisi.deleted.length = 0;

    await syncAccessForPayer("pat", { announce: false });
    await settled();
    expect(announced).toEqual([]);
    expect(kisi.deleted).toEqual([]);
  });
});
