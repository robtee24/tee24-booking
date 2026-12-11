// One-click unsubscribe links for marketing email.
//
// Every marketing email sent from the queue carries a link of the form
// /unsubscribe/<token>, where the token is `<memberId>.<hmac(AUTH_SECRET, "unsubscribe-email:<memberId>")>`.
// The link needs no login, so it also works for cancelled members and guests, and it never expires
// (an email can be opened months later). It can only turn marketing email off or back on for that
// one person; it gives no access to the account.
import { createHmac, timingSafeEqual } from "node:crypto";
import { memberBaseUrl } from "@/lib/public-url";

function key(): string | null {
  const k = (process.env.AUTH_SECRET ?? process.env.ADMIN_JWT_SECRET ?? "").trim();
  return k || null;
}

function sig(k: string, memberId: string) {
  return createHmac("sha256", k).update(`unsubscribe-email:${memberId}`).digest("base64url");
}

/** Null when no signing secret is configured (the caller falls back to the preferences page). */
export function mintUnsubscribeToken(memberId: string): string | null {
  const k = key();
  if (!k || !memberId || memberId.includes(".")) return null;
  return `${memberId}.${sig(k, memberId)}`;
}

/** memberId when the token is genuine, otherwise null. */
export function verifyUnsubscribeToken(token: string): string | null {
  const k = key();
  if (!k) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [memberId, s] = parts as [string, string];
  if (!memberId || !s) return null;
  const expect = sig(k, memberId);
  if (expect.length !== s.length || !timingSafeEqual(Buffer.from(expect), Buffer.from(s))) return null;
  return memberId;
}

export function unsubscribeUrl(memberId: string): string | null {
  const token = mintUnsubscribeToken(memberId);
  return token ? `${memberBaseUrl()}/unsubscribe/${encodeURIComponent(token)}` : null;
}

/** r•••@example.com — enough to recognise the address without printing it on a public page. */
export function maskEmail(email: string | null | undefined): string {
  const e = (email ?? "").trim();
  const at = e.indexOf("@");
  if (at < 1) return "your email address";
  return `${e[0]}•••${e.slice(at)}`;
}
