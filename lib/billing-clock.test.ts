import { describe, expect, it } from "vitest";
import cronConfig from "../vercel.json";
import { BILLING_HOUR, beforeBillingHour, isBillingHour, localHour, timeOfDayPhrase } from "./billing-clock";
import { SAMPLE_MEMBER_VARS, SYSTEM_MERGE_FIELDS, renderSystemTemplate, systemTemplateFor } from "./system-templates";

const at = (iso: string) => new Date(iso);

describe("the billing hour", () => {
  it("is 6:00 AM Eastern, which is 11:00 UTC in winter and 10:00 UTC in summer", () => {
    expect(BILLING_HOUR).toBe(6);
    expect(isBillingHour(at("2026-12-15T11:00:05Z"))).toBe(true);
    expect(isBillingHour(at("2026-12-15T10:00:05Z"))).toBe(false);
    expect(isBillingHour(at("2027-07-15T10:00:05Z"))).toBe(true);
    expect(isBillingHour(at("2027-07-15T11:00:05Z"))).toBe(false);
  });

  it("is hit by exactly one of the cron's runs every day, the days the clocks change included", () => {
    const schedule = cronConfig.crons.find((c) => c.path.includes("job=generate-invoices"))!.schedule;
    const [minute, hours] = schedule.split(" ");
    expect(minute).toBe("0");
    const utcHours = hours.split(",").map(Number);
    for (const day of ["2026-12-15", "2027-03-13", "2027-03-14", "2027-03-15", "2027-07-04", "2027-11-06", "2027-11-07", "2027-11-08"]) {
      const runs = utcHours.filter((h) => isBillingHour(at(`${day}T${String(h).padStart(2, "0")}:00:10Z`)));
      expect(runs, day).toHaveLength(1);
    }
  });

  it("holds automatic retries until the billing hour", () => {
    // A payment that failed at 4:00 AM is due for its retry at 4:00 AM three days later.
    expect(beforeBillingHour(at("2026-12-17T09:00:40Z"))).toBe(true);
    expect(beforeBillingHour(at("2026-12-17T10:00:05Z"))).toBe(true);
    expect(beforeBillingHour(at("2026-12-17T11:00:05Z"))).toBe(false);
    expect(beforeBillingHour(at("2026-12-17T23:00:05Z"))).toBe(false);
    // Just after midnight at the club is the start of a new night.
    expect(beforeBillingHour(at("2026-12-18T05:30:00Z"))).toBe(true);
  });

  it("reads the hour on the club's own clock, and survives a time zone it does not know", () => {
    expect(localHour(at("2026-12-15T11:00:00Z"), "America/Chicago")).toBe(5);
    expect(localHour(at("2026-12-15T05:00:00Z"), "America/New_York")).toBe(0);
    expect(localHour(at("2026-12-15T11:00:00Z"), "Not/AZone")).toBe(6);
    expect(localHour(at("2026-12-15T11:00:00Z"), null)).toBe(6);
  });
});

describe("timeOfDayPhrase", () => {
  it("says when something happened the way a person would", () => {
    expect(timeOfDayPhrase(at("2026-12-15T11:00:00Z"))).toBe("this morning");
    expect(timeOfDayPhrase(at("2026-12-15T16:59:00Z"))).toBe("this morning");
    expect(timeOfDayPhrase(at("2026-12-15T17:00:00Z"))).toBe("this afternoon");
    expect(timeOfDayPhrase(at("2026-12-15T21:59:00Z"))).toBe("this afternoon");
    expect(timeOfDayPhrase(at("2026-12-15T22:00:00Z"))).toBe("this evening");
    expect(timeOfDayPhrase(at("2026-12-16T04:30:00Z"))).toBe("this evening");
  });
});

describe("the failed payment text", () => {
  const sms = systemTemplateFor("payment.failed")!.sms;

  it("says the payment failed, door access has been removed, the card will be retried, and where to fix it or cancel", () => {
    const text = renderSystemTemplate(sms.body, { ...SAMPLE_MEMBER_VARS, first_name: "Kirk", time_of_day: "this morning", portal_url: "https://clubhouse.tee24.golf/portal" });
    expect(text).toBe(
      "Hi Kirk, your Tee24 payment failed this morning and your door access has been removed. " +
        "We will retry your card, and your access comes back as soon as a payment goes through. " +
        "Update your card: https://clubhouse.tee24.golf/portal/billing Or cancel your membership: https://clubhouse.tee24.golf/portal/membership",
    );
  });

  it("the email says the same, with both links", () => {
    const email = systemTemplateFor("payment.failed")!.email;
    const vars = { ...SAMPLE_MEMBER_VARS, first_name: "Kirk", amount: "$100.00", time_of_day: "this morning", portal_url: "https://clubhouse.tee24.golf/portal" };
    expect(renderSystemTemplate(email.subject, vars)).toBe("Action needed: your payment of $100.00 failed");
    const html = renderSystemTemplate(email.body, vars, { html: true });
    expect(html).toContain("Your payment of <strong>$100.00</strong> didn't go through this morning, so your door access is off until it is paid.");
    expect(html).toContain("We will retry your card");
    expect(html).toContain('<a href="https://clubhouse.tee24.golf/portal/billing">');
    expect(html).toContain('cancel your membership here: <a href="https://clubhouse.tee24.golf/portal/membership">');
    // Nothing left over from the old wording that had no value to fill it (the card's last four digits).
    expect(html).not.toContain("card ending");
  });

  it("is on by default and only uses merge fields the editor offers", () => {
    expect(sms.defaultOn).toBe(true);
    const offered = new Set(SYSTEM_MERGE_FIELDS.map((f) => f.key));
    for (const [, key] of sms.body.matchAll(/\{(\w+)\}/g)) {
      expect(offered.has(key), key).toBe(true);
      expect(SAMPLE_MEMBER_VARS[key], key).toBeTruthy();
    }
  });
});
