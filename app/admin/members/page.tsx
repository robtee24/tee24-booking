import { Suspense } from "react";
import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import { getPrisma } from "@/lib/db";
import { adminRoutes } from "@/lib/admin/routes";
import { resolveOrgMembersAccess } from "@/lib/org-members-access";
import MembersListClient from "@/app/admin/locations/[slug]/members/list/MembersListClient";

export const dynamic = "force-dynamic";

/** Organization → Members: everyone at every location in one searchable list. */
export default async function OrgMembersPage() {
  const access = await resolveOrgMembersAccess();
  if (!access) return null;

  if (access.locations.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Members" />
        <Card>
          <p className="text-apple-sm text-apple-text-secondary">You don&apos;t have permission to view members. Ask a full admin to give you access.</p>
          <Link href={adminRoutes.home()} className="mt-3 inline-block text-apple-sm font-medium text-apple-blue hover:underline">← Back to the overview</Link>
        </Card>
      </div>
    );
  }

  const orgIds = [...new Set(access.locations.map((l) => l.organizationId).filter((id): id is string => !!id))];
  const plans = await getPrisma().membershipPlan.findMany({
    where: { archived: false, OR: [{ organizationId: { in: orgIds } }, { organizationId: null }] },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });

  const exportSlugs = access.locations.filter((l) => access.exportLocationIds.includes(l.id)).map((l) => l.slug);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Members"
        description={access.locations.length === 1 ? `Everyone at ${access.locations[0].name}` : `Everyone across all ${access.locations.length} locations in one list`}
      />
      <Suspense fallback={<div className="h-64 animate-pulse rounded-apple bg-apple-fill-secondary" />}>
        <MembersListClient plans={plans} org={{ locations: access.locations.map((l) => ({ slug: l.slug, name: l.name })), exportSlugs }} />
      </Suspense>
    </div>
  );
}
