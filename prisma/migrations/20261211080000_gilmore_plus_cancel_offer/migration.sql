-- The Gilmore Plus (stay-with-us plan), extra-visit charges and the cancellation offer.
--
-- Schema (additive):
--   MembershipPlan.extraVisitCents        price charged for each visit beyond the plan's allowance.
--   MembershipPlan.cancelOfferOnly        plan is never sold at sign-up or listed in the member's change-plan
--                                         picker; it is only offered when a member asks to cancel.
--   MembershipSubscription.cancelOffer*   the offer shown when the member asked to cancel: when it was
--                                         answered, what they chose and the reason they gave.
--   MembershipSubscription.planChangedAt  when the subscription moved onto its current plan, so extra-visit
--                                         charges never count visits made on the previous plan.
--   ExtraVisitCharge                      one row per billed extra visit day (unique per subscription + day).
--
-- Data (idempotent): The Gilmore Plus, $25 a month, 1 visit a month, each extra visit $25, cancel-offer only.
-- Same doors as The Tin Cup. No guest or family add-ons.
--
-- Undo: DROP TABLE "ExtraVisitCharge"; drop the columns; archive the plan.

ALTER TABLE "MembershipPlan" ADD COLUMN IF NOT EXISTS "extraVisitCents" INTEGER;
ALTER TABLE "MembershipPlan" ADD COLUMN IF NOT EXISTS "cancelOfferOnly" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MembershipSubscription" ADD COLUMN IF NOT EXISTS "cancelOfferAt" TIMESTAMP(3);
ALTER TABLE "MembershipSubscription" ADD COLUMN IF NOT EXISTS "cancelOfferOutcome" TEXT;
ALTER TABLE "MembershipSubscription" ADD COLUMN IF NOT EXISTS "cancelOfferReason" TEXT;
ALTER TABLE "MembershipSubscription" ADD COLUMN IF NOT EXISTS "planChangedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "ExtraVisitCharge" (
  "id"             TEXT NOT NULL,
  "subscriptionId" TEXT NOT NULL,
  "memberId"       TEXT NOT NULL,
  "locationId"     TEXT NOT NULL,
  "visitDay"       TEXT NOT NULL,
  "amountCents"    INTEGER NOT NULL,
  "invoiceId"      TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExtraVisitCharge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ExtraVisitCharge_subscriptionId_visitDay_key" ON "ExtraVisitCharge"("subscriptionId", "visitDay");
CREATE INDEX IF NOT EXISTS "ExtraVisitCharge_memberId_idx" ON "ExtraVisitCharge"("memberId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ExtraVisitCharge_subscriptionId_fkey') THEN
    ALTER TABLE "ExtraVisitCharge" ADD CONSTRAINT "ExtraVisitCharge_subscriptionId_fkey"
      FOREIGN KEY ("subscriptionId") REFERENCES "MembershipSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "ExtraVisitCharge" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ExtraVisitCharge' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "ExtraVisitCharge" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;

-- The Gilmore Plus ---------------------------------------------------------------------------------------
INSERT INTO "MembershipPlan" (
  "id", "organizationId", "name", "description", "productType", "category", "priceCents", "signupFeeCents",
  "billingCadence", "visitsPerPeriod", "visitPeriod", "extraVisitCents", "cancelOfferOnly", "familyBundle",
  "archived", "kisiDoorGroups", "incomeCategory", "guestAddonCents", "maxGuests", "sortOrder", "createdAt", "updatedAt"
)
SELECT
  'plan_the_gilmore_plus', NULL, 'The Gilmore Plus',
  '1 visit every month. Extra visits are $25 each, charged to your card on file when you come in.',
  'RECURRING', 'MEMBER', 2500, 0,
  'MONTHLY', 1, 'ROLLING_MONTH', 2500, true, false,
  false,
  (SELECT "kisiDoorGroups" FROM "MembershipPlan" WHERE "name" = 'The Tin Cup' AND "archived" = false ORDER BY "createdAt" ASC LIMIT 1),
  'membership', NULL, 0, 15, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "MembershipPlan" WHERE lower("name") = 'the gilmore plus');
