import { describe, expect, it } from "vitest";
import { SAMPLE_MEMBER_VARS, SYSTEM_TEMPLATES, renderSystemTemplate } from "./system-templates";

describe("member emails and texts", () => {
  it("never mention Kisi: the Tee24 app is the member's door key", () => {
    for (const t of SYSTEM_TEMPLATES) {
      const text = [t.email?.subject, t.email?.body, t.sms?.body].filter(Boolean).join("\n");
      expect(text, t.eventKey).not.toMatch(/kisi/i);
    }
  });

  it("send new door access to the Tee24 app, with both store links", () => {
    const t = SYSTEM_TEMPLATES.find((x) => x.eventKey === "access.enabled");
    const html = renderSystemTemplate(t?.email?.body, SAMPLE_MEMBER_VARS, { html: true });
    expect(html).toContain("Tee24 app");
    expect(html).toContain("App Store");
    expect(html).toContain("Google Play");
    expect(t?.sms?.body).toContain("Tee24 app");
  });
});
