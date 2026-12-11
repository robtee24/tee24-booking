import { Card } from "@/components/ui";
import { BillingDayView } from "@/components/admin/billing/today/BillingDayView";
import { getBillingDay, type BillingDay } from "@/services/billing-day.service";
import { safe, type ViewProps } from "./shared";

/** One day across every location: the same page as each location's Billing → Today. */
export async function TodayView({ locations, now, day, isToday }: ViewProps & { day: string; isToday: boolean }) {
  const data = await safe("billing day", () => getBillingDay({ locationIds: locations.map((l) => l.id), day, isToday, now }), null as BillingDay | null);
  if (!data) {
    return (
      <Card>
        <p className="text-apple-sm text-apple-text-secondary">The day&apos;s figures could not be loaded just now. Refresh the page to try again.</p>
      </Card>
    );
  }
  return <BillingDayView data={data} isToday={isToday} />;
}
