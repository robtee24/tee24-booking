import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import { DateRangeSelect, parseRange } from "@/components/admin/staff/DateRangeSelect";
import { DayPicker } from "@/components/admin/billing/today/DayPicker";
import { LiveRefresh } from "@/components/admin/billing/today/LiveRefresh";
import { DEFAULT_DAY_TZ, clockLabel, dayLongLabel, resolveDay } from "@/lib/billing-day";
import type { OrgLocation } from "@/services/org-analytics.service";
import { SummaryView } from "./SummaryView";
import { FinancialView } from "./FinancialView";
import { MembersView } from "./MembersView";
import { UsageView } from "./UsageView";
import { ForecastView } from "./ForecastView";
import { TodayView } from "./TodayView";

const VIEWS = [
  { key: "summary", label: "Summary", description: { organization: "The whole business at a glance", location: "The location at a glance" } },
  { key: "today", label: "Today", description: { organization: "Billing, failed payments, new memberships and cancellations for the day", location: "Billing, failed payments, new memberships and cancellations for the day" } },
  { key: "financial", label: "Financial", description: { organization: "Revenue, recurring dues, refunds and what is owed", location: "Revenue, recurring dues, refunds and what is owed" } },
  { key: "members", label: "Members", description: { organization: "Who needs attention, growth, and how long members stay", location: "Who needs attention, growth, and how long members stay" } },
  { key: "usage", label: "Visits and bays", description: { organization: "How busy the clubs are, and when", location: "How busy the club is, and when" } },
  { key: "forecast", label: "Forecast", description: { organization: "What the coming months and years are likely to bring", location: "What the coming months and years are likely to bring" } },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

/**
 * The overview, tab by tab, for a set of locations. The organization's page (/admin) shows every
 * location the admin can see; a location's Analytics page shows the same tabs for that location
 * alone, worked out by the same code, so the locations add up to the organization.
 */
export async function OverviewPage({
  locations, now, searchParams, basePath, title, scope, detailed, deniedMessage,
}: {
  locations: OrgLocation[];
  now: Date;
  searchParams: Record<string, string | undefined>;
  /** The page's own path: the tabs, the date range and the day picker link back to it. */
  basePath: string;
  title: string;
  scope: "organization" | "location";
  /** Whether the signed-in admin may open the tabs beyond the summary. */
  detailed: boolean;
  deniedMessage: string;
}) {
  const sp = searchParams;
  const view: ViewKey = VIEWS.find((v) => v.key === sp.view)?.key ?? "summary";
  const range = parseRange(sp.range, "mtd");
  const viewHref = (key: string) => (key === "summary" ? basePath : `${basePath}?view=${key}`);
  const current = VIEWS.find((v) => v.key === view)!;
  const props = { locations, now };
  // The day picker follows the first location's clock (HQ); each location's day still runs on its own.
  const dayZone = locations[0]?.timezone ?? DEFAULT_DAY_TZ;
  const when = resolveDay(sp.date, now, dayZone);
  const showDay = view === "today" && locations.length > 0 && detailed;
  const covers = scope === "location" ? (locations[0]?.name ?? "") : `${locations.length} location${locations.length === 1 ? "" : "s"}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={[showDay ? dayLongLabel(when.day) : null, current.description[scope], covers].filter(Boolean).join(" · ")}
        meta={showDay && when.isToday ? <LiveRefresh live updatedLabel={clockLabel(now, dayZone)} /> : undefined}
        actions={
          view === "summary" ? <DateRangeSelect value={range} basePath={basePath} />
            : showDay ? <DayPicker day={when.day} today={when.today} prev={when.prev} next={when.next} basePath={basePath} params={{ view: "today" }} />
            : undefined
        }
      />

      <nav className="flex flex-wrap items-center gap-1 border-b border-apple-divider" aria-label={`${title} views`}>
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
          <p className="text-apple-sm text-apple-text-secondary">{deniedMessage}</p>
          <Link href={basePath} className="mt-3 inline-block text-apple-sm font-medium text-apple-blue hover:underline">← Back to the summary</Link>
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
        <SummaryView {...props} range={range} viewHref={viewHref} scope={scope} />
      )}
    </div>
  );
}
