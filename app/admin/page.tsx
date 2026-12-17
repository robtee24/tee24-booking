import { redirect } from "next/navigation";
import { getAccessibleLocationIds } from "@/lib/access";
import { getActorContext } from "@/lib/actor";
import { adminRoutes } from "@/lib/admin/routes";
import { can } from "@/lib/permissions";
import { getOrgLocations, type OrgLocation } from "@/services/org-analytics.service";
import { OverviewPage } from "./_overview/OverviewPage";
import { safe } from "./_overview/shared";

export const dynamic = "force-dynamic";

/** The organization overview: every location the admin can see, together. Each location has the same page for itself under Analytics. */
export default async function AdminHomePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  // The surveys lived here for an evening (15 Dec 2026); links from then go to their page under Notifications.
  if (sp.view === "survey") redirect(sp.focus ? adminRoutes.survey(sp.focus) : adminRoutes.surveys());
  const [locationIds, actor] = await Promise.all([getAccessibleLocationIds(), getActorContext()]);
  const locations = await safe("locations", () => getOrgLocations(locationIds), [] as OrgLocation[]);
  // The summary is the old overview and stays open to every admin. The detailed breakdowns replace the old
  // Franchise page and keep its rule: full admins, or staff who have been given "franchise.view".
  const detailed = can(actor, "franchise.view", {}) || locationIds.some((id) => can(actor, "franchise.view", { locationId: id }));

  return (
    <OverviewPage
      locations={locations}
      now={new Date()}
      searchParams={sp}
      basePath={adminRoutes.home()}
      title="Overview"
      scope="organization"
      detailed={detailed}
      deniedMessage="You don't have permission to view these reports. Ask a full admin to give you access to organization reports."
    />
  );
}
