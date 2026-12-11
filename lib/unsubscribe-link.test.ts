import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { maskEmail, mintUnsubscribeToken, unsubscribeUrl, verifyUnsubscribeToken } from "./unsubscribe-link";

const saved = { AUTH_SECRET: process.env.AUTH_SECRET, ADMIN_JWT_SECRET: process.env.ADMIN_JWT_SECRET, MEMBER_BASE_URL: process.env.MEMBER_BASE_URL };

beforeEach(() => {
  process.env.AUTH_SECRET = "test-only-secret";
  process.env.MEMBER_BASE_URL = "https://clubhouse.example.com";
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("unsubscribe links", () => {
  it("makes a link that leads back to the same person", () => {
    const token = mintUnsubscribeToken("member_123")!;
    expect(verifyUnsubscribeToken(token)).toBe("member_123");
    expect(unsubscribeUrl("member_123")).toBe(`https://clubhouse.example.com/unsubscribe/${token}`);
  });

  it("gives the same link every time, so an old email still works", () => {
    expect(mintUnsubscribeToken("member_123")).toBe(mintUnsubscribeToken("member_123"));
  });

  it("refuses a link altered to point at someone else", () => {
    const token = mintUnsubscribeToken("member_123")!;
    const signature = token.split(".")[1];
    expect(verifyUnsubscribeToken(`member_456.${signature}`)).toBeNull();
    expect(verifyUnsubscribeToken(`member_123.${signature.slice(0, -2)}xx`)).toBeNull();
    expect(verifyUnsubscribeToken("member_123")).toBeNull();
    expect(verifyUnsubscribeToken("")).toBeNull();
    expect(verifyUnsubscribeToken("a.b.c")).toBeNull();
  });

  it("refuses a link signed with a different secret", () => {
    const token = mintUnsubscribeToken("member_123")!;
    process.env.AUTH_SECRET = "another-secret";
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it("makes no link when there is nothing to sign with", () => {
    delete process.env.AUTH_SECRET;
    delete process.env.ADMIN_JWT_SECRET;
    expect(mintUnsubscribeToken("member_123")).toBeNull();
    expect(unsubscribeUrl("member_123")).toBeNull();
    expect(verifyUnsubscribeToken("member_123.anything")).toBeNull();
  });

  it("hides most of an address on the public page", () => {
    expect(maskEmail("robert@example.com")).toBe("r•••@example.com");
    expect(maskEmail("")).toBe("your email address");
    expect(maskEmail(null)).toBe("your email address");
  });
});
