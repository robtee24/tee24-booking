-- Bryson Ayers (Louisville): the invoice for the first month of his membership.
--
-- The Tin Cup was added to his account by a team member on Dec 16, 2026 at $70 a month. The
-- "Add membership" form at the time started the membership and marked it paid through
-- Jan 16, 2027 without creating an invoice, so Dec 16 - Jan 15 was never billed (fixed for
-- everyone from here on in services/add-membership.service.ts). Asked for by the owner: bill
-- that month, and let the card on file be charged for it the usual way.
--
-- This writes the invoice the form should have written: $70.00 + 6% Louisville sales tax =
-- $74.20, for the period that started Dec 16. It is left open ("SCHEDULED") and due now, so the
-- hourly collection job (services/dunning.service.ts, step 2) charges his default card for it
-- about a day after this runs. Paying it changes nothing else on the membership: it is already
-- paid through Jan 16 and next billed on Jan 16, and onInvoicePaid leaves both where they are.
--
-- Times are written in UTC, as the application writes them, whatever the session's time zone.
--
-- Safe to run twice, and does nothing at all unless the membership is exactly as it was found:
-- still active, still $70, still paid through Jan 16, and still with no invoice of its own (so
-- nothing is written on a test database, or if he has been billed some other way since).
WITH target AS (
  SELECT s."id" AS "subscriptionId", s."memberId", s."locationId", m."organizationId", p."name" AS "planName"
  FROM "MembershipSubscription" s
  JOIN "Member" m ON m."id" = s."memberId"
  JOIN "MembershipPlan" p ON p."id" = s."planId"
  WHERE s."id" = 'cmxqcqpf10005ij08j317gg1c'
    AND s."memberId" = 'cmmy0ipqy00dtjr04wr9x8yv0'
    AND s."status" = 'ACTIVE'
    AND s."priceCents" = 7000
    AND s."paidThroughDate" = TIMESTAMP '2027-01-16 00:00:00'
    AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."subscriptionId" = s."id")
),
new_invoice AS (
  INSERT INTO "Invoice" (
    "id", "organizationId", "locationId", "memberId", "subscriptionId", "status",
    "dueDate", "scheduledFor", "description",
    "subtotalCents", "discountCents", "taxCents", "surchargeCents", "refundedCents", "totalCents",
    "adminNotes", "payToken", "createdAt", "updatedAt"
  )
  SELECT
    'inv_bryson_ayers_first_month', t."organizationId", t."locationId", t."memberId", t."subscriptionId", 'SCHEDULED',
    timezone('utc', now()), TIMESTAMP '2026-12-16 00:00:00', t."planName" || ' — Dec 16, 2026 – Jan 15, 2027',
    7000, 0, 420, 0, 0, 7420,
    'First month of the membership a team member added on Dec 16, 2026. It was not billed when the membership was added; this invoice was created afterwards at the owner''s request.',
    'pay_' || md5(random()::text || clock_timestamp()::text), timezone('utc', now()), timezone('utc', now())
  FROM target t
  ON CONFLICT ("id") DO NOTHING
  RETURNING "id", "organizationId", "memberId", "subscriptionId", "totalCents"
),
new_line AS (
  INSERT INTO "InvoiceLineItem" ("id", "invoiceId", "description", "quantity", "unitCents", "totalCents", "sortOrder")
  SELECT 'ili_bryson_ayers_first_month', n."id", t."planName", 1, 7000, 7000, 0
  FROM new_invoice n
  CROSS JOIN target t
  ON CONFLICT ("id") DO NOTHING
  RETURNING "id"
)
-- The same history entry createInvoice writes.
INSERT INTO "AuditLog" ("id", "organizationId", "action", "entityType", "entityId", "after", "metadata", "createdAt")
SELECT
  'audit_bryson_ayers_first_month',
  n."organizationId",
  'billing.invoice-edit',
  'Invoice',
  n."id",
  jsonb_build_object('memberId', n."memberId", 'subscriptionId', n."subscriptionId", 'status', 'SCHEDULED', 'subtotalCents', 7000, 'taxCents', 420, 'totalCents', n."totalCents", 'lineItemId', (SELECT "id" FROM new_line)),
  jsonb_build_object('created', true, 'via', 'migration 20261216200000_bryson_ayers_first_invoice'),
  timezone('utc', now())
FROM new_invoice n
ON CONFLICT ("id") DO NOTHING;
