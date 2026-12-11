import { afterEach, describe, expect, it, vi } from "vitest";
import { bookingUrl } from "./public-url";

describe("the Book a bay link in member emails", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("goes to the member's own club on the booking site", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://reservations.tee24.golf/");
    expect(bookingUrl("louisville")).toBe("https://reservations.tee24.golf/book/louisville");
  });

  it("goes to the club picker when we don't know the club", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://reservations.tee24.golf");
    expect(bookingUrl(null)).toBe("https://reservations.tee24.golf");
  });

  it("never points at a developer's machine when no address is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
    vi.stubEnv("APP_BASE_URL", "");
    expect(bookingUrl("clarksville")).toBe("https://reservations.tee24.golf/book/clarksville");
  });
});
