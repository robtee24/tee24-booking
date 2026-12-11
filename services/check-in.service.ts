// services/check-in.service.ts
//
// One check-in per member, per club, per calendar day (see lib/check-in-day).
// Every place that records a visit asks here first: Kisi door events
// (attendance.service), door opens from the Tee24 app (mobile-door.service) and
// bay kiosk sign-ins (bay-session.service).

import { getPrisma } from "@/lib/db";
import { checkInDay } from "@/lib/check-in-day";

/**
 * The member's check-in at this club on the calendar day `at` falls on, or null.
 * Days recorded before this rule can hold more than one row: the earliest is the check-in.
 */
export async function findCheckInOnDay(memberId: string, locationId: string, at: Date, tz: string | null | undefined) {
  const { start, end } = checkInDay(at, tz);
  return getPrisma().visit.findFirst({
    where: { memberId, locationId, enteredAt: { gte: start, lt: end } },
    orderBy: { enteredAt: "asc" },
  });
}
