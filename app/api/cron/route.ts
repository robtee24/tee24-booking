/**
 * Single cron entrypoint. External scheduler hits with `?job=<name>`.
 *
 * Authenticated via x-tee24-cron-secret header (CRON_SECRET env).
 *
 * Available jobs:
 *  - apply-cancellations         : transition CANCEL_SCHEDULED -> CANCELLED past due
 *  - apply-freezes              : transition freeze schedules
 *  - score-churn                 : recompute ChurnRiskScore for all members
 *  - usage-tier                  : nightly cohort percentile snapshots
 *  - automation-tick             : run due automation steps, inactivity triggers, scheduled messages;
 *                                  also the bay kiosk's texts to a previous group that were held for 9 AM
 *  - expire-documents            : flip expired signed docs
 *  - build-referral-batch        : build monthly referral payout batch
 *  - reconcile-access            : nightly Kisi access state reconciliation
 *  - sync-kisi-events            : poll Kisi unlock history → check-ins (Visit rows), then visit-quota pass and
 *                                  extra-visit charges (plans that bill each visit beyond the allowance)
 *  - enforce-visit-quota         : limited plans — "last visit used" notice; in enforce mode also Kisi group on/off;
 *                                  extra-visit charges again (covers check-ins that don't come from Kisi);
 *                                  also opens the door for day passes bought ahead whose day has started
 *  - sync-kisi-doors             : refresh door status/placement from Kisi
 *  - generate-invoices           : daily at 6:00 AM Eastern — recurring invoices + auto-charge default cards.
 *                                  The cron fires at 10:00 and 11:00 UTC; only the one that is 6 o'clock
 *                                  at the club does anything (lib/billing-clock.ts)
 *  - retry-failed-payments       : hourly — dunning retries (never before the billing hour), late fees, mark overdue
 *  - settle-refunds              : every 15 min — ask Square where each pending card refund stands and record it
 *                                  (read only in Square; without it a refund never counts as money sent back)
 *  - upcoming-payment-reminders  : daily — payment.upcoming (3 days ahead) + card expiry notices
 *  - league-deadlines            : every 15 min — reveal + finalize league weeks whose Sunday deadline passed,
 *                                  then send "week open" / "results in" texts that haven't gone out
 *  - swing-retention             : nightly — drop swing clips after 7 days and rendered videos after 90 idle days
 *  - swinglab-health             : every 10 min — probe the swing analyzer, alert the admin inbox on down/up
 */
import { NextRequest, NextResponse } from "next/server";
import { applyScheduledCancellations, applyScheduledFreezeTransitions } from "@/services/membership.service";
import { expireLapsedOneOffSubscriptions, generateDueInvoices, openStartedPasses } from "@/services/recurring-billing.service";
import { retryFailedPayments, sendUpcomingPaymentReminders } from "@/services/dunning.service";
import { settlePendingRefunds } from "@/services/refund-settle.service";
import { computeUsageTierSnapshots } from "@/services/usage-tier.service";
import { scoreAllMembers } from "@/services/churn-risk.service";
import { runAutomationTick } from "@/services/automation.service";
import { sendDueScheduledMessages } from "@/services/marketing.service";
import { expireOldDocumentSignings } from "@/services/document.service";
import { buildMonthlyPayoutBatch } from "@/services/referral.service";
import { reconcileAllMemberAccess } from "@/services/reconciliation.service";
import { syncDoorsFromKisi, syncKisiUnlockEvents } from "@/services/door.service";
import { isMigrationFrozen, MIGRATION_FREEZE_SKIP } from "@/lib/migration-freeze";
import { BILLING_TIME_LABEL, isBillingHour } from "@/lib/billing-clock";
import { runLeagueDeadlines } from "@/services/league.service";
import { runLeagueNotifications } from "@/services/league-notify.service";
import { checkSwinglabHealth, runSwingRetention } from "@/services/mobile-swing.service";
import { enforceVisitQuotas } from "@/services/visit-quota.service";
import { chargeExtraVisits } from "@/services/extra-visit.service";
import { sendDueBayCheckTexts } from "@/services/bay-check.service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV !== "production";
  const header = req.headers.get("x-tee24-cron-secret");
  const bearer = req.headers.get("authorization");
  if (header === secret) return true;
  if (bearer?.startsWith("Bearer ") && bearer.slice(7) === secret) return true; // Vercel Cron
  return false;
}

