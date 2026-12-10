import Link from "next/link";
import { Money } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { formatRenewalDay, groupRenewalsByDay, type UpcomingRenewal } from "@/services/upcoming-renewals.service";

/**
 * Every membership payment still to come this month, day by day.
 * These have no invoice yet, so each row opens the member rather than an invoice.
 */
export function UpcomingRenewals({
  slug,
  rows,
  totalCents,
  today,
  lastDay,
  currency = "USD",
  migrationFrozen,
  filtered = false,
}: {
  slug: string;
  rows: UpcomingRenewal[];
  totalCents: number;
  /** Today, YYYY-MM-DD, by the location's calendar. */
  today: string;
  /** Last day of the month, YYYY-MM-DD. */
  lastDay: string;
  currency?: string;
  migrationFrozen: boolean;
  filtered?: boolean;
}) {
  const days = groupRenewalsByDay(rows);
  const through = formatRenewalDay(lastDay, { weekday: false });

  return (
    <section className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
        <div className="min-w-0">
          <h2 className="text-apple-lg font-semibold text-apple-text">Membership renewals through {through}</h2>
          <p className="text-apple-sm text-apple-text-secondary">
            {migrationFrozen
              ? "Memberships due to renew between today and the end of the month. GymDesk collects these; each one moves to Paid once its payment is brought into the console."
              : "Memberships due to renew between today and the end of the month. Each one is invoiced and charged to the card on file on its renewal date."}
          </p>
        </div>
        <div className="shrink-0 sm:text-right">
          <div className="text-apple-xl font-semibold text-apple-text">
            <Money cents={totalCents} currency={currency} />
          </div>
          <div className="text-apple-xs text-apple-text-tertiary">
            {rows.length} payment{rows.length === 1 ? "" : "s"}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-apple border border-apple-border bg-white">
        <table className="w-full text-apple-sm">
          <thead>
            <tr className="border-b border-apple-divider bg-apple-fill-secondary text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">
              <th className="px-4 py-3 text-left">Member</th>
              <th className="px-4 py-3 text-left">Membership</th>
              <th className="px-4 py-3 text-right">Amount</th>
            </tr>
          </thead>
          {days.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center text-apple-text-tertiary">
                  {filtered ? "No upcoming renewals match." : `No more membership renewals are due through ${through}.`}
                </td>
              </tr>
            </tbody>
          ) : (
            days.map((day) => (
              <tbody key={day.date}>
                <tr className="border-b border-apple-divider bg-apple-fill-secondary/60">
                  <th colSpan={2} scope="colgroup" className="px-4 py-2 text-left text-apple-sm font-semibold text-apple-text">
                    {formatRenewalDay(day.date)}
                    {day.date === today && <span className="ml-2 font-normal text-apple-text-secondary">Today</span>}
                    <span className="ml-2 font-normal text-apple-text-tertiary">
                      {day.rows.length} payment{day.rows.length === 1 ? "" : "s"}
                    </span>
                  </th>
                  <th className="px-4 py-2 text-right text-apple-sm font-semibold text-apple-text">
                    <Money cents={day.totalCents} currency={currency} />
                  </th>
                </tr>
                {day.rows.map((r) => (
                  <tr key={r.subscriptionId} className="border-b border-apple-divider last:border-b-0">
                    <td className="px-4 py-2.5">
                      <Link href={`${adminRoutes.loc.members.detail(slug, r.memberId)}/memberships`} className="font-medium text-apple-text hover:underline">
                        {r.memberName}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-apple-text-secondary">{r.planName}</td>
                    <td className="px-4 py-2.5 text-right">
                      <Money cents={r.amountCents} currency={currency} />
                    </td>
                  </tr>
                ))}
              </tbody>
            ))
          )}
        </table>
      </div>
    </section>
  );
}
