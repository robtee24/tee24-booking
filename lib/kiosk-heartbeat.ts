// lib/kiosk-heartbeat.ts
//
// "Last seen" bookkeeping for the bay kiosks (the online dot in the admin).
//
// Every kiosk polls /api/bay-app/status every 5–15 seconds, so this is the most
// frequent write in the app. It used to be sent without waiting for it. On
// serverless that is not safe: once the response has gone out the function can
// be paused mid-write, which left a transaction open in the database holding
// the kiosk's row. Every later check-in from that kiosk then queued behind it
// and used up the connection pool for unrelated requests (bookings, sign-in).
//
// So the write is now:
//  - waited for, so it is finished before the response goes out;
//  - one self-contained statement, so there is no transaction to leave open;
//  - skipped if the row is busy (SKIP LOCKED), so it can never queue;
//  - sent at most every 30 seconds per kiosk.
import { getPrisma } from "@/lib/db";

/** A kiosk counts as online if seen in the last 2 minutes (KIOSK_ONLINE_WINDOW_MS), so one write per 30s is plenty. */
export const KIOSK_HEARTBEAT_EVERY_MS = 30_000;

type Seen = {
  now: Date;
  appVersion: string | null;
  remoteNodeId: string | null;
  /**
   * The update the kiosk has downloaded but Windows will not let it install
   * (kiosk 1.5.3+): a version, or null for "none". Undefined when the kiosk
   * said nothing about it (older kiosks), which leaves the record as it is.
   */
  updateBlocked?: string | null;
};
type Recorded = { lastSeenAt: Date | null; appVersion: string | null; remoteNodeId: string | null; updateBlockedVersion?: string | null };

/** Reads the status poll's `ub` parameter: absent → undefined, empty → null (nothing blocked), else the version. */
export function parseUpdateBlocked(raw: string | null): string | null | undefined {
  if (raw === null) return undefined;
  return raw.trim().slice(0, 40) || null;
}

/** Whether this poll needs to be written down: it has been a while, or the kiosk reports something new. */
export function kioskHeartbeatDue(recorded: Recorded, seen: Seen): boolean {
  if (!recorded.lastSeenAt) return true;
  if (seen.now.getTime() - recorded.lastSeenAt.getTime() >= KIOSK_HEARTBEAT_EVERY_MS) return true;
  if (seen.appVersion && seen.appVersion !== recorded.appVersion) return true;
  if (seen.remoteNodeId && seen.remoteNodeId !== recorded.remoteNodeId) return true;
  if (seen.updateBlocked !== undefined && seen.updateBlocked !== (recorded.updateBlockedVersion ?? null)) return true;
  return false;
}

/**
 * Record that a kiosk was just seen. Returns false if the row was busy and the
 * write was skipped (the next poll will record it). Never waits on a lock.
 */
export async function recordKioskHeartbeat(deviceId: string, seen: Seen): Promise<boolean> {
  // Times are stored as UTC wall-clock time (as Prisma does), whatever the session's time zone.
  // The blocked update: left alone unless the kiosk reported on it; its time is when that
  // version was first reported blocked. (SET reads the row's old values throughout.)
  const reported = seen.updateBlocked !== undefined;
  const blocked = seen.updateBlocked ?? null;
  const updated = await getPrisma().$executeRaw`
    UPDATE "BayAppRegistration"
       SET "lastSeenAt" = (${seen.now}::timestamptz AT TIME ZONE 'UTC'),
           "appVersion" = COALESCE(${seen.appVersion}, "appVersion"),
           "remoteNodeId" = COALESCE(${seen.remoteNodeId}, "remoteNodeId"),
           "updateBlockedVersion" = CASE WHEN ${reported}::boolean THEN ${blocked}::text ELSE "updateBlockedVersion" END,
           "updateBlockedAt" = CASE
             WHEN NOT ${reported}::boolean THEN "updateBlockedAt"
             WHEN ${blocked}::text IS NULL THEN NULL
             WHEN "updateBlockedVersion" IS NOT DISTINCT FROM ${blocked}::text THEN COALESCE("updateBlockedAt", (${seen.now}::timestamptz AT TIME ZONE 'UTC'))
             ELSE (${seen.now}::timestamptz AT TIME ZONE 'UTC')
           END,
           "updatedAt" = (${seen.now}::timestamptz AT TIME ZONE 'UTC')
     WHERE "id" IN (SELECT "id" FROM "BayAppRegistration" WHERE "deviceId" = ${deviceId} FOR UPDATE SKIP LOCKED)`;
  return updated > 0;
}
