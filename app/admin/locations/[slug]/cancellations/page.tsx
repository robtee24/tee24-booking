import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { Card, PageHeader } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { getActorContext } from "@/lib/actor";
import { can } from "@/lib/permissions";
import { countOpenCancellationRequests, listCancellationRequests } from "@/services/cancellation-requests.service";
import { CancellationRequestsClient } from "@/components/admin/cancellations/CancellationRequestsClient";

export const dynamic = "force-dynamic";

/** Location → Cancellation Requests: members at this club who have asked to cancel. */
export default async function LocationCancellationsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ view?: string }> }) {
  const [{ slug: raw }, sp] = await Promise.all([params, searchParams]);
  const slug = decodeURIComponent(raw);
  const [actor, location] = await Promise.all([getActorContext(), getPrisma().location.findUnique({ where: { slug }, select: { id: true, name: true, slug: true } })]);
  if (!location) notFound();
  if (!actor) return null;

  if (!can(actor, "member.view", { locationId: location.id })) {
    return (
      <div className="space-y-6">
        <PageHeader title="Cancellation Requests" />
        <Card>
          <p className="text-apple-sm text-apple-text-secondary">You don&apos;t have permission to view members at {location.name}. Ask a full admin to give you access.</p>
        </Card>
      </div>
    );
  }

  const view = sp.view === "resolved" ? "resolved" : "open";
  const [rows, openCount] = await Promise.all([listCancellationRequests([location.id], view), countOpenCancellationRequests([location.id])]);

  return (
    <div className="space-y-6">
      <PageHeader title="Cancellation Requests" description={`Members at ${location.name} who have asked to cancel`} />
      <CancellationRequestsClient rows={rows} view={view} openCount={openCount} basePath={adminRoutes.loc.cancellations(location.slug)} showLocation={false} />
    </div>
  );
}
