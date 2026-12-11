import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { getCommsSettings } from "@/lib/notify";
import { MARKETING_MERGE_FIELDS } from "@/services/marketing.service";
import { USAGE_TIERS, USAGE_WINDOWS } from "@/services/member-usage.service";
import { BROADCAST_BATCH_MINUTES, BROADCAST_BATCH_SIZE, listOrgBroadcasts } from "@/services/org-messaging.service";
import { resolveOrgMessagingAccess } from "@/lib/org-messaging-access";
import { OrgMessagingClient } from "./OrgMessagingClient";

export const dynamic = "force-dynamic";

export default async function OrgMessagingPage() {
  const access = await resolveOrgMessagingAccess();
  if (!access) return null;

  if (access.locations.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Messaging" />
        <Card>
          <p className="text-apple-sm text-apple-text-secondary">You don&apos;t have permission to send messages to groups of members. Ask a full admin to give you access to bulk messaging.</p>
          <Link href={adminRoutes.home()} className="mt-3 inline-block text-apple-sm font-medium text-apple-blue hover:underline">← Back to the overview</Link>
        </Card>
      </div>
    );
  }

  const [comms, broadcasts] = await Promise.all([
    getCommsSettings(access.organizationId),
    listOrgBroadcasts({ locationIds: access.locationIds }).catch((err) => {
      console.error("[org messaging] recent broadcasts failed:", err instanceof Error ? err.message : err);
      return [];
    }),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Messaging"
        description={`Build a list across ${access.locations.length === 1 ? access.locations[0].name : `all ${access.locations.length} locations`} and message it: current members by how often they come in, everyone who has cancelled, and guests.`}
      />
      <OrgMessagingClient
        locations={access.locations.map((l) => ({ id: l.id, name: l.name, shortName: l.name.replace(/^Tee24\s+/i, ""), slug: l.slug }))}
        tiers={USAGE_TIERS}
        windows={[...USAGE_WINDOWS]}
        mergeFields={[...MARKETING_MERGE_FIELDS]}
        admin={{ name: access.admin.name, email: access.admin.email, phone: access.admin.phone }}
        comms={{ emailEnabled: comms.emailEnabled, smsEnabled: comms.smsEnabled, bccEmail: comms.bccEmail }}
        canExport={access.canExport}
        pace={{ size: BROADCAST_BATCH_SIZE, minutes: BROADCAST_BATCH_MINUTES }}
        initialBroadcasts={broadcasts}
      />
    </div>
  );
}
