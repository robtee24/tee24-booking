import { Prisma } from "@prisma/client";

/**
 * Complimentary accounts: staff, testers and the App Review login.
 *
 * Their only live membership is a free one granted in the admin (subscription status COMP), so they keep full
 * access (app, door, bookings) but are not paying members. They are left out of the Active member counts, so
 * those counts match GymDesk's member list, and are listed on their own "Comp" tab instead.
 *
 * A member who also holds a paid membership (ACTIVE, CANCEL_SCHEDULED or PENDING) is a normal member.
 */
const PAID_STATUSES = ["ACTIVE", "CANCEL_SCHEDULED", "PENDING"];

/** Active accounts whose only live membership is complimentary. */
export const COMP_ONLY_WHERE: Prisma.MemberWhereInput = {
  status: "ACTIVE",
  membershipSubscriptions: { some: { status: "COMP" }, none: { status: { in: PAID_STATUSES } } },
};

/** Members who count as Active: status ACTIVE and not a complimentary account. */
export const ACTIVE_MEMBER_WHERE: Prisma.MemberWhereInput = { status: "ACTIVE", NOT: COMP_ONLY_WHERE };

/** The same rule for raw SQL, for a "Member" row aliased `m`: true for everyone except complimentary accounts. */
export const NOT_COMP_ONLY_SQL = Prisma.sql`not (
  m.status::text = 'ACTIVE'
  and exists (select 1 from "MembershipSubscription" cs where cs."memberId" = m.id and cs.status = 'COMP')
  and not exists (select 1 from "MembershipSubscription" ps where ps."memberId" = m.id and ps.status in ('ACTIVE', 'CANCEL_SCHEDULED', 'PENDING'))
)`;
