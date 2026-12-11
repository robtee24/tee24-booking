import { describe, expect, it } from "vitest";
import { emailTemplateHtml, estimateMinutes, normalizeAudienceInput, resolveReach } from "./org-messaging.service";
import { isRateLimitError } from "./marketing.service";
import { countByTier, usageTier } from "./member-usage.service";
import { buildEmailHtml } from "@/lib/notify";

type Person = Parameters<typeof resolveReach>[0][number];
const person = (over: Partial<Person>): Person => ({
  id: "m1", name: "Alex Able", email: "alex@example.com", phone: "(502) 555-0101", locationId: "loc1", group: "MEMBERS", status: "ACTIVE",
  tier: "LIGHT", visits: 2, lastVisitAt: null, optIn: true, ...over,
});

describe("resolveReach", () => {
  it("sends one email per address and lets the current member keep it", () => {
    const out = resolveReach(
      [
        person({ id: "guest", name: "Alex Able", group: "GUESTS", status: "VISITOR", email: "ALEX@example.com " }),
        person({ id: "member", group: "MEMBERS" }),
        person({ id: "gone", name: "Bea Past", group: "CANCELLED", status: "CANCELLED", email: "bea@example.com" }),
      ],
      "EMAIL",
    );
    const reach = Object.fromEntries(out.map((r) => [r.id, r.reach]));
    expect(reach).toEqual({ member: "OK", gone: "OK", guest: "DUPLICATE" });
  });

  it("leaves out people who opted out, have no usable address, or were unticked", () => {
    const out = resolveReach(
      [
        person({ id: "out", email: "out@example.com", optIn: false }),
        person({ id: "blank", email: "" }),
        person({ id: "bad", email: "not-an-address" }),
        person({ id: "removed", email: "removed@example.com" }),
        person({ id: "ok", email: "ok@example.com" }),
      ],
      "EMAIL",
      ["removed"],
    );
    const reach = Object.fromEntries(out.map((r) => [r.id, r.reach]));
    expect(reach).toEqual({ out: "OPTED_OUT", blank: "NO_ADDRESS", bad: "NO_ADDRESS", removed: "EXCLUDED", ok: "OK" });
  });

  it("does not let someone who opted out block the same address on another record", () => {
    const out = resolveReach(
      [person({ id: "a", name: "A", email: "shared@example.com", optIn: false }), person({ id: "b", name: "B", email: "shared@example.com" })],
      "EMAIL",
    );
    expect(out.find((r) => r.id === "b")!.reach).toBe("OK");
  });

  it("matches phone numbers whatever way they were typed", () => {
    const out = resolveReach(
      [
        person({ id: "a", name: "A", phone: "+1 (502) 555-0101" }),
        person({ id: "b", name: "B", phone: "502.555.0101" }),
        person({ id: "c", name: "C", phone: "555-0101" }),
      ],
      "SMS",
    );
    expect(out.map((r) => r.reach)).toEqual(["OK", "DUPLICATE", "NO_ADDRESS"]);
  });

  it("never hands the consent flag back to the browser", () => {
    expect(resolveReach([person({})], "EMAIL")[0]).not.toHaveProperty("optIn");
  });
});

describe("normalizeAudienceInput", () => {
  it("keeps only the locations this admin may message", () => {
    const input = normalizeAudienceInput({ locationIds: ["mine", "someone-elses"], groups: ["MEMBERS", "EVERYONE"], tiers: ["HEAVY", "MADE_UP"], windowDays: 60, includeFrozen: true, channel: "SMS" }, ["mine"]);
    expect(input).toEqual({ locationIds: ["mine"], groups: ["MEMBERS"], tiers: ["HEAVY"], windowDays: 60, includeFrozen: true, channel: "SMS", excludeIds: [] });
  });

  it("falls back to safe values for anything missing or malformed", () => {
    expect(normalizeAudienceInput(null, ["mine"])).toEqual({ locationIds: [], groups: [], tiers: [], windowDays: 30, includeFrozen: false, channel: "EMAIL", excludeIds: [] });
    expect(normalizeAudienceInput({ windowDays: 7, channel: "PUSH", includeFrozen: "yes", locationIds: "mine" }, ["mine"]).windowDays).toBe(30);
  });
});

