-- Who made a reservation, when that changes how it is treated.
--
-- "Booking"."createdVia": ADMIN for a reservation staff made on the admin
-- schedule, null for every other (online, the app, the bay kiosk). The bay
-- kiosk never cancels a staff-made reservation for no check-in.
--
-- Additive; reservations made before this have none, so the ones staff made
-- earlier are still cancelled for no check-in. Safe to run twice.
-- Undo: ALTER TABLE "Booking" DROP COLUMN "createdVia";

ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "createdVia" TEXT;
