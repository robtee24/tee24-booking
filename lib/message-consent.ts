/**
 * Who is on the message list: the per-channel switch on a member record
 * (optInSmsMarketing / optInEmailMarketing) and the record of when it was turned on.
 *
 * Everyone is on the list unless they have been taken off it: by staff (Messaging ->
 * Remove people from messages, or the box on their profile), by replying STOP to a text,
 * by the unsubscribe link in an email, or in their own settings.
 *
 * Pure: no database, no network.
 */

export type MessageChannel = "EMAIL" | "SMS";

/** Everyone on file on 2026-12-15, opted in by the owner and dated to their first enrollment. */
export const BULK_OPT_IN_SOURCE = "staff_bulk_opt_in";
/** Added back by staff from Messaging -> Remove people from messages. */
export const MESSAGE_LIST_SOURCE = "message_list";

export const OPT_IN_FIELD = { EMAIL: "optInEmailMarketing", SMS: "optInSmsMarketing" } as const;

/**
 * The fields to write when someone is put on or taken off a channel.
 * Putting them on records when and how. Taking them off only flips the switch: when
 * they first agreed stays on file.
 */
export function consentPatch(channel: MessageChannel, optIn: boolean, source: string, now: Date) {
  if (channel === "SMS") {
    return optIn ? { optInSmsMarketing: true, smsConsentAt: now, smsConsentSource: source } : { optInSmsMarketing: false };
  }
  return optIn ? { optInEmailMarketing: true, emailConsentAt: now, emailConsentSource: source } : { optInEmailMarketing: false };
}

/** The last ten digits of a phone number however it was typed, or "" when there are fewer than ten. */
export function phoneKey(phone: string | null | undefined): string {
  const d = (phone ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

export function emailKey(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

type Contact = { id: string; email: string | null; phone: string | null };

/**
 * Every record that shares the address of one of the chosen people on this channel.
 * A person on file twice (a guest who later joined, a member at both clubs) has to come
 * off on every record, or the other one would still be messaged.
 */
export function sameAddressIds(chosen: Contact[], everyone: Contact[], channel: MessageChannel): string[] {
  const key = (c: Contact) => (channel === "EMAIL" ? emailKey(c.email) : phoneKey(c.phone));
  const keys = new Set(chosen.map(key).filter(Boolean));
  const ids = new Set(chosen.map((c) => c.id));
  for (const c of everyone) if (keys.has(key(c))) ids.add(c.id);
  return [...ids];
}

type AuditRow = {
  after?: unknown;
  metadata?: unknown;
  actorName?: string | null;
};

/**
 * How someone came off a channel, from the audit entry that recorded it. Null when the
 * entry is about something else.
 */
export function removalReason(channel: MessageChannel, row: AuditRow): string | null {
  const after = (row.after && typeof row.after === "object" ? row.after : {}) as Record<string, unknown>;
  if (after[OPT_IN_FIELD[channel]] !== false) return null;
  const meta = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
  if (meta.via === "message-list") return row.actorName ? `Removed by ${row.actorName}` : "Removed by staff";
  if (meta.via === "email-link") return "Unsubscribed from an email";
  if (meta.source === "quo_inbound_optout") return "Replied STOP";
  return row.actorName ? `Turned off by ${row.actorName}` : "Opted out";
}
