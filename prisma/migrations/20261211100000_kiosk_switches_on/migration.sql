-- Bay kiosk 1.5.1: sign in at Play, reservation locks, the player-count check and
-- auto-cancel of no-show reservations are switched on at every location, with a
-- 10-minute sign-in window and a 5-minute heads-up.
--
-- The server only applies these switches to a bay whose kiosk reports 1.5.1 or later
-- (lib/kiosk-switches.ts, deployed before this migration), so a bay on 1.5.0 or
-- older is not affected, and putting a bay back on 1.5.0 turns all of it off there.
--
-- Data only. Each switch can be turned off again per location under
-- Admin -> location -> Settings -> Bay app -> Kiosk behavior.
-- Undo for every location at once:
--   UPDATE "Location" SET "bayAppEnabled" = false, "bayAppWalkInBooking" = false,
--     "bayAppGuestEnforcement" = false, "bayAppAutoCancelOnTimeout" = false;

UPDATE "Location"
SET "bayAppEnabled" = true,
    "bayAppWalkInBooking" = true,
    "bayAppGuestEnforcement" = true,
    "bayAppAutoCancelOnTimeout" = true,
    "bayAppUnlockMinutes" = 10,
    "bayAppWarningMinutes" = 5;
