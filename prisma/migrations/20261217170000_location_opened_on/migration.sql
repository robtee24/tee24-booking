-- The day a location opened its doors. Forecasts leave a location's first six months out of
-- what they are fitted on: those months show how fast it filled up, not a normal month.
-- Additive: one nullable column. Null means "not recorded" (the first month with any activity is used).
ALTER TABLE "Location" ADD COLUMN IF NOT EXISTS "openedOn" DATE;

-- Louisville opened in May 2025 (owner, 17 Dec 2026). Only set where nothing has been recorded.
UPDATE "Location" SET "openedOn" = DATE '2025-05-01' WHERE "slug" = 'louisville' AND "openedOn" IS NULL;
