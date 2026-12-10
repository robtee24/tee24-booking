#!/usr/bin/env node
/**
 * One-time clean-up: clear unpaid invoices on members who had already cancelled
 * before cancelling started clearing them automatically.
 *
 *   node scripts/clear-cancelled-member-invoices.mjs            # dry run: lists what would be cleared, changes nothing
 *   node scripts/clear-cancelled-member-invoices.mjs --apply    # clears them
 *
 * Uses DATABASE_URL (or DIRECT_URL) from the environment.
 *
 * What it clears: invoices that are SCHEDULED, PAST_DUE or FAILED on a member
 * whose status is CANCELLED and who has no membership still running.
 *
 * What it leaves alone, and lists separately:
 *   - cancelled members who still have a running membership (the status and the
 *     membership disagree, so a person should decide);
 *   - cancellation fees ("Early cancellation — …", "Cancellation fee — …"),
 *     which are charged for leaving.
 *
 * Cleared invoices are not deleted. Like a write-off in the console they become
 * CANCELLED with a note, and each one gets a "billing.write-off" audit entry.
 * Nothing is charged, refunded, emailed, or changed at the door.
 */
import { PrismaClient } from "@prisma/client";

const APPLY = process.argv.includes("--apply");
const REASON = "Member cancelled (one-time clean-up of invoices left open before cancellations cleared them)";

// Same open statuses and fee prefixes as services/billing.service.ts.
const OPEN_STATUSES = ["SCHEDULED", "PAST_DUE", "FAILED"];
const FEE_PREFIXES = ["Early cancellation — ", "Cancellation fee — "];
// Any membership that has not fully ended. A cancellation still waiting for its end
// date counts too: this script only touches members who are completely gone.
const LIVE_SUBSCRIPTION_STATUSES = ["ACTIVE", "FROZEN", "FREEZE_SCHEDULED", "COMP", "PENDING", "CANCEL_SCHEDULED"];

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const prisma = new PrismaClient({ datasources: { db: { url } } });
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const isFee = (inv) => FEE_PREFIXES.some((p) => (inv.description ?? "").startsWith(p));

async function main() {
  let host = "unknown";
  try {
    host = new URL(url).host;
  } catch {
    /* leave as unknown */
  }
  console.log(`Database: ${host}`);
  console.log(APPLY ? "Mode: APPLY (invoices will be cleared)\n" : "Mode: dry run (nothing will be changed; pass --apply to clear)\n");

  const invoices = await prisma.invoice.findMany({
    where: { status: { in: OPEN_STATUSES }, member: { status: "CANCELLED" } },
    orderBy: [{ memberId: "asc" }, { dueDate: "asc" }],
    select: {
      id: true,
      number: true,
      status: true,
      totalCents: true,
      dueDate: true,
      description: true,
      adminNotes: true,
      organizationId: true,
      member: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          location: { select: { name: true } },
          membershipSubscriptions: { where: { status: { in: LIVE_SUBSCRIPTION_STATUSES } }, select: { id: true } },
          // memberships they pay for on someone else's behalf (family)
          billedSubscriptions: { where: { status: { in: LIVE_SUBSCRIPTION_STATUSES } }, select: { id: true } },
        },
      },
    },
  });

  const toClear = [];
  const skippedLive = [];
  const skippedFees = [];
  for (const inv of invoices) {
    if (inv.member.membershipSubscriptions.length > 0 || inv.member.billedSubscriptions.length > 0) skippedLive.push(inv);
    else if (isFee(inv)) skippedFees.push(inv);
    else toClear.push(inv);
  }

  const line = (inv) =>
    `  #${inv.number}  ${money(inv.totalCents).padStart(9)}  ${inv.status.padEnd(9)}  due ${inv.dueDate.toISOString().slice(0, 10)}  ${inv.member.firstName} ${inv.member.lastName} (${inv.member.location?.name ?? "?"})  ${inv.description ?? ""}`;
  const summary = (list) => `${list.length} invoice${list.length === 1 ? "" : "s"}, ${money(list.reduce((s, i) => s + i.totalCents, 0))}, ${new Set(list.map((i) => i.member.id)).size} member(s)`;

  console.log(`${APPLY ? "Clearing" : "Would clear"}: ${summary(toClear)}`);
  toClear.forEach((inv) => console.log(line(inv)));
  if (skippedLive.length) {
    console.log(`\nLeft alone, member is marked cancelled but still has a running membership: ${summary(skippedLive)}`);
    skippedLive.forEach((inv) => console.log(line(inv)));
  }
  if (skippedFees.length) {
    console.log(`\nLeft alone, cancellation fees: ${summary(skippedFees)}`);
    skippedFees.forEach((inv) => console.log(line(inv)));
  }

  if (!APPLY) {
    console.log("\nDry run only. Nothing was changed.");
    return;
  }

  let cleared = 0;
  for (const inv of toClear) {
    // Re-check the status inside the update so an invoice paid or cleared since the list was read is not touched.
    const done = await prisma.$transaction(async (tx) => {
      const res = await tx.invoice.updateMany({
        where: { id: inv.id, status: inv.status },
        data: { status: "CANCELLED", nextRetryAt: null, adminNotes: [inv.adminNotes, `Written off: ${REASON}`].filter(Boolean).join("\n") },
      });
      if (res.count !== 1) return false;
      await tx.auditLog.create({
        data: {
          organizationId: inv.organizationId ?? undefined,
          action: "billing.write-off",
          entityType: "Invoice",
          entityId: inv.id,
          before: { status: inv.status },
          after: { status: "CANCELLED" },
          metadata: { reason: REASON, script: "clear-cancelled-member-invoices" },
        },
      });
      return true;
    });
    if (done) cleared++;
    else console.log(`  skipped #${inv.number}: it changed while this was running`);
  }
  console.log(`\nCleared ${cleared} of ${toClear.length} invoices.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