describe("emailTemplateHtml", () => {
  it("turns typed paragraphs into an email, keeping line breaks and merge fields", () => {
    const html = emailTemplateHtml("Hi {first_name},\n\nSee you soon,\nTee24");
    expect(html).toBe('<p style="margin:0 0 14px">Hi {first_name},</p>\n<p style="margin:0 0 14px">See you soon,<br>Tee24</p>');
  });

  it("makes web addresses and the portal merge field clickable", () => {
    const html = emailTemplateHtml("Book at https://tee24.golf/book. Or sign in at {portal_url}");
    expect(html).toContain('<a href="https://tee24.golf/book">https://tee24.golf/book</a>.');
    expect(html).toContain('<a href="{portal_url}">{portal_url}</a>');
  });

  it("does not let typed text become markup", () => {
    expect(emailTemplateHtml("5 < 6 & 7 > 2")).toContain("5 &lt; 6 &amp; 7 &gt; 2");
  });

  it("leaves a message that is already HTML as it is", () => {
    const body = '<h1>Winter</h1><p>Hi {first_name}</p>';
    expect(emailTemplateHtml(body)).toBe(body);
  });
});

describe("pace and provider limits", () => {
  it("estimates how long a list takes at one batch per run", () => {
    expect(estimateMinutes(1)).toBe(5);
    expect(estimateMinutes(150)).toBe(5);
    expect(estimateMinutes(2418)).toBe(65);
  });

  it("recognises a provider asking us to slow down, so the message is retried and not failed", () => {
    expect(isRateLimitError("Too many requests. You can only make 2 requests per second.")).toBe(true);
    expect(isRateLimitError("rate_limit_exceeded")).toBe(true);
    expect(isRateLimitError("HTTP 429")).toBe(true);
    expect(isRateLimitError("Invalid `to` field")).toBe(false);
    expect(isRateLimitError(undefined)).toBe(false);
  });
});

describe("usage groups", () => {
  it("rates visits per 30 days whatever the window", () => {
    expect(usageTier(0, 30)).toBe("NONE");
    expect(usageTier(3, 30)).toBe("LIGHT");
    expect(usageTier(4, 30)).toBe("REGULAR");
    expect(usageTier(9, 30)).toBe("HEAVY");
    expect(usageTier(9, 90)).toBe("LIGHT");
    expect(usageTier(27, 90)).toBe("HEAVY");
    expect(countByTier([{ visits: 0 }, { visits: 1 }, { visits: 5 }, { visits: 12 }, { visits: 0 }], 30)).toEqual({ NONE: 2, LIGHT: 1, REGULAR: 1, HEAVY: 1 });
  });
});

describe("marketing email footer", () => {
  it("uses the person's own no-login unsubscribe link when there is one", () => {
    const html = buildEmailHtml({ html: "<p>Hi</p>", category: "MARKETING", orgName: "Tee24", unsubscribeUrl: "https://clubhouse.example.com/unsubscribe/abc.def" });
    expect(html).toContain('<a href="https://clubhouse.example.com/unsubscribe/abc.def">Unsubscribe</a>');
    expect(html).toContain("member or guest at Tee24");
    expect(html).not.toContain("/portal/settings");
  });

  it("keeps the preferences link when there is no personal link, and adds nothing to receipts", () => {
    expect(buildEmailHtml({ html: "<p>Hi</p>", category: "MARKETING", orgName: "Tee24" })).toContain("/portal/settings");
    expect(buildEmailHtml({ html: "<p>Receipt</p>", category: "TRANSACTIONAL", unsubscribeUrl: "https://x.example/unsubscribe/t" })).toBe("<p>Receipt</p>");
  });
});
