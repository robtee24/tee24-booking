import { describe, expect, it } from "vitest";
import { isPlaceholderEmail, placeholderEmail } from "./placeholder-email";

describe("placeholder email", () => {
  it("is different every time, so two invited people never clash", () => {
    expect(placeholderEmail()).not.toBe(placeholderEmail());
  });

  it("is recognised whatever its case, and real addresses are not", () => {
    expect(isPlaceholderEmail(placeholderEmail())).toBe(true);
    expect(isPlaceholderEmail(placeholderEmail().toUpperCase())).toBe(true);
    expect(isPlaceholderEmail("pat@example.com")).toBe(false);
    expect(isPlaceholderEmail("")).toBe(false);
    expect(isPlaceholderEmail(null)).toBe(false);
  });
});
