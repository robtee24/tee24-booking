-- Discount code RUDOLPH: 50% off the first payment when someone signs up. From the second
-- month on they pay the normal rate ("ONE_TIME" = first invoice only; renewals ignore it,
-- see findRecurringDiscountsForMember in services/discount.service.ts).
--
-- Set up the same way as the existing half-off-the-first-month codes (RETURNING, NEWMEMBERSHIP):
-- once per person, and only on the two monthly memberships, The Tin Cup and The Noonan, so it
-- cannot be used to halve a day pass or a one-off purchase. No end date and no cap on how many
-- people can use it; both can be set, or the code switched off, in Admin -> Discounts.
--
-- Safe to run twice: nothing is written when the code already exists, or when the two plans
-- are not in this database (a fresh or test database).
WITH new_discount AS (
  INSERT INTO "Discount" ("id", "code", "name", "type", "value", "scope", "perMemberLimit", "active", "showOnSignup", "sortOrder", "createdAt", "updatedAt")
  SELECT 'disc_rudolph', 'RUDOLPH', 'Rudolph: 50% off first month', 'PERCENT', 50, 'ONE_TIME', 1, true, false, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  WHERE (SELECT count(*) FROM "MembershipPlan" WHERE "id" IN ('cmvjq581e00012gp0fj7ghgto', 'cmvjq588w00072gp0aeyxcx79')) = 2
  ON CONFLICT ("code") DO NOTHING
  RETURNING "id", "code", "name"
),
restrictions AS (
  INSERT INTO "DiscountPlanRestriction" ("id", "discountId", "planId")
  SELECT 'dpr_rudolph_' || p."id", d."id", p."id"
  FROM new_discount d
  CROSS JOIN "MembershipPlan" p
  WHERE p."id" IN ('cmvjq581e00012gp0fj7ghgto', 'cmvjq588w00072gp0aeyxcx79')
  ON CONFLICT DO NOTHING
  RETURNING "planId"
)
-- The same history entry Admin -> Discounts writes when a code is created there.
INSERT INTO "AuditLog" ("id", "organizationId", "action", "entityType", "entityId", "after", "metadata", "createdAt")
SELECT
  'audit_rudolph_created',
  (SELECT "id" FROM "Organization" WHERE "id" = 'cmvj0edzl0000y72qjwjobwn6'),
  'settings.update',
  'Discount',
  d."id",
  jsonb_build_object('code', d."code", 'name', d."name", 'type', 'PERCENT', 'value', 50, 'scope', 'ONE_TIME', 'perMemberLimit', 1, 'planIds', (SELECT jsonb_agg("planId") FROM restrictions)),
  jsonb_build_object('created', true, 'via', 'migration 20261216050000_rudolph_discount_code'),
  CURRENT_TIMESTAMP
FROM new_discount d;
