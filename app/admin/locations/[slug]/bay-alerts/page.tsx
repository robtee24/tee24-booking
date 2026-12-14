import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { PageHeader } from "@/components/ui/PageHeader";
import { listGuestViolations } from "@/services/bay-players.service";
import { GuestAlertsClient } from "@/components/admin/bay-alerts/GuestAlertsClient";

export const dynamic = "force-dynamic";

/**
 * Too-many-players alerts raised by this location's bay kiosks: a round in
 * GSPro had more players than the reservation allows, and the players either
 * said everyone is authorized (manual review) or left the game. Every
 * location's alerts are together under Organization -> Unauthorized Players.
 */
export default async function BayAlertsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ focus?: string }> }) {
  const { slug: raw } = await params;
  const { focus } = await searchParams;
  const slug = decodeURIComponent(raw);
  const location = await getPrisma().location.findUnique({ where: { slug }, select: { id: true, name: true } });
  if (!location) notFound();
  const items = await listGuestViolations(location.id).catch(() => []);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bay Alerts"
        description={`Too-many-players alerts from the ${location.name} bay kiosks. Each one records who was playing, what the kiosk counted, what the players answered, and the screenshot the players were counted in.`}
      />
      <GuestAlertsClient locationSlug={slug} initialItems={items} focusId={focus ?? null} />
    </div>
  );
}
