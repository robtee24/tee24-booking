// Signup emails send new members to the Tee24 app with both store links.
// The wording lives in two places that must agree: the code default
// (lib/system-templates.ts) and the migration that rewrites the copies already
// stored in the database.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  MEMBER_SIGNUP_EMAIL_BODY,
  MEMBER_WELCOME_EMAIL_BODY,
  SAMPLE_MEMBER_VARS,
  SYSTEM_TEMPLATES,
  TEE24_APP_STORE_URL,
  TEE24_GOOGLE_PLAY_URL,
  renderSystemTemplate,
} from "@/lib/system-templates";

const migration = readFileSync(path.resolve(__dirname, "../prisma/migrations/20261210000000_signup_emails_download_app/migration.sql"), "utf8");
const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;
const emailBody = (eventKey: string) => SYSTEM_TEMPLATES.find((t) => t.eventKey === eventKey)!.email.body;

describe("signup emails", () => {
  it("link to the real store listings", () => {
    expect(TEE24_APP_STORE_URL).toBe("https://apps.apple.com/us/app/tee24/id6828536967");
    expect(TEE24_GOOGLE_PLAY_URL).toBe("https://play.google.com/store/apps/details?id=golf.tee24.members");
  });

  for (const eventKey of ["member.welcome", "member.signup"]) {
    it(`${eventKey} tells the member to download the app, with both store links`, () => {
      const html = renderSystemTemplate(emailBody(eventKey), SAMPLE_MEMBER_VARS, { html: true });
      expect(html).toContain("download the Tee24 app");
      expect(html).toContain(`<a href="${TEE24_APP_STORE_URL}">`);
      expect(html).toContain(`<a href="${TEE24_GOOGLE_PLAY_URL}">`);
      expect(html).not.toMatch(/\{\w+\}/); // every merge field is one the system fills in
      // the app comes first, ahead of the portal link
      expect(html.indexOf(TEE24_APP_STORE_URL)).toBeLessThan(html.indexOf(SAMPLE_MEMBER_VARS.portal_url));
    });
  }

  it("the welcome email is the one sent by default", () => {
    expect(SYSTEM_TEMPLATES.find((t) => t.eventKey === "member.welcome")!.email.defaultOn).toBe(true);
    expect(emailBody("member.welcome")).toBe(MEMBER_WELCOME_EMAIL_BODY);
    expect(emailBody("member.signup")).toBe(MEMBER_SIGNUP_EMAIL_BODY);
  });
});

describe("migration 20261210000000_signup_emails_download_app", () => {
  it("writes exactly the wording in the code", () => {
    expect(migration).toContain(`SET "body" = ${sqlString(MEMBER_WELCOME_EMAIL_BODY)}`);
    expect(migration).toContain(`SET "body" = ${sqlString(MEMBER_SIGNUP_EMAIL_BODY)}`);
  });

  it("only rewrites the two signup emails, and only where the old default is still in place", () => {
    const statements = migration
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(2);
    for (const [i, eventKey] of ["member.welcome", "member.signup"].entries()) {
      const s = statements[i];
      expect(s.startsWith('UPDATE "MessageTemplate"')).toBe(true);
      expect(s).toContain(`"category" = 'SYSTEM' AND "eventKey" = '${eventKey}' AND "channel" = 'EMAIL'`);
      expect(s).toMatch(/AND "body" = '/); // guarded on the previous wording, so edited templates are left alone
    }
    expect(migration).not.toMatch(/'SMS'/);
  });
});
