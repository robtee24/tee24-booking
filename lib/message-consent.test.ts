import { describe, expect, it } from "vitest";
import { consentPatch, phoneKey, removalReason, sameAddressIds } from "./message-consent";

const NOW = new Date("2026-12-15T22:00:00Z");

describe("consentPatch", () => {
  it("records when and how someone was put on texts", () => {
    expect(consentPatch("SMS", true, "message_list", NOW)).toEqual({ optInSmsMarketing: true, smsConsentAt: NOW, smsConsentSource: "message_list" });
  });

  it("records when and how someone was put on email", () => {
    expect(consentPatch("EMAIL", true, "email_link", NOW)).toEqual({ optInEmailMarketing: true, emailConsentAt: NOW, emailConsentSource: "email_link" });
  });

  it("only flips the switch when someone is taken off, leaving the date they were opted in", () => {
    expect(consentPatch("SMS", false, "message_list", NOW)).toEqual({ optInSmsMarketing: false });
    expect(consentPatch("EMAIL", false, "message_list", NOW)).toEqual({ optInEmailMarketing: false });
  });
});

describe("phoneKey", () => {
  it("reads the same number however it was typed", () => {
    for (const p of ["(502) 555-0101", "+15025550101", "5025550101", "1-502-555-0101", "+1 (502) 555 0101"]) expect(phoneKey(p)).toBe("5025550101");
  });

  it("is empty for a number that is too short to be one", () => {
    expect(phoneKey("555-0101")).toBe("");
    expect(phoneKey("")).toBe("");
    expect(phoneKey(null)).toBe("");
  });
});

describe("sameAddressIds", () => {
  const everyone = [
    { id: "member", email: "pat@example.com", phone: "(502) 555-0101" },
    { id: "guest", email: "PAT@example.com ", phone: "+15025550101" },
    { id: "spouse", email: "sam@example.com", phone: "502-555-0101" },
    { id: "other", email: "lee@example.com", phone: "(502) 555-0199" },
    { id: "blank", email: "", phone: "" },
  ];

  it("takes a number off on every record that carries it", () => {
    expect(sameAddressIds([everyone[0]], everyone, "SMS").sort()).toEqual(["guest", "member", "spouse"]);
  });

  it("takes an email address off on every record that carries it, whatever the capitals", () => {
    expect(sameAddressIds([everyone[0]], everyone, "EMAIL").sort()).toEqual(["guest", "member"]);
  });

  it("does not treat two people with no number or no address as the same person", () => {
    expect(sameAddressIds([everyone[4]], [...everyone, { id: "blank2", email: "", phone: "" }], "SMS")).toEqual(["blank"]);
    expect(sameAddressIds([everyone[4]], [...everyone, { id: "blank2", email: "", phone: "" }], "EMAIL")).toEqual(["blank"]);
  });
});

describe("removalReason", () => {
  it("names the staff member who took someone off", () => {
    expect(removalReason("SMS", { after: { optInSmsMarketing: false }, metadata: { via: "message-list" }, actorName: "Colin P" })).toBe("Removed by Colin P");
    expect(removalReason("SMS", { after: { optInSmsMarketing: false }, metadata: { via: "message-list" } })).toBe("Removed by staff");
  });

  it("tells a STOP reply and an unsubscribe link apart from staff", () => {
    expect(removalReason("SMS", { after: { optInSmsMarketing: false }, metadata: { source: "quo_inbound_optout" } })).toBe("Replied STOP");
    expect(removalReason("EMAIL", { after: { optInEmailMarketing: false }, metadata: { via: "email-link" } })).toBe("Unsubscribed from an email");
  });

  it("ignores entries about the other channel, about being added back, or about something else", () => {
    expect(removalReason("EMAIL", { after: { optInSmsMarketing: false }, metadata: { via: "message-list" } })).toBeNull();
    expect(removalReason("SMS", { after: { optInSmsMarketing: true }, metadata: { via: "message-list" } })).toBeNull();
    expect(removalReason("SMS", { after: { firstName: "Pat" } })).toBeNull();
    expect(removalReason("SMS", { after: null })).toBeNull();
  });

  it("falls back to who made the change on their profile", () => {
    expect(removalReason("EMAIL", { after: { optInEmailMarketing: false }, actorName: "Rob G" })).toBe("Turned off by Rob G");
    expect(removalReason("EMAIL", { after: { optInEmailMarketing: false } })).toBe("Opted out");
  });
});
