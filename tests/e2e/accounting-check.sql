-- Double-entry verification straight from the database, independent of the UI.
-- Run against a database that has had real activity (see ui-flow.mjs):
--   psql -v org_id=<org id> -f tests/e2e/accounting-check.sql
-- Without -v org_id it checks every organization.
\set ON_ERROR_STOP on

\echo '== journals that do not balance (must be empty) =='
WITH lines AS (
  SELECT j.org_id, j.id,
         COALESCE(SUM((l->>'debit')::numeric), 0)  AS debit,
         COALESCE(SUM((l->>'credit')::numeric), 0) AS credit
  FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
  WHERE (:'org_id' = '' OR j.org_id = :'org_id')
  GROUP BY 1, 2
)
SELECT org_id, id, debit, credit, debit - credit AS difference
FROM lines WHERE debit <> credit;

\echo '== totals: debits must equal credits =='
SELECT COUNT(*) AS journals,
       SUM((l->>'debit')::numeric)  AS total_debit,
       SUM((l->>'credit')::numeric) AS total_credit,
       SUM((l->>'debit')::numeric) - SUM((l->>'credit')::numeric) AS difference
FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
WHERE (:'org_id' = '' OR j.org_id = :'org_id');

\echo '== trial balance by account (closing = debit - credit for assets/expenses) =='
SELECT l->>'code' AS code,
       SUM((l->>'debit')::numeric)  AS debit,
       SUM((l->>'credit')::numeric) AS credit,
       SUM((l->>'debit')::numeric) - SUM((l->>'credit')::numeric) AS net
FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
WHERE (:'org_id' = '' OR j.org_id = :'org_id')
GROUP BY 1 ORDER BY 1;

\echo '== income statement and the balance-sheet equation =='
WITH tb AS (
  SELECT left(l->>'code', 1) AS cls,
         SUM((l->>'debit')::numeric)  AS debit,
         SUM((l->>'credit')::numeric) AS credit
  FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
  WHERE (:'org_id' = '' OR j.org_id = :'org_id')
  GROUP BY 1
), x AS (
  SELECT
    COALESCE(SUM(CASE WHEN cls = '1' THEN debit - credit END), 0) AS assets,
    COALESCE(SUM(CASE WHEN cls = '2' THEN credit - debit END), 0) AS liabilities,
    COALESCE(SUM(CASE WHEN cls = '3' THEN credit - debit END), 0) AS equity,
    COALESCE(SUM(CASE WHEN cls = '4' THEN credit - debit END), 0) AS revenue,
    COALESCE(SUM(CASE WHEN cls = '5' THEN debit - credit END), 0) AS expenses
  FROM tb
)
SELECT assets, liabilities, equity, revenue, expenses,
       revenue - expenses AS net_profit,
       assets - (liabilities + equity + (revenue - expenses)) AS balance_sheet_difference
FROM x;

\echo '== money accounts (cash 1101, bank 1102) must never go below zero =='
SELECT l->>'code' AS code,
       SUM((l->>'debit')::numeric) - SUM((l->>'credit')::numeric) AS balance
FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
WHERE (:'org_id' = '' OR j.org_id = :'org_id') AND l->>'code' IN ('1101','1102')
GROUP BY 1 ORDER BY 1;

\echo '== entries that drove a money account negative (must be empty) =='
WITH bal AS (
  SELECT j.org_id, j.id, l->>'code' AS code,
         SUM((l->>'debit')::numeric) - SUM((l->>'credit')::numeric) AS delta,
         MIN(j.data->>'date') AS date
  FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
  WHERE (:'org_id' = '' OR j.org_id = :'org_id') AND l->>'code' IN ('1101','1102')
  GROUP BY 1, 2, 3
), run AS (
  SELECT org_id, code, date, SUM(delta) OVER (PARTITION BY org_id, code ORDER BY date, id) AS balance
  FROM bal
)
SELECT * FROM run WHERE balance < -0.005;
