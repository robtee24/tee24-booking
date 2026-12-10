-- Safety net: drop any app session that sits inside an open transaction for 30 seconds.
-- No schema or data changes.
--
-- A serverless function can be paused the moment its response has gone out. If it was
-- part-way through a write, the transaction stays open in the database, holding its
-- row locks and one of the pooled connections, until that function instance happens to
-- be woken again. On 2026-12-10 a kiosk "last seen" write left open this way blocked
-- every later check-in from that kiosk and starved unrelated requests of connections.
--
-- With this setting Postgres ends such a session itself: the abandoned work is rolled
-- back and the locks are released. Only time spent idle *inside* a transaction counts —
-- long-running statements and ordinary idle pooled connections are not affected. No
-- transaction in the app waits on an outside service mid-way, and the gaps between its
-- statements are milliseconds, so 30 seconds is far above anything legitimate.
--
-- Applies to tee24_app (what the app connects as at runtime) only; migrations run as
-- postgres and are not affected. Takes effect for new database sessions, so it phases
-- in as the pooler renews its connections.
--
-- To undo:  ALTER ROLE tee24_app RESET idle_in_transaction_session_timeout;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tee24_app') THEN
    ALTER ROLE tee24_app SET idle_in_transaction_session_timeout = '30s';
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  -- Never fail a deploy over this; Admin can apply it by hand from the SQL editor.
  RAISE NOTICE 'tee24_app idle_in_transaction_session_timeout not set: insufficient privilege';
END $$;
