import Link from "next/link";
import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { KpiCard } from "@/components/ui/charts";
import { adminRoutes } from "@/lib/admin/routes";
import { getCardAccountBreakdown } from "@/services/card-accounts.service";
import { AccountBreakdownTable, MisplacedCardsTable } from "@/components/admin/billing/CardAccountTables";

export const dynamic = "force-dynamic";

/**
 * Billing → Card accounts: this location's cards on file, by the Square account
 * that holds them. The aim is one Square account per location; anything attached
 * to another location's account shows up here.
 */
export default async function CardAccountsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const location = await getPrisma().location.findUnique({ where: { slug }, select: { id: true, name: true } });
  if (!location) return null;

  const { own, rows, elsewhere, visiting, totals } = await getCardAccountBreakdown(location.id);
  const notChargeable = totals.cards - totals.chargeable;
  const accountsInUse = new Set(rows.filter((r) => r.merchantId).map((r) => r.merchantId)).size;

  let verdict: { tone: "ok" | "warn"; text: string };
  if (!own) verdict = { tone: "warn", text: `${location.name} has no Square account connected, so none of its cards can be in its own account.` };
  else if (totals.chargeable === 0) verdict = { tone: "ok", text: "No card here is linked to Square yet, so there is nothing attached to the wrong account." };
  else if (elsewhere.length === 0 && totals.inOwnAccount === totals.chargeable) verdict = { tone: "ok", text: `Every chargeable card (${totals.chargeable}) is in ${location.name}'s own Square account.` };
  else if (elsewhere.length === 0) verdict = { tone: "ok", text: `No card is attached to another location's Square account. ${totals.chargeable - totals.inOwnAccount} have no account recorded yet.` };
  else verdict = { tone: "warn", text: `${elsewhere.length} card${elsewhere.length === 1 ? " is" : "s are"} attached to a Square account other than ${location.name}'s. They are listed below.` };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Card accounts"
        description="Cards on file by the Square account that holds them. Each location should bill through one Square account: its own."
        actions={<Link href={adminRoutes.loc.billing.settings(slug)} className="text-apple-sm text-apple-blue hover:underline">Square connection →</Link>}
      />

      <div className={`rounded-apple border p-4 text-apple-sm ${verdict.tone === "ok" ? "border-apple-green/30 bg-apple-green/5" : "border-apple-orange/40 bg-apple-orange/5"}`}>
        <p className="font-medium text-apple-text">{verdict.text}</p>
        {own && (
          <p className="mt-1 text-apple-text-secondary">
            {location.name}&apos;s Square account{own.merchantName ? <> is named &ldquo;{own.merchantName}&rdquo; in Square</> : " is connected"}
            {own.merchantId ? <> (account {own.merchantId})</> : null}.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <KpiCard label="Cards on file" value={totals.cards} hint="expired cards left out" />
        <KpiCard label="In this location's account" value={totals.inOwnAccount} hint={totals.chargeable > 0 ? `${((totals.inOwnAccount / totals.chargeable) * 100).toFixed(1)}% of chargeable cards` : undefined} />
        <KpiCard label="In another account" value={elsewhere.length} hint={accountsInUse > 1 ? `${accountsInUse} Square accounts in use` : "one Square account in use"} />
        <KpiCard label="Not linked to Square" value={notChargeable} hint="records only — can't be charged" />
      </div>

      <section className="space-y-2">
        <h2 className="text-apple-lg font-semibold text-apple-text">By Square account</h2>
        <AccountBreakdownTable rows={rows} />
      </section>

      <section className="space-y-2">
        <div>
          <h2 className="text-apple-lg font-semibold text-apple-text">Cards attached to another account</h2>
          <p className="mt-0.5 text-apple-sm text-apple-text-secondary">
            {location.name} members whose card is stored somewhere else. A card in another location&apos;s account still charges, and the money lands in that account. To move one, add the card again on the member&apos;s profile and remove the old one.
          </p>
        </div>
        <MisplacedCardsTable rows={elsewhere} emptyTitle="None — no card is attached to another account" />
      </section>

      {visiting.length > 0 && (
        <section className="space-y-2">
          <div>
            <h2 className="text-apple-lg font-semibold text-apple-text">Other locations&apos; members in this account</h2>
            <p className="mt-0.5 text-apple-sm text-apple-text-secondary">Cards stored in {location.name}&apos;s Square account that belong to members of another location. Their charges land here.</p>
          </div>
          <MisplacedCardsTable rows={visiting} showMemberLocation emptyTitle="None" />
        </section>
      )}
    </div>
  );
}
