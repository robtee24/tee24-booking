-- Everyone on file is opted in to text messages and email, dated to their first enrollment.
--
-- 1. Member gains "emailConsentAt" / "emailConsentSource", the email counterpart of
--    "smsConsentAt" / "smsConsentSource". New records default to the moment they are created,
--    as "optInEmailMarketing" defaults to on.
-- 2. Data: every member, cancelled member and guest (merged duplicate records excepted) is
--    opted in, with the opt-in dated to their first enrollment: the earliest of the day their
--    record was created, their join date, their membership start and their first membership.
--    A date before 2020 is a typing mistake and is ignored.
--      - Texts: everyone not already opted in. The few who agreed themselves (signup form,
--        app) keep the date and source they agreed with.
--      - Email: everyone who is opted in gets the date. Anyone who has turned email off
--        (unsubscribed, or unticked it at signup or in their settings) stays off.
--    Rows changed here carry the source 'staff_bulk_opt_in'.
--
-- Runs once: the whole migration is skipped when the column is already there, so it can never
-- opt back in someone who has since been removed from the list or replied STOP.
--
-- Undo the data:
--   UPDATE "Member" SET "optInSmsMarketing" = false, "smsConsentAt" = NULL, "smsConsentSource" = NULL
--     WHERE "smsConsentSource" = 'staff_bulk_opt_in';
--   UPDATE "Member" SET "emailConsentAt" = NULL, "emailConsentSource" = NULL
--     WHERE "emailConsentSource" = 'staff_bulk_opt_in';
-- Undo the columns:
--   ALTER TABLE "Member" DROP COLUMN "emailConsentAt", DROP COLUMN "emailConsentSource";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'Member' AND column_name = 'emailConsentAt'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "Member" ADD COLUMN "emailConsentAt" TIMESTAMP(3);
  ALTER TABLE "Member" ADD COLUMN "emailConsentSource" TEXT;

  WITH first_membership AS (
    SELECT "memberId", MIN("startDate") AS "startDate"
    FROM "MembershipSubscription"
    GROUP BY "memberId"
  ),
  enrolled AS (
    SELECT m."id",
           LEAST(
             m."createdAt",
             CASE WHEN m."joinDate" >= DATE '2020-01-01' THEN m."joinDate" END,
             CASE WHEN m."membershipStartDate" >= DATE '2020-01-01' THEN m."membershipStartDate" END,
             CASE WHEN f."startDate" >= DATE '2020-01-01' THEN f."startDate" END
           ) AS "at"
    FROM "Member" m
    LEFT JOIN first_membership f ON f."memberId" = m."id"
    WHERE m."mergedIntoId" IS NULL
  )
  UPDATE "Member" m
  SET "smsConsentAt"       = CASE WHEN m."optInSmsMarketing" THEN m."smsConsentAt" ELSE e."at" END,
      "smsConsentSource"   = CASE WHEN m."optInSmsMarketing" THEN m."smsConsentSource" ELSE 'staff_bulk_opt_in' END,
      "optInSmsMarketing"  = true,
      "emailConsentAt"     = CASE WHEN m."optInEmailMarketing" THEN e."at" END,
      "emailConsentSource" = CASE WHEN m."optInEmailMarketing" THEN 'staff_bulk_opt_in' END
  FROM enrolled e
  WHERE e."id" = m."id";

  ALTER TABLE "Member" ALTER COLUMN "emailConsentAt" SET DEFAULT CURRENT_TIMESTAMP;
END $$;
