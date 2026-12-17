import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { getActorContext } from "@/lib/actor";
import { adminRoutes } from "@/lib/admin/routes";
import { can } from "@/lib/permissions";
import { getOrgLocations } from "@/services/org-analytics.service";
import { OverviewPage } from "@/app/admin/_overview/OverviewPage";

export const dynamic = "force-dynamic";

/**
 * Analytics: the organization overview for this location alone. The same tabs and the same sums
 * as /admin (summary, today, financial, members, visits and bays, forecast), so what this page
 * shows for each location adds up to what the overview shows for all of them.
 */
export default async function LocationAnalyticsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const found = await getPrisma().location.findUnique({ where: { slug }, select: { id: true } });
  if (!found) notFound();
  const [locations, actor] = await Promise.all([getOrgLocations([found.id]), getActorContext()]);
  // The layout has already checked that the admin may open this location. The summary is open to all of
  // them; the detailed tabs follow the organization overview (organization reports), or billing here.
  const detailed = can(actor, "franchise.view", { locationId: found.id }) || can(actor, "billing.view", { locationId: found.id });

  return (
    <OverviewPage
      locations={locations}
      now={new Date()}
      searchParams={sp}
      basePath={adminRoutes.loc.analytics(slug)}
      title="Analytics"
      scope="location"
      detailed={detailed}
      deniedMessage="You don't have permission to view these reports. Ask a full admin to give you access to billing or organization reports for this location."
    />
  );
}
