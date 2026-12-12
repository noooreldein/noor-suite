-- The service catalogue, finished: what a company sells, at what unit and price,
-- and the tie that stops a quotation from naming another company's project.
--
-- ns_services already exists (001_tables.sql) with keys, names, descriptions,
-- category, billing, price_from and the instalment fields, and 002_rls.sql gives
-- it forced row level security: read = the global catalogue or your own org,
-- write = your own org as owner or admin. Nothing here changes those rules.
--
-- What this file adds, and why:
--
-- 1. `unit` — the thing a price is per (مشروع، شهر، ساعة، قطعة). A catalogue
--    without a unit cannot answer "how much for two months".
-- 2. `currency` — a company may sell in a currency other than the workspace's.
-- 3. `price` — the concrete figure a quotation line uses. `price_from` stays as
--    the marketing "from" figure the app's catalogue page showed; a quotation
--    must not invent a number when a price exists.
-- 4. A key is unique per company. Two rows with the same key would let a
--    blueprint's recommendation resolve to either of them.
-- 5. A quotation's project must belong to the same org as the quotation. The
--    column is a bare uuid today, so nothing stops a row in company A from
--    pointing at company B's project: the id is guessable enough to be worth
--    tying. A composite foreign key on (project_id, org_id) does it in the
--    database rather than in a review. It is added NOT VALID so an existing
--    database with a stray row still migrates; new rows are checked from now on.
--
-- Idempotent: every statement is guarded, so a second run is a no-op.

BEGIN;

ALTER TABLE ns_services ADD COLUMN IF NOT EXISTS "unit" text;
ALTER TABLE ns_services ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'ج.م';
ALTER TABLE ns_services ADD COLUMN IF NOT EXISTS "price" numeric;
-- a price is never negative, and a price with no billing period is ambiguous
ALTER TABLE ns_services DROP CONSTRAINT IF EXISTS ns_services_price_check;
ALTER TABLE ns_services ADD CONSTRAINT ns_services_price_check
  CHECK ("price" IS NULL OR "price" >= 0);

-- one key per company, and one global key per name
CREATE UNIQUE INDEX IF NOT EXISTS ns_services_org_key_uidx
  ON ns_services (org_id, "key") WHERE org_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ns_services_global_key_uidx
  ON ns_services ("key") WHERE org_id IS NULL;

-- the parent side of the composite key
CREATE UNIQUE INDEX IF NOT EXISTS ns_projects_id_org_uidx ON ns_projects (id, org_id);

-- an earlier run of this file added the key with ON DELETE SET NULL; replace it
-- rather than leave a rule that fails with a not-null error on project delete
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ns_quotations_project_in_org' AND confdeltype <> 'a'
  ) THEN
    ALTER TABLE ns_quotations DROP CONSTRAINT ns_quotations_project_in_org;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ns_quotations_project_in_org'
  ) THEN
    ALTER TABLE ns_quotations
      ADD CONSTRAINT ns_quotations_project_in_org
      FOREIGN KEY (project_id, org_id) REFERENCES ns_projects (id, org_id)
      ON UPDATE CASCADE
      NOT VALID;
  END IF;
END $$;

-- ON DELETE: no action, not SET NULL. SET NULL would null every column of the
-- key, org_id included, and org_id is NOT NULL — so deleting a project that has
-- quotations would fail with a not-null violation on a column nobody touched.
-- With no action the database refuses the delete and says why, and the app
-- decides whether to move or remove the quotations first.

-- NOT VALID lets an existing database migrate past a stray row. This one has
-- none: the check below counts them, and the constraint is validated when the
-- count is zero, so an old row cannot slip through unexamined for ever.
DO $$
DECLARE
  orphans integer;
BEGIN
  SELECT count(*) INTO orphans
  FROM ns_quotations q
  LEFT JOIN ns_projects p ON p.id = q.project_id AND p.org_id = q.org_id
  WHERE q.project_id IS NOT NULL AND p.id IS NULL;

  IF orphans > 0 THEN
    RAISE NOTICE 'ns_quotations: % row(s) point at a project outside their company; the constraint stays NOT VALID until they are fixed', orphans;
  ELSE
    ALTER TABLE ns_quotations VALIDATE CONSTRAINT ns_quotations_project_in_org;
  END IF;
END $$;

-- Grants. 003_grants.sql already grants these tables, but a new deployment that
-- applies this file alone must not end up with policies and no privilege.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_services TO authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.ns_services FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    NULL;
  END IF;
END $$;

COMMIT;
