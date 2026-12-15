import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------- A small stand-in for the member and message tables ----------

type Row = Record<string, unknown>;
type MemberRow = { id: string; email: string; phone: string; locationId: string; organizationId: string | null; mergedIntoId: string | null; optInSmsMarketing: boolean; optInEmailMarketing: boolean; smsConsentAt: Date | null; smsConsentSource: string | null; emailConsentAt: Date | null; emailConsentSource: string | null };
type MessageRow = { id: string; memberId: string; channel: string; direction: string; status: string; category: string; scheduledFor: Date | null };

const NOW = new Date("2026-12-15T22:00:00Z");
const ENROLLED = new Date("2024-03-01T12:00:00Z");
let members: MemberRow[] = [];
let messages: MessageRow[] = [];

const inList = (v: unknown, list: unknown) => (list && typeof list === "object" && "in" in list ? ((list as { in: unknown[] }).in ?? []).includes(v) : v === list);
const matches = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([k, v]) => (k === "OR" ? (v as Row[]).some((w) => matches(row, w)) : inList(row[k], v)));

const db = {
  member: {
    findMany: vi.fn(async ({ where }: { where: Row }) => members.filter((m) => matches(m, where)).map((m) => ({ ...m }))),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = members.filter((m) => matches(m, where));
      hit.forEach((m) => Object.assign(m, data));
      return { count: hit.length };
    }),
  },
  message: {
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = messages.filter((m) => matches(m, where));
      hit.forEach((m) => Object.assign(m, data));
      return { count: hit.length };
    }),
  },
};
const audit = vi.fn<(entry: Row) => Promise<void>>(async () => {});

vi.mock("@/lib/db", () => ({ getPrisma: () => db }));
vi.mock("@/lib/audit", () => ({ audit: (entry: Row) => audit(entry) }));

import { setMessageList } from "./message-list.service";

const member = (over: Partial<MemberRow> & { id: string }): MemberRow => ({
  email: `${over.id}@example.com`, phone: "", locationId: "lou", organizationId: null, mergedIntoId: null,
  optInSmsMarketing: true, optInEmailMarketing: true, smsConsentAt: ENROLLED, smsConsentSource: "staff_bulk_opt_in", emailConsentAt: ENROLLED, emailConsentSource: "staff_bulk_opt_in",
  ...over,
});
const get = (id: string) => members.find((m) => m.id === id)!;
const base = { allowedLocationIds: ["lou", "lex"], adminId: "admin1", now: NOW };

beforeEach(() => {
  audit.mockClear();
  members = [
    member({ id: "pat", phone: "(502) 555-0101" }),
    member({ id: "pat-guest", email: "PAT@example.com", phone: "+15025550101", locationId: "lex" }),
    member({ id: "sam", phone: "(502) 555-0102" }),
    member({ id: "lee", phone: "(502) 555-0103" }),
    member({ id: "elsewhere", phone: "(502) 555-0104", locationId: "cincinnati" }),
    member({ id: "merged", phone: "(502) 555-0101", mergedIntoId: "pat", optInSmsMarketing: false }),
  ];
  messages = [
    { id: "t1", memberId: "pat", channel: "SMS", direction: "OUTBOUND", status: "QUEUED", category: "MARKETING", scheduledFor: NOW },
    { id: "p1", memberId: "pat", channel: "PUSH", direction: "OUTBOUND", status: "QUEUED", category: "MARKETING", scheduledFor: NOW },
    { id: "e1", memberId: "pat", channel: "EMAIL", direction: "OUTBOUND", status: "QUEUED", category: "MARKETING", scheduledFor: NOW },
    { id: "r1", memberId: "pat", channel: "SMS", direction: "OUTBOUND", status: "QUEUED", category: "TRANSACTIONAL", scheduledFor: NOW },
    { id: "s1", memberId: "sam", channel: "SMS", direction: "OUTBOUND", status: "QUEUED", category: "MARKETING", scheduledFor: NOW },
  ];
});

