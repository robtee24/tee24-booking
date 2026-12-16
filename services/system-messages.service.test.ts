// One notification is one message: the same wording is not sent to the same
// person twice in a row, however many times the event behind it is announced.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Msg = { id: string; memberId: string | null; channel: string; direction: string; category: string; status: string; subject: string | null; body: string; createdAt: Date };
const db = { messages: [] as Msg[], seq: 0, pushMembers: new Set<string>() };
const sent: { channel: "EMAIL" | "SMS" | "PUSH"; to: string; body: string }[] = [];
const fail = { sms: false };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const member = (id: string) => ({ id, firstName: "Pat", lastName: "Member", email: `${id}@example.com`, phone: "+15025550100", membershipType: "The Tin Cup", referralCode: "PM1234", organizationId: "org1", locationId: "loc1", status: "ACTIVE", optInEmailMarketing: true, optInSmsMarketing: true, location: { name: "Tee24 Louisville", slug: "louisville", timezone: "America/New_York", organizationId: "org1" } });

type Where = { memberId?: string; channel?: string | { in: string[] }; subject?: string | null; body?: string; status?: { not: string }; createdAt?: { gte: Date } };
const messageTable = {
  create: async ({ data }: { data: Omit<Msg, "id" | "createdAt"> }) => {
    await tick();
    const row: Msg = { ...data, id: `msg_${++db.seq}`, createdAt: new Date() };
    db.messages.push(row);
    return row;
  },
  findFirst: async ({ where }: { where: Where }) => {
    await tick();
    return (
      db.messages.find(
        (m) =>
          m.memberId === where.memberId &&
          (typeof where.channel === "string" ? m.channel === where.channel : !where.channel || where.channel.in.includes(m.channel)) &&
          m.subject === where.subject &&
          m.body === where.body &&
          m.status !== where.status?.not &&
          m.createdAt >= (where.createdAt?.gte ?? new Date(0)),
      ) ?? null
    );
  },
  update: async ({ where, data }: { where: { id: string }; data: Partial<Msg> }) => {
    const row = db.messages.find((m) => m.id === where.id)!;
    Object.assign(row, data);
    return row;
  },
};

/** Behaves like the database: transactions that take the same lock run one after another. */
let lockQueue: Promise<unknown> = Promise.resolve();
vi.mock("@/lib/db", () => ({
  getPrisma: () => ({
    member: { findUnique: async ({ where }: { where: { id: string } }) => member(where.id) },
    messageTemplate: { findFirst: async () => null }, // nothing edited: the built-in wording is used
    message: messageTable,
    $transaction: <T,>(fn: (tx: unknown) => Promise<T>) => {
      const run = lockQueue.then(() => fn({ message: messageTable, $executeRaw: async () => 1 }));
      lockQueue = run.catch(() => undefined);
      return run;
    },
  }),
}));
vi.mock("@/lib/notify", () => ({
  appBaseUrl: () => "https://clubhouse.tee24.golf",
  memberHasPush: async (id: string) => db.pushMembers.has(id),
  deliverEmail: async (i: { to: string; html: string }) => {
    sent.push({ channel: "EMAIL", to: i.to, body: i.html });
    return { ok: true, providerId: "e1" };
  },
  deliverMemberMessage: async (i: { memberId: string; phone: string | null; text: string }) => {
    if (fail.sms) return { ok: false, error: "carrier rejected", channel: "SMS" };
    const channel = db.pushMembers.has(i.memberId) ? "PUSH" : "SMS";
    sent.push({ channel, to: i.phone ?? "app", body: i.text });
    return { ok: true, providerId: "s1", channel };
  },
  deliverSms: async () => ({ ok: true }),
}));

import { REPEAT_WINDOW_MS, sendSystemMessage } from "./system-messages.service";

const doorOn = (memberId = "m1") => sendSystemMessage("access.enabled", memberId, { reason: "Signup completed" });
const texts = () => sent.filter((s) => s.channel !== "EMAIL");
const emails = () => sent.filter((s) => s.channel === "EMAIL");

