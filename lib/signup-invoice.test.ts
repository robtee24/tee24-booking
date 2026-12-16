// The signup form's first invoice is told apart by its name: paying it sends the welcome.
import { describe, expect, it } from "vitest";
import { isSignupInvoice, signupInvoiceDescription } from "@/lib/signup-invoice";
import { categorizePayment } from "@/lib/billing-day";

describe("signup invoices", () => {
  it("are named by the signup form and recognised by that name", () => {
    expect(signupInvoiceDescription("The Tin Cup + Guest")).toBe("The Tin Cup + Guest — signup");
    expect(isSignupInvoice({ description: signupInvoiceDescription("The Tin Cup + Guest") })).toBe(true);
    expect(isSignupInvoice({ description: signupInvoiceDescription("The Tin Cup + 2 family") })).toBe(true);
  });

  it("nothing else counts: renewals, upgrades, family add-ons, invoices with no name", () => {
    for (const description of ["The Tin Cup — renewal", "Upgrade to + Guest", "Family member — rest of current period", "Signup fee", "The Tin Cup — signup (retry)", "", null, undefined]) {
      expect(isSignupInvoice({ description })).toBe(false);
    }
  });

  it("the day's takings still count one as a new membership", () => {
    expect(categorizePayment({ description: signupInvoiceDescription("The Tin Cup"), productType: "RECURRING" })).toBe("New memberships");
    expect(categorizePayment({ description: "The Tin Cup — renewal", productType: "RECURRING" })).toBe("Renewals");
  });
});