describe("setMessageList", () => {
  it("takes someone off texts and leaves their email, and other people, alone", async () => {
    const res = await setMessageList({ ...base, memberIds: ["sam"], channels: ["SMS"], onList: false });

    expect(res).toEqual({ people: 1, changed: { SMS: 1, EMAIL: 0 } });
    expect(get("sam")).toMatchObject({ optInSmsMarketing: false, optInEmailMarketing: true });
    expect(get("lee")).toMatchObject({ optInSmsMarketing: true, optInEmailMarketing: true });
  });

  it("keeps the date they were opted in when they are taken off", async () => {
    await setMessageList({ ...base, memberIds: ["sam"], channels: ["SMS", "EMAIL"], onList: false });

    expect(get("sam")).toMatchObject({ optInSmsMarketing: false, optInEmailMarketing: false, smsConsentAt: ENROLLED, emailConsentAt: ENROLLED });
  });

  it("takes the number off on the person's other record too, at whichever location", async () => {
    const res = await setMessageList({ ...base, memberIds: ["pat"], channels: ["SMS", "EMAIL"], onList: false });

    expect(res.changed).toEqual({ SMS: 2, EMAIL: 2 });
    expect(get("pat-guest")).toMatchObject({ optInSmsMarketing: false, optInEmailMarketing: false });
    // A record merged into another is no longer on any list and is left as it was.
    expect(db.member.updateMany.mock.calls.every(([arg]) => !(arg.where.id as { in: string[] }).in.includes("merged"))).toBe(true);
  });

  it("stops marketing messages still waiting to go out on that channel, and nothing else", async () => {
    await setMessageList({ ...base, memberIds: ["pat"], channels: ["SMS"], onList: false });

    const status = Object.fromEntries(messages.map((m) => [m.id, m.status]));
    // The text and its app-notification form are stopped. The email, the reservation reminder and Sam's text are not.
    expect(status).toEqual({ t1: "UNSUBSCRIBED", p1: "UNSUBSCRIBED", e1: "QUEUED", r1: "QUEUED", s1: "QUEUED" });
  });

  it("records who took each person off", async () => {
    await setMessageList({ ...base, memberIds: ["sam"], channels: ["EMAIL"], onList: false });

    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({
      actorId: "admin1", action: "member.update", entityType: "Member", entityId: "sam",
      before: { optInEmailMarketing: true }, after: { optInEmailMarketing: false }, metadata: { via: "message-list", channel: "EMAIL" },
    });
  });

  it("adds someone back and dates it to now", async () => {
    await setMessageList({ ...base, memberIds: ["sam"], channels: ["SMS"], onList: false });
    const res = await setMessageList({ ...base, memberIds: ["sam"], channels: ["SMS"], onList: true });

    expect(res.changed.SMS).toBe(1);
    expect(get("sam")).toMatchObject({ optInSmsMarketing: true, smsConsentAt: NOW, smsConsentSource: "message_list" });
  });

  it("changes nothing for someone who is already off", async () => {
    await setMessageList({ ...base, memberIds: ["sam"], channels: ["SMS"], onList: false });
    audit.mockClear();
    const res = await setMessageList({ ...base, memberIds: ["sam"], channels: ["SMS"], onList: false });

    expect(res.changed.SMS).toBe(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses people at a location this admin may not message", async () => {
    await expect(setMessageList({ ...base, memberIds: ["elsewhere"], channels: ["SMS"], onList: false })).rejects.toThrow("could not be found");
    expect(get("elsewhere").optInSmsMarketing).toBe(true);
  });

  it("needs someone and a channel to be chosen", async () => {
    await expect(setMessageList({ ...base, memberIds: [], channels: ["SMS"], onList: false })).rejects.toThrow("at least one person");
    await expect(setMessageList({ ...base, memberIds: ["sam"], channels: [], onList: false })).rejects.toThrow("texts, email or both");
  });
});
