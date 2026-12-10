import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { getMemberAlerts } from "@/services/member-alerts.service";
import MemberAlertsClient from "./MemberAlertsClient";

export const dynamic = "force-dynamic";

/**
 * Members → Alerts: failed payments, members without a valid card, members who
 * have stopped visiting, refused door unlocks, and the most active and
 * highest-spending members. Read-only.
 */
export default async function MemberAlertsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const location = await getPrisma().location.findUnique({ where: { slug }, select: { id: true, slug: true, name: true, timezone: true } });
  if (!location) notFound();
  const alerts = await getMemberAlerts(location);
  return <MemberAlertsClient slug={slug} locationName={location.name} timezone={location.timezone} alerts={alerts} />;
}
