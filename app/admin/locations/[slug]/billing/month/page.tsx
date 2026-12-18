import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { monthLongLabel } from "@/lib/billing-month";
import { getBillingMonth } from "@/services/billing-month.service";
import { BillingMonthView } from "@/components/admin/billing/month/BillingMonthView";
import { MonthPicker } from "@/components/admin/billing/month/MonthPicker";

export const dynamic = "force-dynamic";

/** How far back the month picker goes. */
const MONTHS_BACK = 36;

export default async function BillingMonthPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const location = await getPrisma().location.findUnique({ where: { slug }, select: { id: true } });
  if (!location) return null;

  const data = await getBillingMonth({ locationId: location.id, month: sp.month });
  if (!data) return null;
  const { when } = data;

  const [y, m] = when.thisMonth.split("-").map(Number);
  const options = Array.from({ length: MONTHS_BACK }, (_, i) => {
    const value = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7);
    return { value, label: monthLongLabel(value) };
  });
  if (!options.some((o) => o.value === when.month)) options.push({ value: when.month, label: monthLongLabel(when.month) });

  return (
    <div className="space-y-6">
      <PageHeader
        title={when.isCurrent ? "This month" : monthLongLabel(when.month)}
        description={`${when.isCurrent ? `${monthLongLabel(when.month)} · ` : ""}What membership dues have brought in, what was not collected and what is still expected, day by day and for the month.`}
        actions={<MonthPicker month={when.month} thisMonth={when.thisMonth} prev={when.prev} next={when.next} basePath={adminRoutes.loc.billing.month(slug)} options={options} />}
      />
      <BillingMonthView data={data} />
    </div>
  );
}
