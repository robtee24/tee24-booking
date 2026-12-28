-- Failed payments: three retries, one message, and nothing left unpaid past the next renewal.
--
-- "MembershipSubscription"."missedRenewals": renewals in a row that were never paid
-- and were cancelled the day before the next one. 0 for everyone to start with; a paid
-- renewal sets it back to 0; at 2 the membership ends. Door access is off while it is
-- above 0.
--
-- "Invoice"."failureNoticeAt": when the member was told this payment failed. They are
-- told once per invoice. Invoices that are already past due are marked as told, so the
-- next retry does not send those members a second "payment failed" message.
--
-- Retry schedule: locations still on the old 3, 5, 7, 7 (five attempts) move to
-- 3, 7, 10 (the first charge and three retries, on days 3, 10 and 20).
--
-- "Payment failed" wording: the text and email now say door access has been removed,
-- that the card will be retried, and where to update the card or cancel. Only rows that
-- still hold the previous standard wording are changed; edited ones are left alone.
--
-- Additive and safe to run twice.
-- Undo: ALTER TABLE "MembershipSubscription" DROP COLUMN "missedRenewals";
--       ALTER TABLE "Invoice" DROP COLUMN "failureNoticeAt";

ALTER TABLE "MembershipSubscription" ADD COLUMN IF NOT EXISTS "missedRenewals" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "failureNoticeAt" TIMESTAMP(3);

UPDATE "Invoice" SET "failureNoticeAt" = "updatedAt"
WHERE "status" IN ('PAST_DUE', 'FAILED') AND "failureNoticeAt" IS NULL;

UPDATE "Location" SET "dunningRetryDays" = '[3, 7, 10]'::jsonb
WHERE "dunningRetryDays" = '[3, 5, 7, 7]'::jsonb;

UPDATE "MessageTemplate" SET "body" = 'Hi {first_name}, your Tee24 payment failed {time_of_day} and your door access has been removed. We will retry your card, and your access comes back as soon as a payment goes through. Update your card: {portal_url}/billing Or cancel your membership: {portal_url}/membership', "updatedAt" = CURRENT_TIMESTAMP
WHERE "eventKey" = 'payment.failed' AND "channel" = 'SMS'
  AND "body" = 'Hi {first_name}, we wanted to give you a heads up that your Tee24 payment failed {time_of_day}. You can update your card or cancel your membership here: {portal_url}';

UPDATE "MessageTemplate" SET "subject" = 'Action needed: your payment of {amount} failed', "body" = 'Hi {first_name},<br><br>Your payment of <strong>{amount}</strong> didn''t go through {time_of_day}, so your door access is off until it is paid.<br><br>We will retry your card over the next few weeks, and door access comes back as soon as a payment goes through. To sort it out sooner, update your card here: <a href="{portal_url}/billing">{portal_url}/billing</a><br><br>If you would rather not continue, you can cancel your membership here: <a href="{portal_url}/membership">{portal_url}/membership</a>', "updatedAt" = CURRENT_TIMESTAMP
WHERE "eventKey" = 'payment.failed' AND "channel" = 'EMAIL'
  AND "body" = 'Hi {first_name},<br><br>Your payment of <strong>{amount}</strong> for {plan_name} didn''t go through (card ending {card_last4}).<br><br>Update your card to avoid interruption: <a href="{portal_url}">{portal_url}</a>';
