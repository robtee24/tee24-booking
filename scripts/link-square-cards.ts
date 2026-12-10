/**
 * Link the cards Square already holds to the card rows imported from GymDesk.
 *
 *   npx tsx --env-file=.env.local scripts/link-square-cards.ts                 dry run: totals + files to review
 *   npx tsx --env-file=.env.local scripts/link-square-cards.ts --details       dry run, also list every exception by name
 *   npx tsx --env-file=.env.local scripts/link-square-cards.ts --write --plan <plan.json>
 *                                                                              store the links from a reviewed plan
 *   npx tsx --env-file=.env.local scripts/link-square-cards.ts --undo <undo.json>
 *                                                                              take back one --write run
 *
 * Options: --out <dir>          where the files go (default ~/Tee24-backups/square-card-link-<timestamp>)
 *          --no-files           dry run without writing review files
 *          --switch-defaults    with --write: for active members whose default card cannot be
 *                               charged, make a card linked in this run their default
 *
 * A dry run reads Square and the database and changes neither. --write stores
 * which Square card backs each card row; it never charges anything. It needs the
 * migration 20261210200000_square_card_accounts to be deployed first.
 */
import fs from "node:fs";
import path from "node:path";
import { getPrisma } from "@/lib/db";
import { summarizeCardLinks, type CardLinkOutcome } from "@/lib/square-card-match";
import { applyCardLinkPlan, buildCardLinkPlan, undoCardLinks, type CardLinkPlan, type CardLinkReportRow, type CardLinkUndo } from "@/services/square-card-link.service";

const args = process.argv.slice(2);
const flag = (k: string) => args.includes(k);
const value = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};

const LABEL: Record<CardLinkOutcome, string> = {
  LINK_HOME: "link — in this location's Square account",
  LINK_OTHER: "link — only in another location's Square account (backup)",
  NOT_FOUND: "not in Square — member must add the card again",
  OTHER_PERSON: "in Square under a different person — needs a look",
  AMBIGUOUS: "unclear — needs a look",
  TAKEN: "same Square card as another card row — left as it is",
};
const ORDER: CardLinkOutcome[] = ["LINK_HOME", "LINK_OTHER", "NOT_FOUND", "OTHER_PERSON", "AMBIGUOUS", "TAKEN"];
const isLink = (r: CardLinkReportRow) => r.outcome === "LINK_HOME" || r.outcome === "LINK_OTHER";

