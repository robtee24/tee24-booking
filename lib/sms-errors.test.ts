import { describe, expect, it } from "vitest";
import { describeSmsError, isQuoOutOfCredits, quoRecipient } from "./sms-errors";

describe("quoRecipient", () => {
  it("puts US numbers typed any way into +1 form", () => {
    expect(quoRecipient("(502) 555-1234")).toBe("+15025551234");
    expect(quoRecipient("502.555.1234")).toBe("+15025551234");
    expect(quoRecipient("5025551234")).toBe("+15025551234");
    expect(quoRecipient("1 502 555 1234")).toBe("+15025551234");
    expect(quoRecipient(" +15025551234 ")).toBe("+15025551234");
  });

  it("leaves numbers already in international form alone", () => {
    expect(quoRecipient("+447911123456")).toBe("+447911123456");
  });

  it("passes on what it cannot recognise, for Quo to refuse", () => {
    expect(quoRecipient("555-1234")).toBe("555-1234");
    expect(quoRecipient("")).toBe("");
  });
});

describe("isQuoOutOfCredits", () => {
  it("recognises the refusal from both senders", () => {
    expect(isQuoOutOfCredits('402: {"message":"Not Enough Credits","code":"0200402"}')).toBe(true);
    expect(isQuoOutOfCredits('OpenPhone POST /messages failed: 402 {"message":"The organization does not have enough prepaid credits"}')).toBe(true);
  });

  it("is not fooled by a 402 area code or other errors", () => {
    expect(isQuoOutOfCredits('400: {"message":"(402) 555-1234 is not a valid phone number"}')).toBe(false);
    expect(isQuoOutOfCredits("429: Too Many Requests")).toBe(false);
    expect(isQuoOutOfCredits(null)).toBe(false);
  });
});

describe("describeSmsError", () => {
  it("says what to do about credits", () => {
    expect(describeSmsError('402: {"message":"Not Enough Credits"}')).toMatch(/out of credits/i);
  });

  it("never shows the key fragment older log entries carry", () => {
    const out = describeSmsError("OpenPhone POST /messages failed: 500 boom (key:abc***xyz)");
    expect(out).not.toMatch(/key:/);
    expect(out).toMatch(/500 boom/);
  });

  it("falls back to a plain sentence", () => {
    expect(describeSmsError(null)).toBe("The text could not be sent.");
  });
});
