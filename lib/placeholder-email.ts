/**
 * A member record needs an email address, but a family member added by a team
 * member with only a mobile number does not have one on file until they finish
 * setting up. Until then the record carries a placeholder that can never
 * receive mail (".invalid" is reserved for exactly this) and is never sent to.
 */
const DOMAIN = "setup.tee24.invalid";

export function placeholderEmail(): string {
  return `pending-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}@${DOMAIN}`;
}

export function isPlaceholderEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().endsWith(`@${DOMAIN}`);
}

/** The name a record carries until the person fills in their own. */
export const PLACEHOLDER_FIRST_NAME = "Invited";
export const PLACEHOLDER_LAST_NAME = "Family Member";
