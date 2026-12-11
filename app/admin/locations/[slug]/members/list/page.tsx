import { Suspense } from "react";
import { PageHeader, Button } from "@/components/ui";
import { Plus, Upload } from "lucide-react";
import Link from "next/link";
import { getPrisma } from "@/lib/db";
import { adminRoutes } from "@/lib/admin/routes";
import MembersListClient from "./MembersListClient";

export const dynamic = "force-dynamic";

export default async function MembersListPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const prisma = getPrisma();
  const location = await prisma.location.findUnique({ where: { slug }, select: { id: true, organizationId: true } });

  if (!location) {
    return (
      <div className="space-y-6">
        <PageHeader title="Members" />
      </div>
    );
  }

  const plans = await prisma.membershipPlan.findMany({
    where: { archived: false, OR: [{ organizationId: location.organizationId }, { organizationId: null }] },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Members"
        description="Members, visitors, frozen, and cancelled accounts"
        actions={
          <>
            <Link href={adminRoutes.loc.members.import(slug)}>
              <Button variant="secondary" iconLeft={<Upload className="h-4 w-4" />}>Import</Button>
            </Link>
            <Link href={adminRoutes.loc.members.new(slug)}>
              <Button iconLeft={<Plus className="h-4 w-4" />}>Add member</Button>
            </Link>
          </>
        }
      />

      <Suspense fallback={<div className="h-64 animate-pulse rounded-apple bg-apple-fill-secondary" />}>
        <MembersListClient slug={slug} plans={plans} />
      </Suspense>
    </div>
  );
}
