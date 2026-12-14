import { PageHeader } from "@/components/ui";
import { getAccessibleLocationIds, getCurrentAdmin } from "@/lib/access";
import { listGuestViolations } from "@/services/bay-players.service";
import { GuestAlertsClient } from "@/components/admin/bay-alerts/GuestAlertsClient";

export const dynamic = "force-dynamic";

/**
 * Organization -> Unauthorized Players: the bay kiosks' too-many-players
 * alerts from every location the admin can manage, newest first, each with the
 * screenshot of GSPro the players were counted in (kiosk 1.5.6+).
 */
export default async function UnauthorizedPlayersPage({ searchParams }: { searchParams: Promise<{ focus?: string }> }) {
  const [admin, { focus }] = await Promise.all([getCurrentAdmin(), searchParams]);
  if (!admin) return null;
  const ids = await getAccessibleLocationIds();
  const items = ids.length ? await listGuestViolations(ids, 200).catch(() => []) : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Unauthorized Players"
        description="When a round on a bay has more players than the reservation allows, the kiosk asks the players about it. Each alert shows who was playing, what the kiosk counted, what they answered, and the screenshot the players were counted in, so you can tell a real extra player from a miscount."
      />
      <GuestAlertsClient initialItems={items} focusId={focus ?? null} />
    </div>
  );
}
