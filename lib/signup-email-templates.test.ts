// Signup emails send new members to the Tee24 app: store buttons, screenshots of
// the app, where to book and where to sign in.
// Wording that is already stored in the database lives in two places that must
// agree: the code default (lib/system-templates.ts) and the migration that
// rewrites the stored copies.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ACCESS_ENABLED_EMAIL_BODY,
  EMAIL_BLOCKS,
  EMAIL_IMAGE_BASE,
  MEMBER_SIGNUP_EMAIL_BODY,
  MEMBER_WELCOME_EMAIL_BODY,
  SAMPLE_MEMBER_VARS,
  SYSTEM_MERGE_FIELDS,
  SYSTEM_TEMPLATES,
  TEE24_APP_STORE_URL,
  TEE24_GOOGLE_PLAY_URL,
  renderSystemTemplate,
} from "@/lib/system-templates";

const readMigration = (name: string) => readFileSync(path.resolve(__dirname, `../prisma/migrations/${name}/migration.sql`), "utf8");
const migration = readMigration("20261210000000_signup_emails_download_app");
const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;
const emailBody = (eventKey: string) => SYSTEM_TEMPLATES.find((t) => t.eventKey === eventKey)!.email.body;
const statementsOf = (sql: string) =>
  sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(/;[ \t]*(?:\n|$)/) // a statement ends its line; the emails' inline styles are full of semicolons
    .map((s) => s.trim())
    .filter(Boolean);

describe("signup emails", () => {
  it("link to the real store listings", () => {
    expect(TEE24_APP_STORE_URL).toBe("https://apps.apple.com/us/app/tee24/id6828536967");
    expect(TEE24_GOOGLE_PLAY_URL).toBe("https://play.google.com/store/apps/details?id=golf.tee24.members");
  });

  for (const eventKey of ["member.welcome", "member.signup"]) {
    it(`${eventKey} tells the member to download the app, with both store links`, () => {
      const html = renderSystemTemplate(emailBody(eventKey), SAMPLE_MEMBER_VARS, { html: true });
      expect(html).toContain("download the Tee24 app");
      expect(html).toContain(`<a href="${TEE24_APP_STORE_URL}"`);
      expect(html).toContain(`<a href="${TEE24_GOOGLE_PLAY_URL}"`);
      expect(html).not.toMatch(/\{\w+\}/); // every merge field is one the system fills in
      // the app comes first, ahead of the portal link
      expect(html.indexOf(TEE24_APP_STORE_URL)).toBeLessThan(html.indexOf(SAMPLE_MEMBER_VARS.portal_url));
    });
  }

  // What a new member gets: the welcome at signup, then "door access is active" once the first payment goes through.
  for (const eventKey of ["member.welcome", "access.enabled"]) {
    it(`${eventKey} shows the app, where to book and where to sign in`, () => {
      const html = renderSystemTemplate(emailBody(eventKey), SAMPLE_MEMBER_VARS, { html: true });
      // the app: both stores, and a screenshot of each thing it does
      expect(html).toContain(`<a href="${TEE24_APP_STORE_URL}"`);
      expect(html).toContain(`<a href="${TEE24_GOOGLE_PLAY_URL}"`);
      for (const shot of ["app-unlock.jpg", "app-book.jpg", "app-improve.jpg", "app-membership.jpg"]) {
        expect(html).toContain(`<img src="${EMAIL_IMAGE_BASE}/${shot}"`);
      }
      // booking for their club, and their account
      expect(html).toContain(`<a href="${SAMPLE_MEMBER_VARS.booking_url}"`);
      expect(html).toContain(`<a href="${SAMPLE_MEMBER_VARS.portal_url}">`);
      expect(html).not.toMatch(/\{\w+\}/);
      // the stored wording stays one line: the editor's preview turns line breaks into <br>
      expect(emailBody(eventKey)).not.toMatch(/[\r\n]/);
    });
  }

  it("every screenshot in the email is a file the site serves", () => {
    expect(EMAIL_IMAGE_BASE).toBe("https://reservations.tee24.golf/email");
    const shots = [...EMAIL_BLOCKS.app_tour.matchAll(/<img src="[^"]*\/email\/([^"]+)"/g)].map((m) => m[1]);
    expect(shots).toHaveLength(4);
    for (const shot of shots) expect(readFileSync(path.resolve(__dirname, "../public/email", shot)).length).toBeGreaterThan(10_000);
  });

  it("the app buttons and screenshots are email only, and can be picked in the editor", () => {
    const text = renderSystemTemplate("Get the app {app_download}{app_tour}", SAMPLE_MEMBER_VARS);
    expect(text).toBe("Get the app ");
    for (const key of ["app_download", "app_tour", "booking_url"]) expect(SYSTEM_MERGE_FIELDS.map((f) => f.key)).toContain(key);
  });

  it("a member's name can't smuggle markup in next to the screenshots", () => {
    const html = renderSystemTemplate(ACCESS_ENABLED_EMAIL_BODY, { ...SAMPLE_MEMBER_VARS, first_name: `<img src=x onerror=alert(1)>` }, { html: true });
    expect(html).toContain("Hi &lt;img src=x onerror=alert(1)&gt;,");
  });

  it("the welcome email is the one sent by default", () => {
    expect(SYSTEM_TEMPLATES.find((t) => t.eventKey === "member.welcome")!.email.defaultOn).toBe(true);
    expect(emailBody("member.welcome")).toBe(MEMBER_WELCOME_EMAIL_BODY);
    expect(emailBody("member.signup")).toBe(MEMBER_SIGNUP_EMAIL_BODY);
    expect(emailBody("access.enabled")).toBe(ACCESS_ENABLED_EMAIL_BODY);
  });
});

describe("migration 20261210000000_signup_emails_download_app", () => {
  it("writes exactly the wording in the code (the welcome email has since been rewritten again, see below)", () => {
    expect(migration).toContain(`SET "body" = ${sqlString(MEMBER_SIGNUP_EMAIL_BODY)}`);
  });

  it("only rewrites the two signup emails, and only where the old default is still in place", () => {
    const statements = statementsOf(migration);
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

describe("migration 20261211130000_welcome_email_app_tour", () => {
  const sql = readMigration("20261211130000_welcome_email_app_tour");

  it("writes exactly the wording in the code", () => {
    expect(sql).toContain(`SET "body" = ${sqlString(MEMBER_WELCOME_EMAIL_BODY)}`);
    expect(sql).toContain(`SET "body" = ${sqlString(ACCESS_ENABLED_EMAIL_BODY)}`);
  });

  it("only rewrites the welcome and door-access emails, and only where the old default is still in place", () => {
    const statements = statementsOf(sql);
    expect(statements).toHaveLength(2);
    for (const [i, eventKey] of ["member.welcome", "access.enabled"].entries()) {
      const s = statements[i];
      expect(s.startsWith('UPDATE "MessageTemplate"')).toBe(true);
      expect(s).toContain(`"category" = 'SYSTEM' AND "eventKey" = '${eventKey}' AND "channel" = 'EMAIL'`);
      expect(s).toMatch(/AND "body" = '/);
    }
    expect(sql).not.toMatch(/'SMS'/);
    // the welcome email is matched on what the previous migration left in the database
    const previous = migration.match(/SET "body" = ('(?:[^']|'')*')/)![1];
    expect(statements[0]).toContain(`AND "body" = ${previous}`);
  });
});
