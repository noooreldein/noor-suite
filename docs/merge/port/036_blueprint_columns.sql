-- ns_blueprints exists twice.
--
-- 001_tables.sql creates ns_blueprints for the business app: created_date,
-- updated_date, approved_date, and no review columns. 026 creates the analysis
-- engine's version of the same table with `CREATE TABLE IF NOT EXISTS`, which on
-- a fresh install finds the first one already there and does nothing. So a
-- database built from the dump plus every migration has the business app's
-- columns and not the engine's, and the app's blueprint row map names columns
-- that are not there: every save fails, on a fresh install only.
--
-- Found by tests/sql/row-maps.mjs, which compares each row map against
-- information_schema in the database built from the dump plus the migrations —
-- the schema a customer actually gets.
--
-- The fix adds what the engine's writer needs, and keeps the old columns: the
-- business app's screens still read created_date and approved_date.

BEGIN;

ALTER TABLE public.ns_blueprints ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE public.ns_blueprints ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE public.ns_blueprints ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE public.ns_blueprints ADD COLUMN IF NOT EXISTS updated_at timestamptz;

-- the engine's timestamps start from the business app's, so a row made before
-- this migration does not appear to have been created at the moment of upgrade
UPDATE public.ns_blueprints
   SET created_at = COALESCE(created_at, created_date, now())
 WHERE created_at IS NULL;
UPDATE public.ns_blueprints
   SET updated_at = COALESCE(updated_at, updated_date, created_at, now())
 WHERE updated_at IS NULL;

ALTER TABLE public.ns_blueprints ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE public.ns_blueprints ALTER COLUMN updated_at SET DEFAULT now();

COMMIT;
