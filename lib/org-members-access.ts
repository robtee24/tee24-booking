// Who may open the organization-wide member list, and which locations it covers for them:
// every location for full admins, and for staff the locations where they may view members.
import { getPrisma } from "@/lib/db";
import { getAccessibleLocationIds } from "@/lib/access";
import { getActorContext } from "@/lib/actor";
import { requireAdminApi } from "@/lib/api-auth";
import { can, type ActorContext } from "@/lib/permissions";

export type OrgMembersLocation = { id: string; name: string; slug: string; organizationId: string | null };

export type OrgMembersAccess = {
  admin: { id: string; role: string };
  actor: ActorContext;
  /** Locations whose members this admin may see, oldest first. */
  locations: OrgMembersLocation[];
  /** Locations (a subset of the above) whose members this admin may download. */
  exportLocationIds: string[];
};

/** Who is asking and which locations' members they may see. Null when not signed in. */
export async function resolveOrgMembersAccess(): Promise<OrgMembersAccess | null> {
  const guard = await requireAdminApi();
  if (!guard.ok) return null;
  const [actor, accessible] = await Promise.all([getActorContext(), getAccessibleLocationIds()]);
  if (!actor) return null;
  const allowed = accessible.filter((id) => can(actor, "member.view", { locationId: id }));
  const locations = allowed.length
    ? await getPrisma().location.findMany({ where: { id: { in: allowed } }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, slug: true, organizationId: true } })
    : [];
  return {
    admin: { id: guard.admin.id, role: guard.admin.role },
    actor,
    locations,
    exportLocationIds: locations.filter((l) => can(actor, "member.export", { locationId: l.id })).map((l) => l.id),
  };
}

/**
 * The locations one request covers: the one named by `location` (a slug) when given and allowed, otherwise all of
 * the admin's locations. Null when the named location is not one of theirs.
 */
export function pickOrgMembersLocations(access: OrgMembersAccess, slug: string | null | undefined): OrgMembersLocation[] | null {
  if (!slug) return access.locations;
  const one = access.locations.find((l) => l.slug === slug);
  return one ? [one] : null;
}
