-- Overview -> Survey: a bay survey with an answer that needs an action (the bay
-- was not clean, something was left behind, something is not working) stays
-- flagged until staff mark it handled. Who, when, and what they noted.
--
-- Additive, nullable columns. Safe to run twice.
-- Undo: ALTER TABLE "BayCheckReport" DROP COLUMN "handledAt", DROP COLUMN "handledById", DROP COLUMN "handledNote";

ALTER TABLE "BayCheckReport" ADD COLUMN IF NOT EXISTS "handledAt" TIMESTAMP(3);
ALTER TABLE "BayCheckReport" ADD COLUMN IF NOT EXISTS "handledById" TEXT;
ALTER TABLE "BayCheckReport" ADD COLUMN IF NOT EXISTS "handledNote" TEXT;
