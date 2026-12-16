// What a new member is sent when they sign up: one email and one text (the welcome).
// The email confirms what they bought, carries the receipt and sends them to the
// Tee24 app: store buttons, screenshots of the app, where to book and where to sign in.
// The text confirms it and links to the app.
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
  MEMBER_WELCOME_EMAIL_SUBJECT,
  MEMBER_WELCOME_SMS_BODY,
  SAMPLE_EMAIL_BLOCKS,
  SAMPLE_MEMBER_VARS,
  SYSTEM_MERGE_FIELDS,
  SYSTEM_TEMPLATES,
  TEE24_APP_STORE_URL,
  TEE24_GOOGLE_PLAY_URL,
  WELCOME_WITHOUT_PLAN,
  appStoreUrlFor,
  receiptBlockHtml,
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

  // The welcome is what a new member gets; "door access is active" is for access that comes back later.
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

  it("writes exactly the wording in the code (the welcome email has since been rewritten again, see below)", () => {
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

describe("the welcome: one email and one text for a new member", () => {
  const receipt = receiptBlockHtml({
    invoiceNumber: 11139,
    paidOn: "Dec 15, 2026",
    paidWith: "MASTERCARD •••• 4454",
    lines: [
      { description: "The Tin Cup — first month", totalCents: 10000 },
      { description: "Guest add-on — 1 guest", totalCents: 2500 },
    ],
    discountCents: 3125,
    taxCents: 563,
    surchargeCents: 0,
    totalCents: 9938,
  });

  it("the email confirms the purchase and carries the receipt, ahead of the app", () => {
    const html = renderSystemTemplate(MEMBER_WELCOME_EMAIL_BODY, { ...SAMPLE_MEMBER_VARS, plan_name: "The Tin Cup + Guest" }, { html: true, blocks: { receipt } });
    expect(html).toContain("<strong>The Tin Cup + Guest</strong> is confirmed");
    expect(html).toContain("Your receipt");
    expect(html).toContain("Invoice #11139 · Paid Dec 15, 2026 with MASTERCARD •••• 4454");
    expect(html).toContain("The Tin Cup — first month");
    expect(html).toContain("Guest add-on — 1 guest");
    expect(html).toContain("−$31.25");
    expect(html).toContain("$5.63");
    expect(html).toContain("Total paid");
    expect(html).toContain("$99.38");
    expect(html).not.toContain("Card surcharge"); // nothing was added for the card, so no line for it
    expect(html.indexOf("is confirmed")).toBeLessThan(html.indexOf("Your receipt"));
    expect(html.indexOf("Your receipt")).toBeLessThan(html.indexOf("download the Tee24 app"));
    expect(html).not.toMatch(/\{\w+\}/);
  });

  it("the subject says what is confirmed", () => {
    expect(SYSTEM_TEMPLATES.find((t) => t.eventKey === "member.welcome")!.email.subject).toBe(MEMBER_WELCOME_EMAIL_SUBJECT);
    expect(renderSystemTemplate(MEMBER_WELCOME_EMAIL_SUBJECT, { ...SAMPLE_MEMBER_VARS, location_name: "Tee24 Louisville", plan_name: "The Tin Cup + Guest" })).toBe("Welcome to Tee24 Louisville! The Tin Cup + Guest is confirmed");
  });

  it("still reads as a sentence for someone with no plan yet (a record staff made first)", () => {
    const vars = { ...SAMPLE_MEMBER_VARS, first_name: "Maverick", location_name: "Tee24 Clarksville", plan_name: WELCOME_WITHOUT_PLAN, app_url: "https://clubhouse.tee24.golf/app" };
    expect(renderSystemTemplate(MEMBER_WELCOME_EMAIL_SUBJECT, vars)).toBe("Welcome to Tee24 Clarksville! Your account is confirmed");
    expect(renderSystemTemplate(MEMBER_WELCOME_EMAIL_BODY, vars, { html: true })).toContain("<strong>Your account</strong> is confirmed and you're all set.");
    expect(renderSystemTemplate(MEMBER_WELCOME_SMS_BODY, vars)).toBe("Welcome to Tee24 Clarksville, Maverick! Your account is confirmed. Download the Tee24 app, it's your door key: https://clubhouse.tee24.golf/app");
  });

  it("without a receipt (a free pass, a family member, a welcome re-sent by staff) nothing is left in its place", () => {
    const html = renderSystemTemplate(MEMBER_WELCOME_EMAIL_BODY, SAMPLE_MEMBER_VARS, { html: true });
    expect(html).not.toContain("Your receipt");
    expect(html).toContain("Here is everything you need to get started.<div"); // straight on to the app
    expect(html).not.toMatch(/\{\w+\}/);
  });

  it("the receipt is only ever our own markup: a merge value or a text message can't supply one", () => {
    const smuggled = { ...SAMPLE_MEMBER_VARS, receipt: "<script>alert(1)</script>" };
    expect(renderSystemTemplate("A{receipt}B", smuggled, { html: true })).toBe("AB");
    expect(renderSystemTemplate("A{receipt}B", smuggled)).toBe("AB");
    expect(renderSystemTemplate("A{receipt}B", SAMPLE_MEMBER_VARS, { blocks: { receipt } })).toBe("AB"); // not in a text
    expect(SYSTEM_MERGE_FIELDS.map((f) => f.key)).toContain("receipt");
  });

  it("what a person typed is escaped inside the receipt", () => {
    const html = receiptBlockHtml({ invoiceNumber: 7, paidWith: `<b>card</b>`, lines: [{ description: `Pass <img src=x onerror=alert(1)>`, quantity: 2, totalCents: 5000 }], totalCents: 5000 });
    expect(html).toContain("Pass &lt;img src=x onerror=alert(1)&gt; × 2");
    expect(html).toContain("Paid with &lt;b&gt;card&lt;/b&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/Discount|Tax|Card surcharge/);
  });

  it("the editor preview and test sends show a sample receipt", () => {
    const html = renderSystemTemplate(MEMBER_WELCOME_EMAIL_BODY, SAMPLE_MEMBER_VARS, { html: true, blocks: SAMPLE_EMAIL_BLOCKS });
    expect(html).toContain("Invoice #1001 · Paid Nov 1, 2026 with VISA •••• 4242");
    expect(html).toContain("$157.94");
  });

  it("the text confirms the purchase and links to the app, as one standard text", () => {
    expect(SYSTEM_TEMPLATES.find((t) => t.eventKey === "member.welcome")!.sms).toEqual({ defaultOn: true, body: MEMBER_WELCOME_SMS_BODY });
    const text = renderSystemTemplate(MEMBER_WELCOME_SMS_BODY, { first_name: "Noah", location_name: "Tee24 Louisville", plan_name: "The Tin Cup + Guest", app_url: "https://clubhouse.tee24.golf/app" });
    expect(text).toBe("Welcome to Tee24 Louisville, Noah! The Tin Cup + Guest is confirmed. Download the Tee24 app, it's your door key: https://clubhouse.tee24.golf/app");
    expect(text).toMatch(/^[\x20-\x7E]+$/); // plain characters: a dash or curly quote would split it into short pieces
    expect(text.length).toBeLessThanOrEqual(160);
    expect(SYSTEM_MERGE_FIELDS.map((f) => f.key)).toContain("app_url");
  });

  it("the app link sends an Android phone to Google Play and everything else to the App Store", () => {
    expect(appStoreUrlFor("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36")).toBe(TEE24_GOOGLE_PLAY_URL);
    expect(appStoreUrlFor("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1")).toBe(TEE24_APP_STORE_URL);
    expect(appStoreUrlFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(TEE24_APP_STORE_URL);
    expect(appStoreUrlFor(null)).toBe(TEE24_APP_STORE_URL);
  });
});

describe("migration 20261216040000_signup_one_email_one_text", () => {
  const sql = readMigration("20261216040000_signup_one_email_one_text");
  const statements = statementsOf(sql);
  const welcome = SYSTEM_TEMPLATES.find((t) => t.eventKey === "member.welcome")!;

  it("writes exactly the wording in the code", () => {
    expect(sql).toContain(`SET "body" = ${sqlString(MEMBER_WELCOME_EMAIL_BODY)}`);
    expect(sql).toContain(`SET "subject" = ${sqlString(welcome.email.subject)}`);
    expect(sql).toContain(`SET "body" = ${sqlString(MEMBER_WELCOME_SMS_BODY)}`);
  });

  it("only rewrites the welcome email and text, and only where the old default is still in place", () => {
    expect(statements).toHaveLength(3);
    for (const [i, [channel, column]] of ([["EMAIL", "body"], ["EMAIL", "subject"], ["SMS", "body"]] as const).entries()) {
      const s = statements[i];
      expect(s.startsWith('UPDATE "MessageTemplate"')).toBe(true);
      expect(s).toContain(`"category" = 'SYSTEM' AND "eventKey" = 'member.welcome' AND "channel" = '${channel}'`);
      expect(s).toMatch(new RegExp(`AND "${column}" = '`)); // guarded on the previous wording, so edited templates are left alone
    }
    expect(sql).not.toMatch(/access\.enabled|member\.signup/);
  });

  it("the email is matched on what the previous migration left in the database", () => {
    const previous = readMigration("20261211130000_welcome_email_app_tour").match(/SET "body" = ('(?:[^']|'')*')/)![1];
    expect(statements[0]).toContain(`AND "body" = ${previous}`);
    expect(statements[1]).toContain(`AND "subject" = 'Welcome to {location_name}, {first_name}!'`);
    expect(statements[2]).toContain(`AND "body" = 'Welcome to {location_name}, {first_name}! The Tee24 app is your door key — sign in with this number. Manage your account: {portal_url}'`);
  });
});
