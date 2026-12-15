-- An invoice can only have one card charge waiting on Square at a time.
--
-- Two requests charging the same invoice at the same moment (a signup and the
-- "collect what this member owes" run that saving a card starts) each sent their
-- own payment to Square, and the member paid twice. With this index the second
-- request cannot record its attempt, so it never reaches Square: see
-- services/charge-attempt.service.ts.
--
-- Charges without an invoice (shop sales) are not affected. Safe to run twice.
-- Undo: DROP INDEX "Charge_one_pending_per_invoice";

CREATE UNIQUE INDEX IF NOT EXISTS "Charge_one_pending_per_invoice"
  ON "Charge" ("invoiceId")
  WHERE "status" = 'PENDING' AND "invoiceId" IS NOT NULL;
