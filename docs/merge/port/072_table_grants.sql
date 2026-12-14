-- 072: the tables the port added after 003_grants.sql never got their grants.
--
-- 003 grants on an explicit list of the ported tables. Everything created after it —
-- payments, closed periods, purchase receipts and returns, the AI usage log — was
-- created without a GRANT, so `authenticated` could not read or write them at all:
-- 42501 on every query, whatever the policy said. On a fresh install that is the
-- payments screen saying «تعذر تحميل: التحصيلات» on every page, with the list empty.
-- The local database this was developed against had been built by hand before those
-- migrations existed, which is why nobody saw it: the tables were there and granted,
-- and only a database built from the repository was missing them.
--
-- The list stays explicit rather than "every table in public": a wildcard grant would
-- quietly cover the next table too, and then nobody would notice the day it arrived
-- without a policy. tests/sql/table-grants.sh fails when a table with a policy has no
-- grant, so the next one is caught when it is written.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ns_payments','ns_closed_periods','ns_purchase_receipts','ns_purchase_receipt_lines',
    'ns_purchase_returns','ns_purchase_return_lines','ns_ai_usage'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END $$;
