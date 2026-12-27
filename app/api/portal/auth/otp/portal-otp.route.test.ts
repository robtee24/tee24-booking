// Member portal sign-in by text. A member's phone is stored as it was typed, "(502) 555-0100"
// as a rule, and the portal looked it up with `phone contains "5025550100"`, which finds no such
// member: the page said a code was on its way and nothing was sent.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

type M = { id: string; phone: string | null; secondaryPhones?: string[]; mergedIntoId: string | null; status: string; updatedAt: Date; setupRequiredAt: Date | null };
let members: M[] = [];
const last10 = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").slice(-10);

const requestOtp = vi.fn<(...a: unknown[]) => Promise<{ ok: true; expiresAt: number }>>(async () => ({ ok: true, expiresAt: 0 }));
const verifyOtp = vi.fn<(...a: unknown[]) => Promise<{ ok: true } | { ok: false; reason: string }>>(async () => ({ ok: true }));
const setMemberSession = vi.fn<(...a: unknown[]) => Promise<void>>(async () => undefined);

vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    // findMemberIdsByPhone's query: digits against digits, primary and secondary numbers, merged records left out.
    $queryRaw: async (_sql: TemplateStringsArray, digits: string) =>
      members.filter((m) => !m.mergedIntoId && (last10(m.phone) === digits || (m.secondaryPhones ?? []).some((p) => last10(p) === digits))).map((m) => ({ id: m.id })),
    member: {
      findMany: async ({ where }: { where: { id: { in: string[] }; mergedIntoId: null } }) => members.filter((m) => where.id.in.includes(m.id) && !m.mergedIntoId),
    },
  }),
}));
vi.mock("@/services/otp.service", () => ({ otpService: { requestOtp: (...a: unknown[]) => requestOtp(...a), verifyOtp: (...a: unknown[]) => verifyOtp(...a) } }));
vi.mock("@/lib/otp-throttle", () => ({ clientIp: () => "203.0.113.9", otpSendAllowed: async () => ({ ok: true }) }));
vi.mock("@/lib/member-session", () => ({ setMemberSession: (...a: unknown[]) => setMemberSession(...a) }));
vi.mock("@/lib/admin-notify", () => ({ adminNotify: async () => undefined }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/mobile-session", () => ({ issueMobileSession: async () => undefined, revokeDeviceSessions: async () => undefined }));

import { POST as start } from "./start/route";
import { POST as verify } from "./verify/route";

const req = (body: unknown) => ({ json: async () => body, headers: new Headers() }) as unknown as NextRequest;
const member = (over: Partial<M>): M => ({ id: "m1", phone: "(502) 555-0100", mergedIntoId: null, status: "ACTIVE", updatedAt: new Date("2026-12-01"), setupRequiredAt: null, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  members = [member({})];
});

describe("portal sign-in: the code is sent", () => {
  it("to a member whose number is stored as (502) 555-0100, however it is typed at sign-in", async () => {
    for (const typed of ["(502) 555-0100", "5025550100", "+15025550100", "502-555-0100", "1 502 555 0100"]) {
      requestOtp.mockClear();
      const res = await start(req({ phone: typed }));
      expect(res.status, typed).toBe(200);
      expect(requestOtp.mock.calls, typed).toEqual([["+15025550100", "customer_booking"]]);
    }
  });

  it("whichever way the member's number is stored", async () => {
    for (const stored of ["+15025550100", "5025550100", "502-555-0100", "502.555.0100", "1 (502) 555-0100"]) {
      members = [member({ phone: stored })];
      requestOtp.mockClear();
      await start(req({ phone: "(502) 555-0100" }));
      expect(requestOtp, stored).toHaveBeenCalledTimes(1);
    }
  });

  it("to a number kept as a member's second number", async () => {
    members = [member({ phone: "(502) 555-0199", secondaryPhones: ["(502) 555-0100"] })];
    await start(req({ phone: "5025550100" }));
    expect(requestOtp).toHaveBeenCalledTimes(1);
  });

  it("not to a number no member has, nor to one that only a merged-away record has; the answer is the same", async () => {
    const unknown = await start(req({ phone: "(502) 555-0142" }));
    members = [member({ mergedIntoId: "m2" })];
    const merged = await start(req({ phone: "(502) 555-0100" }));
    expect(requestOtp).not.toHaveBeenCalled();
    expect([unknown.status, await unknown.json()]).toEqual([200, { ok: true }]);
    expect([merged.status, await merged.json()]).toEqual([200, { ok: true }]);
  });

  it("refuses a number that is not ten digits", async () => {
    const res = await start(req({ phone: "555-0100" }));
    expect(res.status).toBe(400);
    expect(requestOtp).not.toHaveBeenCalled();
  });
});

describe("portal sign-in: the code is accepted", () => {
  it("signs in the member whose number is stored as (502) 555-0100", async () => {
    const res = await verify(req({ phone: "(502) 555-0100", code: "123456" }));
    expect(res.status).toBe(200);
    expect(verifyOtp).toHaveBeenCalledWith("+15025550100", "123456");
    expect(setMemberSession.mock.calls).toEqual([["m1"]]);
  });

  it("picks the record waiting to be set up, then the active one", async () => {
    members = [member({ id: "old", status: "CANCELLED" }), member({ id: "active" }), member({ id: "setup", status: "PENDING", setupRequiredAt: new Date() })];
    await verify(req({ phone: "5025550100", code: "123456" }));
    members = members.filter((m) => m.id !== "setup");
    await verify(req({ phone: "5025550100", code: "123456" }));
    expect(setMemberSession.mock.calls).toEqual([["setup"], ["active"]]);
  });

  it("a wrong code signs nobody in", async () => {
    verifyOtp.mockResolvedValueOnce({ ok: false, reason: "MISMATCH" });
    const res = await verify(req({ phone: "(502) 555-0100", code: "000000" }));
    expect(res.status).toBe(401);
    expect(setMemberSession).not.toHaveBeenCalled();
  });
});
