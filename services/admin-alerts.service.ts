// services/admin-alerts.service.ts
//
// The counts shown in the admin menu under Notifications: how much is waiting
// for someone on each of its pages.
//
//   General                unread notifications (cleared by reading them, or by
//                          "Clear alerts" on that page)
//   Surveys                bay surveys with an answer that needs an action and
//                          has not been marked handled
//   Cancellation Requests  requests still open
//   Unauthorized Players   kiosk alerts nobody has reviewed yet
//
// Each admin is counted only for the locations they look after; cancellation
// requests only where they may view members, as on that page.

import { getPrisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { OrgNavAlert } from "@/lib/admin/routes";
import { countOpenBaySurveys } from "@/services/bay-check.service";
import { countUnreviewedGuestViolations } from "@/services/bay-players.service";
import { countOpenCancellationRequests } from "@/services/cancellation-requests.service";
import { countUnreadNotifications } from "@/services/staff.service";

export type AdminAlertCounts = Record<OrgNavAlert, number>;

export const NO_ALERTS: AdminAlertCounts = { general: 0, surveys: 0, cancellations: 0, unauthorizedPlayers: 0 };

type Who = { id: string; role: "ROOT" | "FULL" | "SCOPED" };

/** One count failing must not take the menu (or the others) down with it. */
async function count(label: string, fn: () => Promise<number>): Promise<number> {
  try {
    return await fn();
  } catch (e) {
    console.error(`[admin alerts] ${label} failed:`, e instanceof Error ? e.message : e);
    return 0;
  }
}

/** `locationIds` are the locations this admin can manage (all of them for a full admin). */
export async function getAdminAlertCounts(admin: Who, locationIds: string[]): Promise<AdminAlertCounts> {
  const full = admin.role === "ROOT" || admin.role === "FULL";
  // Cancellation requests follow the Members permission, like the page itself.
  const memberLocationIds = async () => {
    if (full || !locationIds.length) return locationIds;
    const grants = await getPrisma().adminPermission.findMany({ where: { adminId: admin.id }, select: { permission: true, locationId: true } });
    const actor = { id: admin.id, role: admin.role, permissionGrants: grants, locationIds };
    return locationIds.filter((id) => can(actor, "member.view", { locationId: id }));
  };
  const [general, surveys, cancellations, unauthorizedPlayers] = await Promise.all([
    count("notifications", () => countUnreadNotifications({ role: admin.role, locationIds })),
    count("surveys", () => countOpenBaySurveys(locationIds)),
    count("cancellation requests", async () => countOpenCancellationRequests(await memberLocationIds())),
    count("unauthorized players", () => countUnreviewedGuestViolations(locationIds)),
  ]);
  return { general, surveys, cancellations, unauthorizedPlayers };
}
