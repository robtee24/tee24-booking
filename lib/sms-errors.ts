/**
 * Pure helpers about texting through Quo — no server imports, so admin screens can use them too.
 */

/**
 * The number in the form Quo documents ("+15025551234"). Numbers are stored the way they were typed
 * ("(502) 555-1234", "502.555.1234"), so US numbers are put into that form for every sender.
 * Anything that is not a recognisable US number is passed on untouched for Quo to judge.
 */
export function quoRecipient(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (/^\+\d{8,15}$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return trimmed;
}

/** True when Quo refused a text because the account's prepaid credits have run out (HTTP 402). */
export function isQuoOutOfCredits(error: string | null | undefined): boolean {
  return !!error && /^402\b|failed: 402\b|prepaid credits|not enough credits/i.test(error);
}

/** Why a text did not go out, in words a team member can act on. Falls back to what the provider said. */
export function describeSmsError(error: string | null | undefined): string {
  if (!error) return "The text could not be sent.";
  if (isQuoOutOfCredits(error)) return "Quo is out of credits, so texts are not going out. Add credits in Quo (Settings → Billing), then send this again.";
  if (/array is invalid|invalid phone|not a valid phone|must be a valid/i.test(error)) return "Quo would not accept this phone number. Check the number on file.";
  if (/Missing Quo credentials/i.test(error)) return "Texting is not set up: the Quo key or number is missing.";
  if (/SMS sending is disabled/i.test(error)) return "Texting is switched off in Company → Messaging settings.";
  // Older log entries carry a masked fragment of the API key; never show it.
  return error.replace(/\s*\(key:[^)]*\)/g, "");
}
