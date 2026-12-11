import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { resolveOrgMembersAccess } from "@/lib/org-members-access";
import { countOpenCancellationRequests, listCancellationRequests } from "@/services/cancellation-requests.service";
import { CancellationRequestsClient } from "@/components/admin/cancellations/CancellationRequestsClient";

export const dynamic = "force-dynamic";

/** Organization → Cancellation Requests: every location's requests in one list. */
export default async function OrgCancellationsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const [access, sp] = await Promise.all([resolveOrgMembersAccess(), searchParams]);
  if (!access) return null;

  if (access.locations.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Cancellation Requests" />
        <Card>
          <p className="text-apple-sm text-apple-text-secondary">You don&apos;t have permission to view members. Ask a full admin to give you access.</p>
          <Link href={adminRoutes.home()} className="mt-3 inline-block text-apple-sm font-medium text-apple-blue hover:underline">← Back to the overview</Link>
        </Card>
      </div>
    );
  }

  const view = sp.view === "resolved" ? "resolved" : "open";
  const ids = access.locations.map((l) => l.id);
  const [rows, openCount] = await Promise.all([listCancellationRequests(ids, view), countOpenCancellationRequests(ids)]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Cancellation Requests"
        description={access.locations.length === 1 ? `Members at ${access.locations[0].name} who have asked to cancel` : `Members at all ${access.locations.length} locations who have asked to cancel`}
      />
      <CancellationRequestsClient rows={rows} view={view} openCount={openCount} basePath={adminRoutes.cancellations()} showLocation={access.locations.length > 1} />
    </div>
  );
}
