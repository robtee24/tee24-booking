-- Who cancelled a reservation.
--
-- "Booking"."canceledVia": how it was cancelled: MANAGE_LINK (the link in the
-- confirmation or reminder message), MEMBER_APP, ADMIN, KIOSK_TIMEOUT (nobody
-- checked in) or KIOSK_SIGN_IN (a kiosk sign-in that was undone).
-- "Booking"."canceledByAdminId": the staff member, when it was ADMIN.
--
-- Additive; reservations cancelled before this have neither. Safe to run twice.
-- Undo: ALTER TABLE "Booking" DROP COLUMN "canceledByAdminId", DROP COLUMN "canceledVia";

ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "canceledVia" TEXT;
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "canceledByAdminId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Booking_canceledByAdminId_fkey') THEN
    ALTER TABLE "Booking"
      ADD CONSTRAINT "Booking_canceledByAdminId_fkey" FOREIGN KEY ("canceledByAdminId") REFERENCES "Admin"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