beforeEach(() => {
  db.messages = [];
  db.seq = 0;
  db.pushMembers = new Set();
  sent.length = 0;
  fail.sms = false;
  lockQueue = Promise.resolve();
  vi.useRealTimers();
});

describe("one notification, one message", () => {
  it("sends one text and one email when the same event is announced three times at once", async () => {
    const results = await Promise.all([doorOn(), doorOn(), doorOn()]);
    expect(texts()).toHaveLength(1);
    expect(emails()).toHaveLength(1);
    expect(texts()[0].body).toBe("Your door access at Tee24 Louisville is active. The Tee24 app is your door key: open it at the door and tap Unlock.");
    // the log holds what was sent, not the copies that were held back
    expect(db.messages).toHaveLength(2);
    expect(results.filter((r) => r.sms?.ok)).toHaveLength(1);
    expect(results.filter((r) => r.sms?.skipped === "repeat")).toHaveLength(2);
  });

  it("holds back a repeat a minute later, such as a second declined card on the signup form", async () => {
    const failed = () => sendSystemMessage("payment.failed", "m1", { amount: "79.50", invoiceNumber: "11150" });
    await failed();
    db.messages.forEach((m) => (m.createdAt = new Date(Date.now() - 80_000)));
    await failed();
    expect(texts()).toHaveLength(1);
    expect(emails()).toHaveLength(1);
  });

  it("sends it again once the window has passed", async () => {
    await doorOn();
    db.messages.forEach((m) => (m.createdAt = new Date(Date.now() - REPEAT_WINDOW_MS - 1000)));
    await doorOn();
    expect(texts()).toHaveLength(2);
  });

  it("different news is not a repeat: another person, another message, another amount", async () => {
    await doorOn("m1");
    await doorOn("m2");
    await sendSystemMessage("access.disabled", "m1", { reason: "Membership frozen" });
    await sendSystemMessage("payment.failed", "m1", { amount: "79.50" });
    await sendSystemMessage("payment.failed", "m1", { amount: "25.00" });
    expect(emails()).toHaveLength(5);
  });

  it("treats a text that went out as an app notification as the same message", async () => {
    db.pushMembers.add("m1");
    await doorOn();
    await doorOn();
    expect(texts()).toHaveLength(1);
    expect(texts()[0].channel).toBe("PUSH");
  });

  it("tries again when the first copy never left", async () => {
    fail.sms = true;
    const first = await doorOn();
    expect(first.sms?.ok).toBe(false);
    fail.sms = false;
    const second = await doorOn();
    expect(second.sms?.ok).toBe(true);
    expect(texts()).toHaveLength(1);
    expect(emails()).toHaveLength(1); // the email did leave the first time, so it is not sent twice
  });

  it("still sends when staff press send again", async () => {
    await sendSystemMessage("member.welcome", "m1", {}, { actorAdminId: "admin1", resend: true });
    await sendSystemMessage("member.welcome", "m1", {}, { actorAdminId: "admin1", resend: true });
    expect(texts()).toHaveLength(2);
    expect(emails()).toHaveLength(2);
  });
});

describe("asking a member to sign a document", () => {
  const link = "https://clubhouse.tee24.golf/sign/tok_abc123";
  const ask = (channels?: { email?: boolean; sms?: boolean }) => sendSystemMessage("document.assigned", "m1", { documentName: "General Waiver", signUrl: link }, { channels });

  it("sends one email and one text, each with the member's own signing link", async () => {
    await ask({ email: true, sms: true });
    expect(emails()).toHaveLength(1);
    expect(texts()).toHaveLength(1);
    expect(emails()[0].body).toContain(`<a href="${link}">`);
    expect(texts()[0].body).toBe(`Tee24 Louisville needs your signature on General Waiver: ${link}`);
  });

  it("emails only when staff did not tick 'Text the signing link'", async () => {
    await ask({ email: true, sms: false });
    expect(emails()).toHaveLength(1);
    expect(texts()).toHaveLength(0);
  });

  it("sends nothing when staff chose not to send the link now", async () => {
    await ask({ email: false, sms: false });
    expect(sent).toHaveLength(0);
    expect(db.messages).toHaveLength(0);
  });
});

