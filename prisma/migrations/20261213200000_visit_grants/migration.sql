-- Visits a team member adds to a visit-limited membership (The Noonan, a day pass) for its current cycle.
CREATE TABLE IF NOT EXISTS "VisitGrant" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "visits" INTEGER NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "previousEnd" TIMESTAMP(3),
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitGrant_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "VisitGrant_subscriptionId_periodEnd_idx" ON "VisitGrant"("subscriptionId", "periodEnd");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VisitGrant_subscriptionId_fkey') THEN
    ALTER TABLE "VisitGrant" ADD CONSTRAINT "VisitGrant_subscriptionId_fkey"
      FOREIGN KEY ("subscriptionId") REFERENCES "MembershipSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "VisitGrant" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'VisitGrant' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "VisitGrant" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;
