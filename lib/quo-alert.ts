/**
 * Quo sells texts on prepaid credits. When they run out, Quo refuses every text with a 402 —
 * sign-in codes, reminders and staff texts alike — and nothing told anyone. This raises one
 * alert in the admin notifications inbox and emails the owners (email does not depend on Quo),
 * then stays quiet for a few hours so a burst of refused texts makes one alert, not hundreds.
 */
import { getPrisma } from "@/lib/db";
import { adminNotify } from "@/lib/admin-notify";
import { keepAlive } from "@/lib/background";
import { sendEmail } from "@/lib/sendEmail";

export const QUO_CREDITS_TAG = "quo-out-of-credits";
const QUIET_MS = 3 * 60 * 60 * 1000;

const TITLE = "Texts are not sending: Quo is out of credits";
const BODY =
  "Quo refused a text because the account has no prepaid credits left. Until credits are added, no texts go out — " +
  "that includes the sign-in codes people need to book or log in, booking reminders and anything staff send. " +
  "Add credits in Quo (Settings → Billing) and turn on auto-recharge so it does not happen again. " +
  "Texts refused in the meantime are not re-sent automatically, except a mass text still in the queue.";

// Per server instance: skips the database check for the rest of a burst.
let lastRaisedAt = 0;

/** Safe to call without awaiting, and never throws. */
export function reportQuoOutOfCredits(): Promise<void> {
  return keepAlive(raise());
}

async function raise(): Promise<void> {
  const now = Date.now();
  if (now - lastRaisedAt < QUIET_MS) return;
  lastRaisedAt = now;
  try {
    const prisma = getPrisma();
    const recent = await prisma.adminNotification.findFirst({
      where: { kind: "integration.alert", createdAt: { gte: new Date(now - QUIET_MS) }, data: { path: ["tag"], equals: QUO_CREDITS_TAG } },
      select: { id: true },
    });
    if (recent) return;
    await adminNotify({ kind: "integration.alert", severity: "ERROR", title: TITLE, body: BODY, link: "/admin/notifications", data: { tag: QUO_CREDITS_TAG } });
    const owners = await prisma.admin.findMany({ where: { role: "ROOT", email: { not: null }, inviteStatus: "ACTIVE" }, select: { email: true } });
    for (const o of owners) {
      if (!o.email) continue;
      await sendEmail({ to: o.email, subject: TITLE, html: `<p>${BODY}</p>`, ledger: false }).catch(() => undefined);
    }
  } catch (err) {
    lastRaisedAt = 0; // could not record it; let the next refusal try again
    console.error("[quo-alert] failed to raise the out-of-credits alert", err);
  }
}
