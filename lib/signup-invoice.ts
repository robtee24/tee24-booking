/**
 * The first invoice of a purchase made on the public signup form.
 *
 * The form names it "<what they bought> — signup" and nothing else uses that
 * ending, so the name is how the rest of the system tells it apart: the day's
 * takings count it as a new membership (lib/billing-day.ts), and paying it is
 * what sends the new member their welcome (services/billing.service.ts).
 */
const SIGNUP_SUFFIX = " — signup";

export function signupInvoiceDescription(purchase: string): string {
  return `${purchase}${SIGNUP_SUFFIX}`;
}

export function isSignupInvoice(invoice: { description?: string | null }): boolean {
  return /— signup$/i.test(invoice.description ?? "");
}