/** Vercel Cron invokes with GET + `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}

async function run(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const job = req.nextUrl.searchParams.get("job");
  try {
    switch (job) {
      case "apply-cancellations": {
        const n = await applyScheduledCancellations();
        return NextResponse.json({ ok: true, applied: n });
      }
      case "apply-freezes": {
        const r = await applyScheduledFreezeTransitions();
        return NextResponse.json({ ok: true, ...r });
      }
      case "score-churn": {
        const n = await scoreAllMembers();
        return NextResponse.json({ ok: true, scored: n });
      }
      case "usage-tier": {
        const r = await computeUsageTierSnapshots();
        return NextResponse.json({ ok: true, ...r });
      }
      case "automation-tick": {
        // Due automation steps (+ hourly inactivity triggers) and scheduled bulk messages.
        const [tick, scheduled] = await Promise.all([runAutomationTick(), sendDueScheduledMessages()]);
        // Same tick: texts to the group that had a bay before, held overnight (services/bay-check.service.ts).
        const bayCheckTexts = await sendDueBayCheckTexts().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
        return NextResponse.json({ ok: true, ...tick, scheduledMessagesSent: scheduled, bayCheckTexts });
      }
      case "expire-documents": {
        const n = await expireOldDocumentSignings();
        return NextResponse.json({ ok: true, expired: n });
      }
      case "build-referral-batch": {
        if (!process.env.PAYPAL_CLIENT_ID || !process.env.PAYPAL_CLIENT_SECRET) {
          return NextResponse.json({ ok: true, skipped: "PayPal not configured" });
        }
        const r = await buildMonthlyPayoutBatch({});
        return NextResponse.json({ ok: true, batches: r });
      }
      case "reconcile-access": {
        if (isMigrationFrozen()) return NextResponse.json({ ok: true, skipped: MIGRATION_FREEZE_SKIP });
        if (!process.env.KISI_API_KEY) return NextResponse.json({ ok: true, skipped: "Kisi not configured" });
        const r = await reconcileAllMemberAccess();
        return NextResponse.json({ ok: true, ...r });
      }
      case "sync-kisi-events": {
        if (!process.env.KISI_API_KEY) return NextResponse.json({ ok: true, skipped: "Kisi not configured" });
        const r = await syncKisiUnlockEvents();
        const quota = await enforceVisitQuotas().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
        const extraVisits = await chargeExtraVisits().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
        return NextResponse.json({ ok: true, ...r, visitQuota: quota, extraVisits });
      }
      case "enforce-visit-quota": {
        const r = await enforceVisitQuotas();
        // Same half-hourly tick: day passes bought ahead for a reservation open the door once their day starts.
        const passes = await openStartedPasses().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
        const extraVisits = await chargeExtraVisits().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
        return NextResponse.json({ ok: true, ...r, startedPasses: passes, extraVisits });
      }
      case "sync-kisi-doors": {
        if (!process.env.KISI_API_KEY) return NextResponse.json({ ok: true, skipped: "Kisi not configured" });
        const r = await syncDoorsFromKisi();
        return NextResponse.json({ ok: true, ...r });
      }
      case "generate-invoices": {
        if (isMigrationFrozen()) return NextResponse.json({ ok: true, skipped: MIGRATION_FREEZE_SKIP });
        // Fired at two UTC hours so that one of them is the billing hour whatever the season.
        if (!isBillingHour(new Date())) return NextResponse.json({ ok: true, skipped: `Billing runs at ${BILLING_TIME_LABEL}` });
        const lapsed = await expireLapsedOneOffSubscriptions();
        const r = await generateDueInvoices();
        return NextResponse.json({ ok: true, ...r, lapsedOneOff: lapsed.expired });
      }
      case "retry-failed-payments": {
        if (isMigrationFrozen()) return NextResponse.json({ ok: true, skipped: MIGRATION_FREEZE_SKIP });
        const r = await retryFailedPayments();
        return NextResponse.json({ ok: true, ...r });
      }
      case "settle-refunds": {
        const r = await settlePendingRefunds();
        return NextResponse.json({ ok: true, ...r });
      }
      case "upcoming-payment-reminders": {
        if (isMigrationFrozen()) return NextResponse.json({ ok: true, skipped: MIGRATION_FREEZE_SKIP });
        const r = await sendUpcomingPaymentReminders();
        return NextResponse.json({ ok: true, ...r });
      }
      case "league-deadlines": {
        const r = await runLeagueDeadlines();
        const n = await runLeagueNotifications();
        return NextResponse.json({ ok: true, ...r, ...n });
      }
      case "swing-retention": {
        const r = await runSwingRetention();
        return NextResponse.json({ ok: true, ...r });
      }
      case "swinglab-health": {
        const r = await checkSwinglabHealth();
        return NextResponse.json({ ok: true, ...r });
      }
      default:
        return NextResponse.json({ error: `Unknown job '${job}'` }, { status: 400 });
    }
  } catch (e: unknown) {
    console.error("[cron] job failed", job, e);
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
