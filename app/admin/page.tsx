import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, PageHeader } from "@/components/ui";
import { getAccessibleLocationIds } from "@/lib/access";
import { getActorContext } from "@/lib/actor";
import { adminRoutes } from "@/lib/admin/routes";
import { can } from "@/lib/permissions";
import { DateRangeSelect, parseRange } from "@/components/admin/staff/DateRangeSelect";
import { getOrgLocations, type OrgLocation } from "@/services/org-analytics.service";
import { SummaryView } from "./_overview/SummaryView";
import { FinancialView } from "./_overview/FinancialView";
import { MembersView } from "./_overview/MembersView";
import { UsageView } from "./_overview/UsageView";
import { ForecastView } from "./_overview/ForecastView";
import { TodayView } from "./_overview/TodayView";
import { DayPicker } from "@/components/admin/billing/today/DayPicker";
import { LiveRefresh } from "@/components/admin/billing/today/LiveRefresh";
import { DEFAULT_DAY_TZ, clockLabel, dayLongLabel, resolveDay } from "@/lib/billing-day";
import { safe } from "./_overview/shared";

export const dynamic = "force-dynamic";

const VIEWS = [
  { key: "summary", label: "Summary", description: "The whole business at a glance" },
  { key: "today", label: "Today", description: "Billing, failed payments, new memberships and cancellations for the day" },
  { key: "financial", label: "Financial", description: "Revenue, recurring dues, refunds and what is owed" },
  { key: "members", label: "Members", description: "Who needs attention, growth, and how long members stay" },
  { key: "usage", label: "Visits and bays", description: "How busy the clubs are, and when" },
  { key: "forecast", label: "Forecast", description: "What the coming months and years are likely to bring" },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

export default async function AdminHomePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  // The surveys lived here for an evening (15 Dec 2026); links from then go to their page under Notifications.
  if (sp.view === "survey") redirect(sp.focus ? adminRoutes.survey(sp.focus) : adminRoutes.surveys());
  const [locationIds, actor] = await Promise.all([getAccessibleLocationIds(), getActorContext()]);
  const locations = await safe("locations", () => getOrgLocations(locationIds), [] as OrgLocation[]);
  const now = new Date();

  const view: ViewKey = VIEWS.find((v) => v.key === sp.view)?.key ?? "summary";
  const range = parseRange(sp.range, "mtd");
  // The summary is the old overview and stays open to every admin. The detailed breakdowns replace the old
  // Franchise page and keep its rule: full admins, or staff who have been given "franchise.view".
  const detailed = can(actor, "franchise.view", {}) || locationIds.some((id) => can(actor, "franchise.view", { locationId: id }));
  const viewHref = (key: string) => (key === "summary" ? adminRoutes.home() : `${adminRoutes.home()}?view=${key}`);
  const current = VIEWS.find((v) => v.key === view)!;
  const props = { locations, now };
  // The day picker follows the first location's clock (HQ); each location's day still runs on its own.
  const dayZone = locations[0]?.timezone ?? DEFAULT_DAY_TZ;
  const when = resolveDay(sp.date, now, dayZone);
  const showDay = view === "today" && locations.length > 0 && detailed;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description={`${showDay ? `${dayLongLabel(when.day)} · ` : ""}${current.description} · ${locations.length} location${locations.length === 1 ? "" : "s"}`}
        meta={showDay && when.isToday ? <LiveRefresh live updatedLabel={clockLabel(now, dayZone)} /> : undefined}
        actions={
          view === "summary" ? <DateRangeSelect value={range} basePath={adminRoutes.home()} />
            : showDay ? <DayPicker day={when.day} today={when.today} prev={when.prev} next={when.next} basePath={adminRoutes.home()} params={{ view: "today" }} />
            : undefined
        }
      />

      <nav className="flex flex-wrap items-center gap-1 border-b border-apple-divider" aria-label="Overview views">
        {VIEWS.map((v) => (
          <Link
            key={v.key}
            href={viewHref(v.key)}
            aria-current={v.key === view ? "page" : undefined}
            className={[
              "relative inline-flex items-center px-3 py-2.5 text-apple-sm font-medium transition-colors rounded-t-apple-sm",
              "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30",
              v.key === view
                ? "text-apple-text after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:bg-apple-blue after:content-['']"
                : "text-apple-text-secondary hover:text-apple-text",
            ].join(" ")}
          >
            {v.label}
          </Link>
        ))}
      </nav>

      {locations.length === 0 ? (
        <Card><p className="text-apple-sm text-apple-text-secondary">You don&apos;t have access to any location yet.</p></Card>
      ) : view !== "summary" && !detailed ? (
        <Card>
          <p className="text-apple-sm text-apple-text-secondary">You don&apos;t have permission to view these reports. Ask a full admin to give you access to organization reports.</p>
          <Link href={adminRoutes.home()} className="mt-3 inline-block text-apple-sm font-medium text-apple-blue hover:underline">← Back to the summary</Link>
        </Card>
      ) : view === "today" ? (
        <TodayView {...props} day={when.day} isToday={when.isToday} />
      ) : view === "financial" ? (
        <FinancialView {...props} />
      ) : view === "members" ? (
        <MembersView {...props} />
      ) : view === "usage" ? (
        <UsageView {...props} />
      ) : view === "forecast" ? (
        <ForecastView {...props} />
      ) : (
        <SummaryView {...props} range={range} viewHref={viewHref} />
      )}
    </div>
  );
}
