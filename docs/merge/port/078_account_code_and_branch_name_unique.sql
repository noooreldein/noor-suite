-- 078: one code per company, one branch name per company — in the database, not the browser.
--
-- The journal keys its lines by account code, not by account id: ns_journal_page builds a code
-- per line and every report, the trial balance included, groups by it. So two accounts holding
-- the same code are not two accounts, they are one account with two names, and the report adds
-- them together and looks right. The only check was in AccountingPage, in the browser, which
-- saves nobody who writes through the API, imports a file, or opens two tabs.
--
-- The same shape in BranchesModal: the name is checked in the component and the table has no
-- opinion, so a second branch called «فرع طلخا» is one transfer away from moving stock to a
-- name that resolves to whichever row came back first.
--
-- A unique index on data that is already duplicated would fail halfway and leave the operator
-- guessing. So each check runs first and refuses the whole migration with the offending values
-- named: a migration that refuses to run on bad data is doing its job; one that runs and hides
-- it is not.
DO $$
DECLARE
  n integer := 0;
  sample text := '';
  r record;
BEGIN
  FOR r IN
    SELECT org_id, code, count(*) AS dupes
      FROM public.ns_led_accounts
     WHERE code IS NOT NULL AND btrim(code) <> ''
     GROUP BY org_id, code
    HAVING count(*) > 1
  LOOP
    n := n + 1;
    IF n <= 10 THEN sample := sample || format('[org %s code %s x%s] ', r.org_id, r.code, r.dupes); END IF;
  END LOOP;
  IF n > 0 THEN
    RAISE EXCEPTION 'account codes are already shared: % duplicate code(s): %', n, sample
      USING HINT = 'renumber or merge these accounts before applying 078';
  END IF;

  n := 0; sample := '';
  FOR r IN
    SELECT org_id, lower(btrim(data->>'name')) AS name, count(*) AS dupes
      FROM public.ns_branches
     WHERE coalesce(btrim(data->>'name'), '') <> ''
     GROUP BY org_id, lower(btrim(data->>'name'))
    HAVING count(*) > 1
  LOOP
    n := n + 1;
    IF n <= 10 THEN sample := sample || format('[org %s branch %s x%s] ', r.org_id, r.name, r.dupes); END IF;
  END LOOP;
  IF n > 0 THEN
    RAISE EXCEPTION 'branch names are already shared inside a company: % duplicate name(s): %', n, sample
      USING HINT = 'rename these branches before applying 078';
  END IF;
END $$;

-- the code, scoped to the company: two companies may both have a «1101»
CREATE UNIQUE INDEX IF NOT EXISTS ns_led_accounts_org_code_key
  ON public.ns_led_accounts (org_id, code)
  WHERE code IS NOT NULL AND btrim(code) <> '';

-- the branch name, case- and space-insensitive, scoped to the company
CREATE UNIQUE INDEX IF NOT EXISTS ns_branches_org_name_key
  ON public.ns_branches (org_id, lower(btrim(data->>'name')))
  WHERE coalesce(btrim(data->>'name'), '') <> '';