function printPlan(plan: CardLinkPlan, details: boolean) {
  console.log("Square accounts read:");
  for (const a of plan.accounts) console.log(`   ${a.slug}: "${a.merchantName}" (${a.env}, account ${a.merchantId}) — ${a.cards} cards on file, ${a.customers} customers`);

  for (const a of [...new Set(plan.rows.map((r) => r.locationSlug))].sort()) {
    const rows = plan.rows.filter((r) => r.locationSlug === a);
    const s = summarizeCardLinks(rows);
    console.log(`\n=== ${a}: ${s.total} cards on file with no Square token`);
    for (const o of ORDER) {
      if (!s[o] && o !== "LINK_HOME") continue;
      const extra = o === "LINK_HOME" && s.alsoInOtherAccount ? `   (${s.alsoInOtherAccount} of these also exist in another account; the home account is used)` : "";
      console.log(`   ${String(s[o]).padStart(4)}  ${LABEL[o]}${extra}`);
    }
    console.log(`   linked on the strength of: email ${s.byMatch.email}, phone ${s.byMatch.phone}, customer name ${s.byMatch.name}, name on the card ${s.byMatch.cardholder}  (always with the same last 4 and expiry)`);

    // What it means per member: will their default card be chargeable afterwards?
    const byMember = new Map<string, CardLinkReportRow[]>();
    for (const r of rows) byMember.set(r.memberId, [...(byMember.get(r.memberId) ?? []), r]);
    let active = 0, activeDefaultOk = 0, activeOtherCardOk = 0, activeNone = 0;
    for (const list of byMember.values()) {
      if (list[0].memberStatus !== "ACTIVE") continue;
      active++;
      const def = list.find((r) => r.isDefault) ?? list[0];
      if (isLink(def)) activeDefaultOk++;
      else if (list.some(isLink)) activeOtherCardOk++;
      else activeNone++;
    }
    console.log(`   ACTIVE members with such cards: ${active} — default card linked for ${activeDefaultOk}, another of their cards linked for ${activeOtherCardOk}, none for ${activeNone}`);
  }

  if (details) {
    console.log("\nExceptions (everything that is not a plain link in the home account):");
    for (const r of plan.rows.filter((r) => r.outcome !== "LINK_HOME").sort((x, y) => x.locationSlug.localeCompare(y.locationSlug) || ORDER.indexOf(x.outcome) - ORDER.indexOf(y.outcome) || x.memberName.localeCompare(y.memberName))) {
      console.log(`   [${r.locationSlug}] ${r.memberName} (${r.memberStatus}) ${r.brand ?? "card"} ••${r.last4 ?? "?"} ${r.expMonth ?? "?"}/${r.expYear ?? "?"}${r.isDefault ? " default" : ""} — ${LABEL[r.outcome]}${r.accountSlug ? ` [${r.accountSlug}]` : ""}${r.note ? ` (${r.note})` : ""}`);
    }
  }
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function writeFiles(dir: string, plan: CardLinkPlan) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan, null, 1), { mode: 0o600 });
  const head = ["location", "member", "member status", "card", "last 4", "expiry", "default card", "result", "Square account", "matched by", "also in another account", "note", "member id", "card row id", "square card id"];
  const lines = plan.rows
    .slice()
    .sort((x, y) => x.locationSlug.localeCompare(y.locationSlug) || ORDER.indexOf(x.outcome) - ORDER.indexOf(y.outcome) || x.memberName.localeCompare(y.memberName))
    .map((r) => [r.locationSlug, r.memberName, r.memberStatus, r.brand, r.last4, r.expMonth && r.expYear ? `${r.expMonth}/${r.expYear}` : "", r.isDefault ? "yes" : "", LABEL[r.outcome], r.accountSlug, (r.matchedBy ?? []).join(" + "), r.alsoInOtherAccount ? "yes" : "", r.note, r.memberId, r.paymentMethodId, r.squareCardId].map(csvCell).join(","));
  fs.writeFileSync(path.join(dir, "review.csv"), [head.join(","), ...lines].join("\n") + "\n", { mode: 0o600 });
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = value("--out") ?? path.join(process.env.HOME ?? ".", `Tee24-backups/square-card-link-${stamp}`);

  if (value("--undo")) {
    const undo = JSON.parse(fs.readFileSync(value("--undo")!, "utf8")) as CardLinkUndo;
    const r = await undoCardLinks(undo);
    console.log(`undone: ${r.paymentMethods} card rows unlinked, ${r.defaults} default cards put back, ${r.members} member customer ids cleared, ${r.locations} location account ids cleared`);
    return;
  }

  if (flag("--write")) {
    const planFile = value("--plan");
    if (!planFile) throw new Error("--write needs --plan <plan.json> from a dry run you have reviewed");
    const plan = JSON.parse(fs.readFileSync(planFile, "utf8")) as CardLinkPlan;
    const result = await applyCardLinkPlan(plan, { switchDefaults: flag("--switch-defaults") });
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(outDir, "undo.json"), JSON.stringify(result.undo, null, 1), { mode: 0o600 });
    console.log(`linked ${result.linked} cards; skipped ${result.skipped.length}`);
    if (flag("--switch-defaults")) console.log(`default card moved to a linked card for ${result.defaultsSwitched} active members`);
    const why = new Map<string, number>();
    for (const s of result.skipped) why.set(s.why, (why.get(s.why) ?? 0) + 1);
    for (const [k, n] of why) console.log(`   ${n} skipped: ${k}`);
    console.log(`undo file: ${path.join(outDir, "undo.json")}`);
    return;
  }

  const plan = await buildCardLinkPlan();
  printPlan(plan, flag("--details"));
  if (flag("--no-files")) console.log("\ndry run — nothing changed, no files written");
  else {
    writeFiles(outDir, plan);
    console.log(`\ndry run — nothing changed. Review: ${path.join(outDir, "review.csv")}`);
    console.log(`To store these links: npx tsx --env-file=.env.local scripts/link-square-cards.ts --write --plan ${path.join(outDir, "plan.json")}`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => getPrisma().$disconnect());
