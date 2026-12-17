import Link from "next/link";
import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { getOrgLocations } from "@/services/org-analytics.service";
import { MemberAnalyticsPanel, loadMemberAnalytics } from "@/app/admin/_overview/MemberAnalyticsPanel";

export const dynamic = "force-dynamic";

/**
 * Members → Analytics: this location's membership history. Churn, new and returning members,
 * how long members stay and what they are worth, month by month since the first membership.
 * The same panel, fed the same way, as the Members tab of the organization overview. Read-only.
 */
export default async function MemberAnalyticsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const found = await getPrisma().location.findUnique({ where: { slug }, select: { id: true } });
  if (!found) notFound();
  const locations = await getOrgLocations([found.id]);
  const data = await loadMemberAnalytics(locations, new Date());

  return (
    <div className="space-y-6">
      <PageHeader
        title="Member analytics"
        description="Churn, new and returning members, how long members stay and what a member is worth, with the history behind each figure."
        actions={
          <>
            <Link href={adminRoutes.loc.members.alerts(slug)} className="text-apple-sm font-medium text-apple-blue hover:underline">Alerts →</Link>
            <Link href={`${adminRoutes.loc.analytics(slug)}?view=members`} className="text-apple-sm font-medium text-apple-blue hover:underline">All analytics →</Link>
          </>
        }
      />
      <MemberAnalyticsPanel locations={locations} data={data} />
    </div>
  );
}
