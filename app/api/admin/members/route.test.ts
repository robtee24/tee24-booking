// Staff "Add member": the waiver goes out before the plan is added, so a plan that
// is active at once (a comp) finds the waiver unsigned and leaves the door shut.
// The other way round the door opened and then closed again a minute later, and the
// new member was told about both.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const steps: string[] = [];
let body: Record<string, unknown> = {};

vi.mock("./_shared", () => ({
  requireLocationApi: async () => ({ ok: true, location: { id: "loc1" }, admin: { id: "admin1" } }),
  readJson: async () => body,
  parseDate: () => undefined,
  apiError: (e: unknown) => {
    throw e;
  },
  memberQueryFromParams: () => ({}),
}));
vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    location: { findUnique: async () => ({ id: "loc1", organizationId: "org1" }) },
    member: { findUnique: async () => null },
    membershipPlan: { findUnique: async () => ({ category: "MEMBERSHIP" }) },
    membershipSubscription: { update: async () => ({}) },
    document: { findMany: async () => [{ id: "doc1", name: "General Waiver" }] },
  }),
}));
vi.mock("@/lib/actor", () => ({ getActorContext: async () => ({}) }));
vi.mock("@/lib/permissions", () => ({ assertCan: () => undefined }));
vi.mock("@/lib/member-standing", () => ({ isGuestPlan: () => false }));
vi.mock("@/lib/events", () => ({ emitMemberEvent: async () => undefined }));
vi.mock("@/services/member.service", () => ({
  queryMembers: async () => ({ items: [], total: 0, page: 1, pageSize: 25 }),
  countMembersByStatus: async () => ({}),
  createMember: async () => {
    steps.push("member created");
    return { id: "m1" };
  },
  addMemberTag: async () => undefined,
  addMemberNote: async () => undefined,
  setCustomFieldValues: async () => undefined,
}));
vi.mock("@/services/membership.service", () => ({
  subscribeMember: async (input: { comp?: boolean }) => {
    steps.push(input.comp ? "comp plan added" : "plan added");
    return { id: "sub1", priceCents: 0, plan: { name: "The Tin Cup" } };
  },
}));
vi.mock("@/services/document.service", () => ({
  assignDocument: async (input: { notify?: { email?: boolean; sms?: boolean } }) => {
    steps.push(`waiver assigned (email ${input.notify?.email ? "yes" : "no"}, text ${input.notify?.sms ? "yes" : "no"})`);
    return { id: "a1" };
  },
}));
vi.mock("./[id]/access-link/send", () => ({ sendAccessLink: async () => undefined }));

import { POST } from "./route";

const newMember = { locationSlug: "louisville", firstName: "Pat", lastName: "Member", email: "pat@example.com", phone: "5025550100", planId: "plan1" };

beforeEach(() => {
  steps.length = 0;
});

describe("staff add a member with a plan", () => {
  it("sends the waiver before the plan is added", async () => {
    body = { ...newMember, comp: true };
    const res = await POST({} as NextRequest);
    expect(res.status).toBe(200);
    expect(steps).toEqual(["member created", "waiver assigned (email yes, text yes)", "comp plan added"]);
  });

  it("assigns the waiver without messaging when 'Send signing link now' is off", async () => {
    body = { ...newMember, sendSigningLink: false };
    await POST({} as NextRequest);
    expect(steps).toEqual(["member created", "waiver assigned (email no, text no)", "plan added"]);
  });

  it("adds the plan with no waiver when staff untick 'assign required documents'", async () => {
    body = { ...newMember, assignRequiredDocuments: false };
    const res = await POST({} as NextRequest);
    expect(steps).toEqual(["member created", "plan added"]);
    expect((await res.json()).assignedDocuments).toEqual([]);
  });
});
