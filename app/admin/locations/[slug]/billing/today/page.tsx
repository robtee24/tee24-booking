import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { clockLabel, dayLongLabel, resolveDay } from "@/lib/billing-day";
import { getBillingDay } from "@/services/billing-day.service";
import { BillingDayView } from "@/components/admin/billing/today/BillingDayView";
import { DayPicker } from "@/components/admin/billing/today/DayPicker";
import { LiveRefresh } from "@/components/admin/billing/today/LiveRefresh";

export const dynamic = "force-dynamic";

export default async function BillingTodayPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const location = await getPrisma().location.findUnique({ where: { slug }, select: { id: true, timezone: true } });
  if (!location) return null;

  const now = new Date();
  const when = resolveDay(sp.date, now, location.timezone);
  const data = await getBillingDay({ locationIds: [location.id], day: when.day, isToday: when.isToday, now });

  return (
    <div className="space-y-6">
      <PageHeader
        title={when.isToday ? "Today" : dayLongLabel(when.day)}
        description={when.isToday ? `${dayLongLabel(when.day)} · billing, failed payments, new memberships and cancellations as they happen.` : "Billing, failed payments, new memberships and cancellations for the day."}
        meta={when.isToday ? <LiveRefresh live updatedLabel={clockLabel(now, location.timezone)} /> : undefined}
        actions={<DayPicker day={when.day} today={when.today} prev={when.prev} next={when.next} basePath={adminRoutes.loc.billing.today(slug)} />}
      />
      <BillingDayView data={data} isToday={when.isToday} />
    </div>
  );
}
