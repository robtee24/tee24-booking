// lib/background.ts
//
// Work the response does not have to wait for: writing the activity log,
// syncing door access, sending a notification, firing automations.
//
// On serverless, a function can be paused the instant its response has gone
// out. Anything still running then — a database write in particular — is
// frozen part-way, and a half-finished write keeps its transaction and its
// pooled connection open until that function instance happens to wake again.
//
// `keepAlive` tells the platform to keep the function running until the work
// has settled (Next's `after`, which uses the host's waitUntil). The response
// is still sent immediately; only the pause is held off.
import { after } from "next/server";

/**
 * Hold the serverless function open until `work` settles. Returns `work`
 * unchanged, so it can be awaited, chained, or left with `void` as before.
 */
export function keepAlive<T>(work: Promise<T>): Promise<T> {
  try {
    after(work.then(noop, noop));
  } catch {
    // Not inside a request (a script, a test, start-up code): nothing can pause us mid-way.
  }
  return work;
}

const noop = () => undefined;
