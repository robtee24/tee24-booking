// Who may use organization messaging, and for which locations: full admins for every location, staff for the
// locations where they hold a bulk-messaging permission.
import { getPrisma } from "@/lib/db";
import { getAccessibleLocationIds } from "@/lib/access";
import { getActorContext } from "@/lib/actor";
import { requireAdminApi } from "@/lib/api-auth";
import { can, type ActorContext } from "@/lib/permissions";

export type OrgMessagingLocation = { id: string; name: string; slug: string; organizationId: string | null };

export type OrgMessagingAccess = {
  admin: { id: string; name: string | null; phone: string | null; email: string | null };
  actor: ActorContext;
  /** Locations this admin may message, oldest first. */
  locations: OrgMessagingLocation[];
  locationIds: string[];
  organizationId: string | null;
  /** May download the list as a file. */
  canExport: boolean;
};

/** Who is asking and which locations they may message. Null when not signed in. */
export async function resolveOrgMessagingAccess(): Promise<OrgMessagingAccess | null> {
  const guard = await requireAdminApi();
  if (!guard.ok) return null;
  const [actor, accessible, adminRow] = await Promise.all([
    getActorContext(),
    getAccessibleLocationIds(),
    getPrisma().admin.findUnique({ where: { id: guard.admin.id }, select: { email: true } }),
  ]);
  if (!actor) return null;
  const allowed = accessible.filter((id) => can(actor, "marketing.send-bulk", { locationId: id }) || can(actor, "member.bulk-message", { locationId: id }));
  const locations = allowed.length
    ? await getPrisma().location.findMany({ where: { id: { in: allowed } }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, slug: true, organizationId: true } })
    : [];
  return {
    admin: { id: guard.admin.id, name: guard.admin.name, phone: guard.admin.phone, email: adminRow?.email ?? null },
    actor,
    locations,
    locationIds: locations.map((l) => l.id),
    organizationId: locations[0]?.organizationId ?? null,
    canExport: locations.length > 0 && locations.every((l) => can(actor, "member.export", { locationId: l.id })),
  };
}
