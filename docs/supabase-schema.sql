-- =============================================================================
-- Noor Suite — complete Supabase schema (v3.2.0)
-- =============================================================================
-- This script is IDEMPOTENT: every statement is CREATE IF NOT EXISTS /
-- CREATE OR REPLACE / DROP-IF-EXISTS-then-CREATE, so it can run safely on a
-- brand-new empty project as well as on an existing installation.
--
-- Install (fresh project):
--   1. Create a Supabase project (dashboard or CLI).
--   2. Dashboard -> SQL Editor -> paste this whole file -> Run.
--   3. Authentication -> Providers -> Email: enable signup.
--      (Optional) Auth -> Emails -> disable "Confirm email" for instant signup,
--      or keep confirmations if you prefer approving users manually.
--   4. Build the frontend with the project URL + anon key:
--        VITE_SUPABASE_URL=https://<ref>.supabase.co \
--        VITE_SUPABASE_ANON_KEY=<anon-key> npm run build
--      Without env vars the app falls back to the built-in hosted deployment.
--
-- Security model:
--   * The frontend only ever holds the PUBLIC anon key — safe because every
--     table is protected by Row Level Security.
--   * Data rows are org-scoped: members of an organization see its rows; the
--     write/delete rights depend on the member's role matrix below.
--   * Legacy rows created before the multi-tenant layer (org_id IS NULL)
--     stay visible only to their original owner.
--   * The service_role key must NEVER appear in the frontend.
-- =============================================================================

-- =============================================================================
-- 1) Data tables — one generic row shape, org-scoped
-- =============================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ns_products','ns_partners','ns_invoices','ns_leads','ns_employees',
    'ns_attendance','ns_tasks','ns_ledger','ns_purchase_orders',
    'ns_notifications','ns_stock_moves','ns_shifts','ns_accounts','ns_journals',
    'ns_branches','ns_backups'
  ]
  LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS public.%I (
      id text PRIMARY KEY,
      user_id uuid NOT NULL DEFAULT auth.uid(),
      org_id text,
      data jsonb NOT NULL,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now())', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;

  -- cloud snapshots: the app stores the payload size for its backup list
  -- (src/lib/backend.ts createBackup/listBackups select `size`); without this
  -- column every backup insert fails with 400 and the feature is silently dead.
  EXECUTE 'ALTER TABLE public.ns_backups ADD COLUMN IF NOT EXISTS size bigint';

  -- settings are strictly per-user (never org-scoped)
  EXECUTE 'CREATE TABLE IF NOT EXISTS public.ns_settings (
    id text PRIMARY KEY,
    user_id uuid NOT NULL DEFAULT auth.uid(),
    data jsonb NOT NULL,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now())';
  EXECUTE 'ALTER TABLE public.ns_settings ENABLE ROW LEVEL SECURITY';

  -- idempotency log for composite operations (written only via ns_apply_op)
  EXECUTE 'CREATE TABLE IF NOT EXISTS public.ns_ops (
    id text PRIMARY KEY,
    org_id text,
    user_id uuid,
    created_at timestamptz DEFAULT now())';
  EXECUTE 'ALTER TABLE public.ns_ops ENABLE ROW LEVEL SECURITY';
END $$;
-- 2) Multi-tenant layer — organizations, members, invites
-- =============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'ns_orgs') THEN
    CREATE TABLE public.ns_orgs (
      id text PRIMARY KEY,
      name text NOT NULL,
      owner_id uuid NOT NULL,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'ns_members') THEN
    CREATE TABLE public.ns_members (
      id text PRIMARY KEY,
      org_id text NOT NULL REFERENCES public.ns_orgs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      role text NOT NULL,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      UNIQUE (org_id, user_id));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'ns_invites') THEN
    CREATE TABLE public.ns_invites (
      id text PRIMARY KEY,
      org_id text NOT NULL,
      code text NOT NULL UNIQUE,
      role text NOT NULL,
      used boolean NOT NULL DEFAULT false,
      expires_at timestamptz,
      created_at timestamptz DEFAULT now());
  END IF;
END $$;
-- ===== migrations for existing databases (all no-op on a fresh install) =====
-- org-layer tables predate updated_at; the ns_touch trigger below needs it
ALTER TABLE public.ns_orgs ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
ALTER TABLE public.ns_members ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
ALTER TABLE public.ns_invites ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
-- pre-2.8 data tables lack org_id (upgrade from a single-user install)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_products','ns_partners','ns_invoices','ns_leads','ns_employees','ns_attendance','ns_tasks','ns_ledger','ns_purchase_orders','ns_notifications','ns_stock_moves','ns_shifts','ns_accounts','ns_journals','ns_branches','ns_backups']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS org_id text', t);
  END LOOP;
END $$;


-- keep updated_at fresh on every write (PostgREST upserts don't set it)
CREATE OR REPLACE FUNCTION public.ns_touch() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ns_products','ns_partners','ns_invoices','ns_leads','ns_employees',
    'ns_attendance','ns_tasks','ns_ledger','ns_purchase_orders',
    'ns_notifications','ns_stock_moves','ns_shifts','ns_accounts','ns_journals',
    'ns_branches','ns_backups','ns_settings','ns_orgs','ns_members','ns_invites'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS ns_touch ON public.%I', t);
    EXECUTE format('CREATE TRIGGER ns_touch BEFORE UPDATE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.ns_touch()', t);
  END LOOP;
END $$;


-- =============================================================================
ALTER TABLE public.ns_orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_invites ENABLE ROW LEVEL SECURITY;

-- RLS helpers (SECURITY DEFINER breaks the policy-recursion cycle: a policy
-- on ns_members must never query ns_members directly)
-- A marker the deploy can wait for. PostgREST reloads its schema cache when it
-- gets the NOTIFY, but asynchronously: a request that arrives before the reload
-- finishes sees the old cache and fails with PGRST202, which looks like a broken
-- app and logs nothing. The migrate step polls this function until it answers
-- with the version the schema file carries.
CREATE OR REPLACE FUNCTION public.ns_schema_version() RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT '2026-12-12.1'::text $$;
REVOKE ALL ON FUNCTION public.ns_schema_version() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_schema_version() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.ns_my_orgs() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT org_id FROM public.ns_members WHERE user_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION public.ns_my_orgs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_my_orgs() TO authenticated;

CREATE OR REPLACE FUNCTION public.ns_orgs_with_roles(p_roles text[]) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT org_id FROM public.ns_members WHERE user_id = auth.uid() AND role = ANY(p_roles)
$$;
REVOKE ALL ON FUNCTION public.ns_orgs_with_roles(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_orgs_with_roles(text[]) TO authenticated;

-- organization + membership policies
DROP POLICY IF EXISTS org_select ON public.ns_orgs;
CREATE POLICY org_select ON public.ns_orgs FOR SELECT
  USING (owner_id = auth.uid() OR id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS org_insert ON public.ns_orgs;
CREATE POLICY org_insert ON public.ns_orgs FOR INSERT WITH CHECK (owner_id = auth.uid());
DROP POLICY IF EXISTS org_update ON public.ns_orgs;
CREATE POLICY org_update ON public.ns_orgs FOR UPDATE USING (owner_id = auth.uid());

DROP POLICY IF EXISTS mem_select ON public.ns_members;
CREATE POLICY mem_select ON public.ns_members FOR SELECT
  USING (user_id = auth.uid() OR org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS mem_insert_owner ON public.ns_members;
-- bootstrap only: a user may create their OWN owner membership of an org they own;
-- every other membership is granted exclusively through ns_join_org(code)
CREATE POLICY mem_insert_owner ON public.ns_members FOR INSERT
  WITH CHECK (role = 'owner' AND org_id IN (SELECT id FROM public.ns_orgs WHERE owner_id = auth.uid()));
DROP POLICY IF EXISTS mem_update ON public.ns_members;
CREATE POLICY mem_update ON public.ns_members FOR UPDATE
  USING (org_id IN (SELECT id FROM public.ns_orgs WHERE owner_id = auth.uid()));
DROP POLICY IF EXISTS mem_delete ON public.ns_members;
CREATE POLICY mem_delete ON public.ns_members FOR DELETE
  USING (org_id IN (SELECT id FROM public.ns_orgs WHERE owner_id = auth.uid()));

DROP POLICY IF EXISTS inv_select ON public.ns_invites;
CREATE POLICY inv_select ON public.ns_invites FOR SELECT
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager'])));
DROP POLICY IF EXISTS inv_insert ON public.ns_invites;
CREATE POLICY inv_insert ON public.ns_invites FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager'])));
DROP POLICY IF EXISTS inv_update ON public.ns_invites;
CREATE POLICY inv_update ON public.ns_invites FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager'])));
DROP POLICY IF EXISTS inv_delete ON public.ns_invites;
CREATE POLICY inv_delete ON public.ns_invites FOR DELETE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'])));

-- invite redemption — server-validated join (only path to a non-owner membership)
CREATE OR REPLACE FUNCTION public.ns_join_org(p_code text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org text; v_role text; v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT i.org_id, i.role INTO v_org, v_role
    FROM public.ns_invites i
    WHERE i.code = p_code AND i.used = false
      AND (i.expires_at IS NULL OR i.expires_at > now())
    LIMIT 1;
  IF v_org IS NULL THEN RAISE EXCEPTION 'كود الدعوة غير صالح أو منتهي'; END IF;
  IF EXISTS (SELECT 1 FROM public.ns_members WHERE org_id = v_org AND user_id = v_user) THEN
    UPDATE public.ns_invites SET used = true WHERE code = p_code;
    RETURN v_org;
  END IF;
  INSERT INTO public.ns_members (id, org_id, user_id, role)
    VALUES ('mem_' || substr(md5(random()::text), 1, 10), v_org, v_user, v_role);
  UPDATE public.ns_invites SET used = true WHERE code = p_code;
  RETURN v_org;
END $$;
REVOKE ALL ON FUNCTION public.ns_join_org(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_join_org(text) TO authenticated;

-- =============================================================================
-- 3) Data-table policies — role matrix
-- =============================================================================
-- SELECT: member of the org (legacy: original owner of an org_id-less row)
-- INSERT/UPDATE: role-dependent write matrix
-- DELETE: senior roles only; posted accounting entries (accounts/journals/
--          ledger) are deletable by the owner alone.
DO $$
DECLARE
  t text; writers text; deleters text;
  tables text[] := ARRAY[
    'ns_products','ns_partners','ns_invoices','ns_leads','ns_employees',
    'ns_attendance','ns_tasks','ns_ledger','ns_purchase_orders',
    'ns_notifications','ns_stock_moves','ns_shifts','ns_accounts','ns_journals',
    'ns_branches'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_select ON public.%I', t);
    EXECUTE format('CREATE POLICY ns_select ON public.%I FOR SELECT USING (
      (org_id IS NULL AND user_id = auth.uid())
      OR org_id IN (SELECT public.ns_my_orgs()))', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['ns_backups'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_select ON public.%I', t);
    EXECUTE format('CREATE POLICY ns_select ON public.%I FOR SELECT USING (
      (org_id IS NULL AND user_id = auth.uid())
      OR org_id IN (SELECT public.ns_my_orgs()))', t);
  END LOOP;

  writers := '{owner,manager,warehouse}'; deleters := '{owner,manager,warehouse}';
  FOREACH t IN ARRAY ARRAY['ns_products'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['ns_partners','ns_invoices'] LOOP
    writers := '{owner,manager,accountant,cashier,sales}'; deleters := '{owner,manager}';
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager,sales}'; deleters := '{owner,manager}';
  FOREACH t IN ARRAY ARRAY['ns_leads'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager}'; deleters := '{owner,manager}';
  FOREACH t IN ARRAY ARRAY['ns_employees','ns_attendance','ns_tasks'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager,accountant}'; deleters := '{owner}';
  FOREACH t IN ARRAY ARRAY['ns_ledger','ns_accounts','ns_journals'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager,warehouse,accountant}'; deleters := '{owner,manager}';
  FOREACH t IN ARRAY ARRAY['ns_purchase_orders'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager,cashier,warehouse,sales}'; deleters := '{owner,manager}';
  FOREACH t IN ARRAY ARRAY['ns_notifications','ns_stock_moves'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager,cashier}'; deleters := '{owner,manager}';
  FOREACH t IN ARRAY ARRAY['ns_shifts'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  writers := '{owner,manager,warehouse}'; deleters := '{owner,manager}';
  FOREACH t IN ARRAY ARRAY['ns_branches'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I; CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, writers);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(%L)) OR (org_id IS NULL AND user_id = auth.uid()))', t, t, deleters);
  END LOOP;

  -- snapshots: any member may read; owner/manager may write/delete
  FOREACH t IN ARRAY ARRAY['ns_backups'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I; CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(ARRAY[''owner'',''manager''])) OR (org_id IS NULL AND user_id = auth.uid()))', t, t);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I; CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(ARRAY[''owner'',''manager''])) OR (org_id IS NULL AND user_id = auth.uid()))', t, t);
  END LOOP;

  -- settings: strictly the owner's own row
  EXECUTE 'DROP POLICY IF EXISTS ns_own ON public.ns_settings';
  EXECUTE 'CREATE POLICY ns_own ON public.ns_settings FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)';
END $$;

-- =============================================================================
-- 4) ns_apply_op — atomic composite operations with idempotency + hardened permissions
-- =============================================================================
-- Applies an operation = { opId, orgId, upserts[], deltas[], deletes[] } in a
-- single transaction:
--   * opId  : idempotency key — a repeated request (e.g. after a lost HTTP
--             response) returns ok without re-applying anything.
--   * deltas: per-branch stock changes, applied against the locked product row
--             (server-side source of truth, no lost updates), rejected when
--             stock is insufficient — the whole operation rolls back cleanly.
--   * upserts/deletes: fixed table allowlist + a per-table role matrix enforced
--             INSIDE this function (it runs as SECURITY DEFINER and bypasses
--             RLS), plus row-ownership checks — an existing id belonging to
--             another org/user can never be overwritten.
-- Business rejections return {ok:false, code, msg}; transport failures raise
-- nothing and are retried safely by the client (idempotency key).

CREATE OR REPLACE FUNCTION public.ns_apply_op(p_op jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_user uuid := auth.uid();
  v_org text := p_op->>'orgId';
  v_opid text := p_op->>'opId';
  v_role text; u jsonb; d jsonb; t text; e jsonb;
  v_id text; v_br text; v_dlt numeric; v_new numeric;
  v_prev jsonb; v_bs jsonb; v_entry jsonb; v_computed jsonb; v_tot numeric;
  v_row_org text; v_row_user uuid; v_req text[];
  v_no text; v_inv jsonb; v_bs_k record;
  pr record;
BEGIN
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'unauthenticated'); END IF;
  IF v_opid IS NULL OR v_org IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'bad_request'); END IF;
  IF EXISTS (SELECT 1 FROM public.ns_ops WHERE id = v_opid) THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true);
  END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = v_org AND m.user_id = v_user;
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','accountant','cashier','warehouse','sales') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden', 'msg', 'ليست لديك صلاحية تنفيذ هذه العملية');
  END IF;

  -- stock deltas: permission = whoever may write stock moves; lock rows, validate, accumulate
  IF jsonb_array_length(COALESCE(p_op->'deltas','[]'::jsonb)) > 0 AND v_role NOT IN ('owner','manager','cashier','warehouse','sales') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden', 'msg', 'دورك لا يسمح بتعديل المخزون');
  END IF;
  -- validate every table and role in the operation BEFORE anything is written:
  -- a RETURN inside the apply loop below commits whatever it already wrote, so
  -- a rejection halfway through used to leave half an operation behind (an
  -- invoice without its stock movement). Validation first makes it all-or-nothing.
  FOR u IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'upserts','[]'::jsonb)) LOOP
    t := u->>'t';
    v_req := CASE t
      WHEN 'ns_products' THEN ARRAY['owner','manager','warehouse']
      WHEN 'ns_partners' THEN ARRAY['owner','manager','accountant','cashier','sales']
      WHEN 'ns_invoices' THEN ARRAY['owner','manager','accountant','cashier','sales']
      WHEN 'ns_stock_moves' THEN ARRAY['owner','manager','cashier','warehouse','sales']
      WHEN 'ns_shifts' THEN ARRAY['owner','manager','cashier']
      WHEN 'ns_ledger' THEN ARRAY['owner','manager','accountant']
      WHEN 'ns_journals' THEN ARRAY['owner','manager','accountant']
      WHEN 'ns_accounts' THEN ARRAY['owner','manager','accountant']
      WHEN 'ns_purchase_orders' THEN ARRAY['owner','manager','warehouse','accountant']
      WHEN 'ns_notifications' THEN ARRAY['owner','manager','accountant','cashier','warehouse','sales']
      WHEN 'ns_branches' THEN ARRAY['owner','manager','warehouse']
      WHEN 'ns_work_orders' THEN ARRAY['owner','manager','sales','warehouse']
      ELSE NULL END;
    IF v_req IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_table', 'msg', 'جدول غير مسموح: ' || t); END IF;
    IF NOT (v_role = ANY(v_req)) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_role', 'msg', 'دورك لا يسمح بالكتابة في ' || t); END IF;
  END LOOP;
  FOR d IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'deletes','[]'::jsonb)) LOOP
    t := d->>'t';
    v_req := CASE t
      WHEN 'ns_invoices' THEN ARRAY['owner','manager']
      WHEN 'ns_partners' THEN ARRAY['owner','manager']
      WHEN 'ns_stock_moves' THEN ARRAY['owner','manager']
      WHEN 'ns_shifts' THEN ARRAY['owner','manager']
      WHEN 'ns_purchase_orders' THEN ARRAY['owner','manager']
      WHEN 'ns_notifications' THEN ARRAY['owner','manager','accountant','cashier','warehouse','sales']
      WHEN 'ns_branches' THEN ARRAY['owner','manager']
      WHEN 'ns_work_orders' THEN ARRAY['owner','manager']
      ELSE NULL END;
    IF v_req IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_table'); END IF;
    IF NOT (v_role = ANY(v_req)) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_role'); END IF;
  END LOOP;

  v_computed := '{}'::jsonb;
  FOR d IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'deltas','[]'::jsonb)) LOOP
    v_id := d->>'p'; v_br := d->>'b'; v_dlt := (d->>'d')::numeric;
    IF (v_computed->v_id) IS NULL THEN
      SELECT data INTO v_prev FROM public.ns_products WHERE id = v_id AND (org_id = v_org OR (org_id IS NULL AND user_id = v_user)) FOR UPDATE;
      IF v_prev IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'product_not_found', 'msg', 'منتج غير موجود: ' || v_id); END IF;
      v_bs := COALESCE(v_prev->'branchStock', jsonb_build_object('main', COALESCE(v_prev->'stock', '0'::jsonb)));
      v_computed := v_computed || jsonb_build_object(v_id, jsonb_build_object('prev', v_prev, 'bs', v_bs));
    END IF;
    v_entry := v_computed->v_id;
    v_bs := v_entry->'bs';
    v_new := COALESCE((v_bs->>v_br)::numeric, 0) + v_dlt;
    IF v_new < 0 THEN RETURN jsonb_build_object('ok', false, 'code', 'insufficient_stock', 'msg', 'المخزون غير كافٍ في الفرع (' || COALESCE(v_bs->>v_br, '0') || ' متاح)'); END IF;
    v_computed := v_computed || jsonb_build_object(v_id, jsonb_build_object('prev', v_entry->'prev', 'bs', v_bs || jsonb_build_object(v_br, v_new)));
  END LOOP;

  -- upserts: fixed table allowlist + per-table role matrix + row-ownership check
  FOR u IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'upserts','[]'::jsonb)) LOOP
    t := u->>'t'; e := u->'e';
    IF e IS NULL OR e->>'id' IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'bad_row'); END IF;
    v_req := CASE t
      WHEN 'ns_products' THEN ARRAY['owner','manager','warehouse']
      WHEN 'ns_partners' THEN ARRAY['owner','manager','accountant','cashier','sales']
      WHEN 'ns_invoices' THEN ARRAY['owner','manager','accountant','cashier','sales']
      WHEN 'ns_stock_moves' THEN ARRAY['owner','manager','cashier','warehouse','sales']
      WHEN 'ns_shifts' THEN ARRAY['owner','manager','cashier']
      WHEN 'ns_ledger' THEN ARRAY['owner','manager','accountant']
      WHEN 'ns_journals' THEN ARRAY['owner','manager','accountant']
      WHEN 'ns_accounts' THEN ARRAY['owner','manager','accountant']
      WHEN 'ns_purchase_orders' THEN ARRAY['owner','manager','warehouse','accountant']
      WHEN 'ns_notifications' THEN ARRAY['owner','manager','accountant','cashier','warehouse','sales']
      WHEN 'ns_branches' THEN ARRAY['owner','manager','warehouse']
      WHEN 'ns_work_orders' THEN ARRAY['owner','manager','sales','warehouse']
      ELSE NULL END;
    IF v_req IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_table', 'msg', 'جدول غير مسموح: ' || t); END IF;
    IF NOT (v_role = ANY(v_req)) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_role', 'msg', 'دورك لا يسمح بالكتابة في ' || t); END IF;
    -- the invoice lives in columns now: document + lines, written together
    IF t = 'ns_invoices' THEN
      PERFORM public.ns_invoice_save(e, v_user, v_org);
      CONTINUE;
    END IF;
    IF t = 'ns_journals' THEN
      PERFORM public.ns_journal_save(e, v_user, v_org);
      CONTINUE;
    END IF;
    EXECUTE format('SELECT org_id, user_id FROM public.%I WHERE id = $1', t) INTO v_row_org, v_row_user USING e->>'id';
    IF v_row_org IS NOT NULL OR v_row_user IS NOT NULL THEN
      IF v_row_org IS DISTINCT FROM v_org AND v_row_user IS DISTINCT FROM v_user THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden', 'msg', 'الصف لا يتبع شركتك');
      END IF;
    END IF;
    EXECUTE format('INSERT INTO public.%I (id, user_id, org_id, data, created_at, updated_at) VALUES ($1, $2, $3, $4, now(), now()) ON CONFLICT (id) DO UPDATE SET data = $4, updated_at = now()', t)
      USING e->>'id', v_user, v_org, e;
  END LOOP;

  -- the journal entry says which document it came from, by its number
  FOR u IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'upserts','[]'::jsonb)) LOOP
    IF u->>'t' = 'ns_invoices' THEN
      SELECT doc_no INTO v_no FROM public.ns_invoice_docs WHERE id = u->'e'->>'id';
      IF v_no IS NOT NULL THEN
        UPDATE public.ns_journal_entries j
           SET note = COALESCE(j.note, '') || ' — ' || v_no
         WHERE j.org_id = v_org AND j.ref = u->'e'->>'id'
           AND COALESCE(j.note, '') NOT LIKE '%' || v_no || '%';
      END IF;
    END IF;
  END LOOP;

  -- deletes: same allowlist + matrix, already scoped to org/legacy ownership
  FOR d IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'deletes','[]'::jsonb)) LOOP
    t := d->>'t'; v_id := d->>'id';
    IF t = 'ns_invoices' THEN
      DELETE FROM public.ns_invoice_docs WHERE id = v_id AND org_id = v_org;
      CONTINUE;
    END IF;
    IF t = 'ns_journals' THEN
      DELETE FROM public.ns_journal_entries WHERE id = v_id AND org_id = v_org;
      CONTINUE;
    END IF;
    v_req := CASE t
      WHEN 'ns_invoices' THEN ARRAY['owner','manager']
      WHEN 'ns_partners' THEN ARRAY['owner','manager']
      WHEN 'ns_stock_moves' THEN ARRAY['owner','manager']
      WHEN 'ns_shifts' THEN ARRAY['owner','manager']
      WHEN 'ns_purchase_orders' THEN ARRAY['owner','manager']
      WHEN 'ns_notifications' THEN ARRAY['owner','manager','accountant','cashier','warehouse','sales']
      WHEN 'ns_branches' THEN ARRAY['owner','manager']
      WHEN 'ns_work_orders' THEN ARRAY['owner','manager']
      ELSE NULL END;
    IF v_req IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_table'); END IF;
    IF NOT (v_role = ANY(v_req)) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_role'); END IF;
    EXECUTE format('DELETE FROM public.%I WHERE id = $1 AND (org_id = $2 OR (org_id IS NULL AND user_id = $3))', t)
      USING v_id, v_org, v_user;
  END LOOP;

  FOR pr IN SELECT * FROM jsonb_each(v_computed) LOOP
    SELECT sum(v::numeric) INTO v_tot FROM jsonb_each_text((pr.value)->'bs') AS x(k, v);
    UPDATE public.ns_products SET
      data = jsonb_set(jsonb_set((pr.value)->'prev', '{branchStock}', (pr.value)->'bs'), '{stock}', to_jsonb(v_tot)),
      updated_at = now()
    WHERE id = pr.key;
    -- the same movement lands in the stock table, in this transaction: the two
    -- cannot disagree, and nothing reads the table until a slice proves it
    FOR v_bs_k IN SELECT * FROM jsonb_each_text((pr.value)->'bs') AS x(k, v) LOOP
      PERFORM public.ns_product_stock_apply(v_org, pr.key, v_bs_k.k, v_bs_k.v::numeric);
    END LOOP;
  END LOOP;

  INSERT INTO public.ns_ops (id, org_id, user_id, created_at) VALUES (v_opid, v_org, v_user, now());
  DELETE FROM public.ns_ops WHERE created_at < now() - interval '30 days';
  -- the numbers this operation took, so the screen can show them without a reload
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'no', d.doc_no)), '[]'::jsonb) INTO v_inv
    FROM public.ns_invoice_docs d
   WHERE d.org_id = v_org
     AND d.id IN (SELECT u2->'e'->>'id' FROM jsonb_array_elements(COALESCE(p_op->'upserts','[]'::jsonb)) u2
                   WHERE u2->>'t' = 'ns_invoices');
  RETURN jsonb_build_object('ok', true, 'invoices', COALESCE(v_inv, '[]'::jsonb));
END $fn$;

REVOKE ALL ON FUNCTION public.ns_apply_op(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_apply_op(jsonb) TO authenticated;

-- =============================================================================
-- 5) table grants for the API roles
-- =============================================================================
-- schema-level USAGE: a Supabase project grants this from its platform image,
-- a plain PostgreSQL server does not, and without it every request fails with
-- "permission denied for schema public" before RLS is even consulted.
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;

-- =============================================================================
-- 6) company settings — one row per company (approval limits, and later
--    anything else that belongs to the company rather than to a user)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.ns_company_settings (
  id text PRIMARY KEY,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  org_id text,
  data jsonb NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.ns_company_settings ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS ns_touch ON public.ns_company_settings;
CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_company_settings
  FOR EACH ROW EXECUTE FUNCTION public.ns_touch();

-- every member reads the company's settings; only the owner and managers change them
DROP POLICY IF EXISTS ns_select ON public.ns_company_settings;
CREATE POLICY ns_select ON public.ns_company_settings FOR SELECT USING (
  (org_id IS NULL AND user_id = auth.uid())
  OR org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_insert ON public.ns_company_settings;
CREATE POLICY ns_insert ON public.ns_company_settings FOR INSERT WITH CHECK (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager}'))
  OR (org_id IS NULL AND user_id = auth.uid()));
DROP POLICY IF EXISTS ns_update ON public.ns_company_settings;
CREATE POLICY ns_update ON public.ns_company_settings FOR UPDATE USING (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager}'))
  OR (org_id IS NULL AND user_id = auth.uid()));
DROP POLICY IF EXISTS ns_delete ON public.ns_company_settings;
CREATE POLICY ns_delete ON public.ns_company_settings FOR DELETE USING (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager}'))
  OR (org_id IS NULL AND user_id = auth.uid()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_company_settings TO authenticated;
GRANT SELECT ON public.ns_company_settings TO anon;

-- =============================================================================
-- 7) payroll, advances and leave — one row shape like every other collection
-- =============================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_payroll_runs','ns_advances','ns_leaves'] LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS public.%I (
      id text PRIMARY KEY,
      user_id uuid NOT NULL DEFAULT auth.uid(),
      org_id text,
      data jsonb NOT NULL,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now())', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP TRIGGER IF EXISTS ns_touch ON public.%I', t);
    EXECUTE format('CREATE TRIGGER ns_touch BEFORE UPDATE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.ns_touch()', t);
    -- salaries are not for every role: only the owner and managers read or write them
    EXECUTE format('DROP POLICY IF EXISTS ns_select ON public.%I', t);
    EXECUTE format('CREATE POLICY ns_select ON public.%I FOR SELECT USING (
      org_id IN (SELECT public.ns_orgs_with_roles(''{owner,manager}'')) OR (org_id IS NULL AND user_id = auth.uid()))', t);
    EXECUTE format('DROP POLICY IF EXISTS ns_insert ON public.%I', t);
    EXECUTE format('CREATE POLICY ns_insert ON public.%I FOR INSERT WITH CHECK (
      org_id IN (SELECT public.ns_orgs_with_roles(''{owner,manager}'')) OR (org_id IS NULL AND user_id = auth.uid()))', t);
    EXECUTE format('DROP POLICY IF EXISTS ns_update ON public.%I', t);
    EXECUTE format('CREATE POLICY ns_update ON public.%I FOR UPDATE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(''{owner,manager}'')) OR (org_id IS NULL AND user_id = auth.uid()))', t);
    EXECUTE format('DROP POLICY IF EXISTS ns_delete ON public.%I', t);
    EXECUTE format('CREATE POLICY ns_delete ON public.%I FOR DELETE USING (
      org_id IN (SELECT public.ns_orgs_with_roles(''{owner,manager}'')) OR (org_id IS NULL AND user_id = auth.uid()))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
  END LOOP;
END $$;

-- activity log: who changed what, when (payroll cancellation, share access, and
-- later more). user_id is nullable on purpose: an anonymous share view has no
-- user, and inventing one would make the log lie.
ALTER TABLE IF EXISTS public.ns_activity ALTER COLUMN user_id DROP NOT NULL;

-- activity log: who changed what, when (payroll cancellation, and later more)
CREATE TABLE IF NOT EXISTS public.ns_activity (
  id text PRIMARY KEY,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  org_id text,
  data jsonb NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.ns_activity ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS ns_touch ON public.ns_activity;
CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_activity
  FOR EACH ROW EXECUTE FUNCTION public.ns_touch();
DROP POLICY IF EXISTS ns_select ON public.ns_activity;
CREATE POLICY ns_select ON public.ns_activity FOR SELECT USING (
  (org_id IS NULL AND user_id = auth.uid()) OR org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_insert ON public.ns_activity;
CREATE POLICY ns_insert ON public.ns_activity FOR INSERT WITH CHECK (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager}')) OR (org_id IS NULL AND user_id = auth.uid()));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_activity TO authenticated;

-- work orders: parts + labour for one customer, delivered into an invoice
CREATE TABLE IF NOT EXISTS public.ns_work_orders (
  id text PRIMARY KEY,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  org_id text,
  data jsonb NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.ns_work_orders ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS ns_touch ON public.ns_work_orders;
CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_work_orders
  FOR EACH ROW EXECUTE FUNCTION public.ns_touch();
DROP POLICY IF EXISTS ns_select ON public.ns_work_orders;
CREATE POLICY ns_select ON public.ns_work_orders FOR SELECT USING (
  (org_id IS NULL AND user_id = auth.uid()) OR org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_insert ON public.ns_work_orders;
CREATE POLICY ns_insert ON public.ns_work_orders FOR INSERT WITH CHECK (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager,sales,warehouse}')) OR (org_id IS NULL AND user_id = auth.uid()));
DROP POLICY IF EXISTS ns_update ON public.ns_work_orders;
CREATE POLICY ns_update ON public.ns_work_orders FOR UPDATE USING (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager,sales,warehouse}')) OR (org_id IS NULL AND user_id = auth.uid()));
DROP POLICY IF EXISTS ns_delete ON public.ns_work_orders;
CREATE POLICY ns_delete ON public.ns_work_orders FOR DELETE USING (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager}')) OR (org_id IS NULL AND user_id = auth.uid()));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_work_orders TO authenticated;

-- =============================================================================
-- 8) share links — one frozen document behind one unguessable token
-- =============================================================================
-- Nothing here is readable by anon: the ONLY public door is ns_share_get(),
-- a SECURITY DEFINER function that takes a token and returns exactly one
-- frozen snapshot. No table is granted to anon, so a leaked link cannot list,
-- search or write anything.
CREATE TABLE IF NOT EXISTS public.ns_share_links (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  doc_type text NOT NULL CHECK (doc_type IN ('invoice','quotation','project')),
  doc_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  snapshot jsonb NOT NULL,
  revision int NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
ALTER TABLE public.ns_share_links ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.ns_share_approvals (
  id text PRIMARY KEY,
  link_id text NOT NULL REFERENCES public.ns_share_links(id) ON DELETE CASCADE,
  org_id text NOT NULL,
  viewer_name text NOT NULL,
  revision int NOT NULL,
  approved_at timestamptz DEFAULT now()
);
ALTER TABLE public.ns_share_approvals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ns_select ON public.ns_share_links;
CREATE POLICY ns_select ON public.ns_share_links FOR SELECT USING (
  org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_insert ON public.ns_share_links;
CREATE POLICY ns_insert ON public.ns_share_links FOR INSERT WITH CHECK (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager,sales,accountant}')));
DROP POLICY IF EXISTS ns_update ON public.ns_share_links;
CREATE POLICY ns_update ON public.ns_share_links FOR UPDATE USING (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager,sales,accountant}')));
DROP POLICY IF EXISTS ns_delete ON public.ns_share_links;
CREATE POLICY ns_delete ON public.ns_share_links FOR DELETE USING (
  org_id IN (SELECT public.ns_orgs_with_roles('{owner,manager}')));

-- approvals are written only by the public function, never directly by a client
DROP POLICY IF EXISTS ns_select ON public.ns_share_approvals;
CREATE POLICY ns_select ON public.ns_share_approvals FOR SELECT USING (
  org_id IN (SELECT public.ns_my_orgs()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_share_links TO authenticated;
GRANT SELECT ON public.ns_share_approvals TO authenticated;

/** The ONLY fields a shared document exposes. Built here, on the server, so a
 *  client cannot widen it: no ids, no cost or margin, no other customers. */
CREATE OR REPLACE FUNCTION public.ns_share_snapshot(p_doc_type text, p_doc jsonb, p_org text)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_company text;
  v_customer text;
  v_items jsonb;
BEGIN
  SELECT name INTO v_company FROM public.ns_orgs WHERE id = p_org;
  SELECT data->>'name' INTO v_customer FROM public.ns_partners WHERE id = p_doc->>'partnerId';

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'name', it->>'name',
           'qty', (it->>'qty')::numeric,
           'unit', it->>'unit',
           'price', (it->>'price')::numeric,
           'amount', round(((it->>'qty')::numeric * (it->>'price')::numeric)::numeric, 2)
         )), '[]'::jsonb)
    INTO v_items
    FROM jsonb_array_elements(COALESCE(p_doc->'items', '[]'::jsonb)) it;

  RETURN jsonb_build_object(
    'doc_type', p_doc_type,
    'company', v_company,
    'customer', v_customer,
    'reference', COALESCE(p_doc->>'number', p_doc->>'ref', ''),
    'date', p_doc->>'date',
    'due_date', p_doc->>'dueDate',
    'items', v_items,
    'subtotal', COALESCE((p_doc->>'subtotal')::numeric, (p_doc->>'total')::numeric),
    'vat', COALESCE((p_doc->>'vat')::numeric, 0),
    'total', (p_doc->>'total')::numeric,
    'terms', p_doc->>'terms'
  );
END $$;

/** Create a link: the server builds the snapshot, mints the token and returns it
 *  once. Any live link for the same document is revoked first, so a revised
 *  document never keeps an approval that was given for the old text. */
CREATE OR REPLACE FUNCTION public.ns_share_create(p_doc_type text, p_doc_id text, p_days int DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org text;
  v_doc jsonb;
  v_token text;
  v_id text;
BEGIN
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'no_session'); END IF;
  SELECT org_id INTO v_org FROM public.ns_members
    WHERE user_id = v_user AND role IN ('owner','manager','sales','accountant')
    ORDER BY created_at LIMIT 1;
  IF v_org IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden'); END IF;

  IF p_doc_type = 'invoice' THEN
    -- the share snapshot is frozen at creation, so it is rebuilt from the
    -- document and its lines exactly as the app would show them
    SELECT to_jsonb(d) || jsonb_build_object('id', d.id, 'no', d.doc_no, 'kind', d.kind,
             'partnerId', d.partner_id, 'date', d.doc_date, 'dueDate', d.due_date,
             'subtotal', d.subtotal, 'vat', d.vat, 'total', d.total, 'collected', d.collected,
             'status', d.status, 'note', d.note,
             'items', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                 'productId', l.product_id, 'name', l.name, 'qty', l.qty, 'price', l.price,
                 'unit', l.unit, 'factor', l.factor, 'baseQty', l.base_qty) ORDER BY l.position)
               FROM public.ns_invoice_lines l WHERE l.invoice_id = d.id), '[]'::jsonb))
      INTO v_doc
      FROM public.ns_invoice_docs d WHERE d.id = p_doc_id AND d.org_id = v_org;
  END IF;
  IF v_doc IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'document_not_found'); END IF;

  UPDATE public.ns_share_links SET revoked_at = now()
    WHERE org_id = v_org AND doc_id = p_doc_id AND revoked_at IS NULL;

  v_token := encode(gen_random_bytes(32), 'hex');
  v_id := 'shr_' || encode(gen_random_bytes(8), 'hex');

  INSERT INTO public.ns_share_links (id, org_id, doc_type, doc_id, token_hash, snapshot, revision, created_by, expires_at)
  VALUES (v_id, v_org, p_doc_type, p_doc_id, encode(digest(v_token, 'sha256'), 'hex'),
          public.ns_share_snapshot(p_doc_type, v_doc, v_org), 1, v_user,
          now() + make_interval(days => GREATEST(1, LEAST(COALESCE(p_days, 30), 365))));

  INSERT INTO public.ns_activity (id, org_id, user_id, data)
  VALUES ('act_' || encode(gen_random_bytes(8), 'hex'), v_org, v_user,
          jsonb_build_object('kind','share.create','ref',v_id,'doc',p_doc_id,'at',now()));

  RETURN jsonb_build_object('ok', true, 'token', v_token, 'link_id', v_id);
END $$;

/** The public door. One token in, one frozen document out. */
CREATE OR REPLACE FUNCTION public.ns_share_get(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.ns_share_links; v_appr jsonb;
BEGIN
  IF p_token IS NULL OR length(p_token) < 32 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  SELECT * INTO v_row FROM public.ns_share_links
    WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
      AND revoked_at IS NULL AND expires_at > now();
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;

  SELECT jsonb_build_object('name', a.viewer_name, 'at', a.approved_at, 'revision', a.revision)
    INTO v_appr
    FROM public.ns_share_approvals a
    WHERE a.link_id = v_row.id AND a.revision = v_row.revision
    ORDER BY a.approved_at DESC LIMIT 1;

  -- an anonymous view has no user id, so the row carries enough to investigate
  -- a leak instead: which link, which company, which document, when, and the
  -- coarse client info the proxy passed through
  INSERT INTO public.ns_activity (id, org_id, user_id, data)
  VALUES ('act_' || encode(gen_random_bytes(8), 'hex'), v_row.org_id, NULL,
          jsonb_build_object(
            'kind','share.view','ref',v_row.id,'doc',v_row.doc_id,'doc_type',v_row.doc_type,
            'revision',v_row.revision,'at',now(),
            'client_ip', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'x-forwarded-for', ''),
            'user_agent', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'user-agent', '')
          ));

  -- the name gate is enforced here, not in the page: without an approval for
  -- this exact revision the document does not leave the database
  IF v_appr IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'name_required', 'revision', v_row.revision);
  END IF;

  RETURN jsonb_build_object('ok', true, 'revision', v_row.revision,
                            'document', v_row.snapshot, 'approval', v_appr);
END $$;

/** What a link is, without the document: enough for the page to say who it is
 *  from, which revision, and whether somebody already approved it. */
CREATE OR REPLACE FUNCTION public.ns_share_peek(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.ns_share_links; v_appr jsonb;
BEGIN
  IF p_token IS NULL OR length(p_token) < 32 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  SELECT * INTO v_row FROM public.ns_share_links
    WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
      AND revoked_at IS NULL AND expires_at > now();
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;

  SELECT jsonb_build_object('name', a.viewer_name, 'at', a.approved_at, 'revision', a.revision)
    INTO v_appr
    FROM public.ns_share_approvals a
    WHERE a.link_id = v_row.id AND a.revision = v_row.revision
    ORDER BY a.approved_at DESC LIMIT 1;

  INSERT INTO public.ns_activity (id, org_id, user_id, data)
  VALUES ('act_' || encode(gen_random_bytes(8), 'hex'), v_row.org_id, NULL,
          jsonb_build_object(
            'kind','share.view','ref',v_row.id,'doc',v_row.doc_id,'doc_type',v_row.doc_type,
            'revision',v_row.revision,'at',now(),
            'client_ip', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'x-forwarded-for', ''),
            'user_agent', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'user-agent', '')
          ));

  RETURN jsonb_build_object('ok', true, 'doc_type', v_row.doc_type, 'revision', v_row.revision,
                            'company', COALESCE(v_row.snapshot->'company'->>'name', v_row.snapshot->>'company', ''),
                            'approval', v_appr);
END $$;

/** The viewer gives their name before they can read it; the approval is recorded
 *  against the revision they were shown. */
CREATE OR REPLACE FUNCTION public.ns_share_approve(p_token text, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.ns_share_links;
BEGIN
  IF p_name IS NULL OR length(btrim(p_name)) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'name_required');
  END IF;
  SELECT * INTO v_row FROM public.ns_share_links
    WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
      AND revoked_at IS NULL AND expires_at > now();
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found'); END IF;

  INSERT INTO public.ns_share_approvals (id, link_id, org_id, viewer_name, revision)
  VALUES ('apr_' || encode(gen_random_bytes(8), 'hex'), v_row.id, v_row.org_id, btrim(p_name), v_row.revision);

  INSERT INTO public.ns_activity (id, org_id, user_id, data)
  VALUES ('act_' || encode(gen_random_bytes(8), 'hex'), v_row.org_id, NULL,
          jsonb_build_object(
            'kind','share.approve','ref',v_row.id,'doc',v_row.doc_id,'doc_type',v_row.doc_type,
            'revision',v_row.revision,'by',btrim(p_name),'at',now(),
            'client_ip', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'x-forwarded-for', ''),
            'user_agent', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'user-agent', '')
          ));

  RETURN jsonb_build_object('ok', true, 'revision', v_row.revision, 'document', v_row.snapshot,
                            'approval', jsonb_build_object('name', btrim(p_name), 'revision', v_row.revision));
END $$;

/** Revoke one link, or every live link of the caller's company (kill switch). */
CREATE OR REPLACE FUNCTION public.ns_share_revoke(p_link_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid := auth.uid(); v_org text; v_n int;
BEGIN
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'no_session'); END IF;
  SELECT org_id INTO v_org FROM public.ns_members
    WHERE user_id = v_user AND role IN ('owner','manager') ORDER BY created_at LIMIT 1;
  IF v_org IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden'); END IF;

  IF p_link_id IS NULL THEN
    UPDATE public.ns_share_links SET revoked_at = now() WHERE org_id = v_org AND revoked_at IS NULL;
  ELSE
    UPDATE public.ns_share_links SET revoked_at = now() WHERE org_id = v_org AND id = p_link_id AND revoked_at IS NULL;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'revoked', v_n);
END $$;

REVOKE ALL ON FUNCTION public.ns_share_get(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ns_share_peek(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ns_share_approve(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ns_share_peek(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ns_share_get(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ns_share_approve(text, text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.ns_share_create(text, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_share_create(text, text, int) TO authenticated;
REVOKE ALL ON FUNCTION public.ns_share_revoke(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_share_revoke(text) TO authenticated;

-- =============================================================================
-- 9) reminders — a real scheduler, not a screen that runs when it is opened
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.ns_reminders (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  invoice_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('due_soon','overdue')),
  due_date date,
  run_for date NOT NULL,
  created_at timestamptz DEFAULT now(),
  UNIQUE (org_id, invoice_id, kind, run_for)
);
-- a reminder can be put off or dealt with; both are recorded, never deleted
ALTER TABLE public.ns_reminders ADD COLUMN IF NOT EXISTS snoozed_until date;
ALTER TABLE public.ns_reminders ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE public.ns_reminders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_select ON public.ns_reminders;
CREATE POLICY ns_select ON public.ns_reminders FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_update ON public.ns_reminders;
CREATE POLICY ns_update ON public.ns_reminders FOR UPDATE
  USING (org_id IN (SELECT public.ns_my_orgs()))
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()));
GRANT SELECT, UPDATE ON public.ns_reminders TO authenticated;

/** One pass of the reminder job. Idempotent per day: running it twice on the
 *  same day writes one reminder per invoice, never two. Callable by the cron
 *  container (service role) and safe to call by hand. */
CREATE OR REPLACE FUNCTION public.ns_run_reminders(p_today date DEFAULT CURRENT_DATE)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record; v_n int := 0; v_days int; v_kind text; v_title text; v_body text;
BEGIN
  FOR r IN
    SELECT i.org_id, i.id, i.doc_no, i.total, p.data->>'name' AS customer,
           COALESCE(i.due_date, i.doc_date + 14) AS due
    FROM public.ns_invoice_docs i
    LEFT JOIN public.ns_partners p
      ON p.org_id = i.org_id AND p.data->>'id' = i.partner_id
    WHERE i.kind = 'sale'
      AND COALESCE(i.status,'') NOT IN ('paid','returned','cancelled')
      AND i.total > 0
      AND (i.total - i.collected) > 0
  LOOP
    v_days := r.due - p_today;
    IF v_days BETWEEN 0 AND 3 THEN v_kind := 'due_soon';
    ELSIF v_days < 0 THEN v_kind := 'overdue';
    ELSE CONTINUE;
    END IF;

    INSERT INTO public.ns_reminders (id, org_id, invoice_id, kind, due_date, run_for)
    VALUES ('rem_' || encode(gen_random_bytes(8),'hex'), r.org_id, r.id, v_kind, r.due, p_today)
    ON CONFLICT (org_id, invoice_id, kind, run_for) DO NOTHING;
    CONTINUE WHEN NOT FOUND;

    v_n := v_n + 1;
    v_title := CASE WHEN v_kind = 'due_soon' THEN 'فاتورة مستحقة قريبًا' ELSE 'فاتورة متأخرة' END;
    -- the customer and the amount, not an internal id
    v_body := COALESCE('«' || r.customer || '» ', '')
              || 'فاتورة ' || COALESCE(r.doc_no || ' ', '') || 'بمبلغ ' || to_char(r.total, 'FM999G999G999G999')
              || CASE WHEN v_kind = 'due_soon'
                      THEN ' مستحقة في ' || r.due::text
                      ELSE ' متأخرة ' || abs(v_days)::text || ' يوم' END;

    -- notifications live in the ported table now, as columns
    INSERT INTO public.ns_biz_notifications (org_id, owner_user_id, created_by_user_id, title, message, type, read)
    SELECT r.org_id, m.user_id, m.user_id, v_title, v_body, 'invoice_reminder', false
    FROM public.ns_members m
    WHERE m.org_id = r.org_id AND m.role IN ('owner','manager');
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'created', v_n, 'run_for', p_today);
END $$;

REVOKE ALL ON FUNCTION public.ns_run_reminders(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_run_reminders(date) TO authenticated;

-- =============================================================================
-- 10) files — the row for a stored object. The bytes live in the bucket; this
--     table is what the app reads, and RLS keeps one company's rows invisible
--     to another. The size check repeats the cap the upload service enforces.
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.ns_files (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  user_id uuid,
  key text NOT NULL,
  filename text NOT NULL,
  mime text,
  size bigint NOT NULL CHECK (size > 0 AND size <= 10485760),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_files_org ON public.ns_files (org_id, created_at DESC);
ALTER TABLE public.ns_files ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_select ON public.ns_files;
DROP POLICY IF EXISTS ns_insert ON public.ns_files;
DROP POLICY IF EXISTS ns_delete ON public.ns_files;
CREATE POLICY ns_select ON public.ns_files FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
CREATE POLICY ns_insert ON public.ns_files FOR INSERT WITH CHECK (org_id IN (SELECT public.ns_my_orgs()));
CREATE POLICY ns_delete ON public.ns_files FOR DELETE USING (org_id IN (SELECT public.ns_my_orgs()));
GRANT SELECT, INSERT, DELETE ON public.ns_files TO authenticated;

-- =============================================================================
-- 11) the ported business tables (projects, quotations, services,
--     subscriptions, workflows, approvals, audit, integrations) — see
--     docs/merge/port/ for the column map and what changed.
-- =============================================================================
-- Madar business app -> Madar Suite: the data half, adapted to this schema.
--
-- Adapted from the port handed over on 2026-12-11 (001_tables.sql, 002_rls.sql).
-- Three changes were forced by this schema; nothing else was touched:
--
-- 1. org_id is TEXT here, not uuid. The Suite's orgs are text ids ('org_...'),
--    so a uuid column would never match ns_my_orgs() or any other table.
-- 2. The policies call this schema's helpers, which return SETOF text rather
--    than rows with an org_id column: org_id IN (SELECT public.ns_my_orgs()).
-- 3. Three table names already exist in this schema with a different shape
--    (ns_invoices, ns_tasks, ns_notifications are the live JSONB collections),
--    so the ported ones are ns_billing_invoices, ns_biz_tasks, ns_biz_notifications.
--    Whether they replace the live tables or live beside them is a product
--    decision that has not been taken yet; the ported modules read the biz_
--    tables until it is.
--
-- MADAR business app -> Madar Suite: the data half.
--
-- Generated from server/schema.sql at commit f2c68c4 and then adapted by hand.
-- Review this file top to bottom before applying: every table carries a comment
-- saying what it replaces, and every column that changed is listed in
-- 003-column-map.md.
--
-- TENANCY. The Suite's tenant column is org_id. company_id is NOT kept as a
-- mirror: the port rewrites the 50 server functions anyway, and two tenant
-- columns would give two answers to "which org owns this row". If the Suite
-- needs the original ids for reconciliation, keep them in a side table
-- (ns_madar_legacy_ids, described in 003-column-map.md) rather than on the
-- rows themselves.
--
-- USER REFERENCES. Every column that pointed at my accounts is now a uuid that
-- points at the Suite's user ids. The foreign keys are commented rather than
-- declared, so the Suite can decide whether it wants cross-schema constraints:
--   -- REFERENCES auth.users(id) ON DELETE SET NULL
--
-- NOT IN THIS FILE (see 004-share-and-attachments.md):
--   attachments, share_links, share_approvals, and the companys row itself,
--   which becomes fields on the Suite's org rather than a table of its own.
--
-- ASSUMPTION ABOUT THE SUITE'S HELPERS (correct me here if the shape differs,
-- it is used in 002_rls.sql only):
--   ns_my_orgs()                -> rows with a column org_id: the orgs the caller belongs to
--   ns_orgs_with_roles(text[])  -> rows with a column org_id: the orgs where the caller holds one of those roles
--
-- Apply order: 001 (tables), 002 (policies), then the share/attachments notes.


-- business_profiles: the company's business profile, one row per org. Replaces the Base44 entity BusinessProfile.
CREATE TABLE IF NOT EXISTS ns_business_profiles (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "description" text,
  "target_market" text,
  "business_model" text,
  "key_products" text,
  "channels" text,
  "processes" text,
  "website" text,
  "employees" numeric,
  "notes" text,
  "updated_by_name" text
);
CREATE INDEX IF NOT EXISTS ns_business_profiles_org_id_idx ON ns_business_profiles ("org_id");
CREATE INDEX IF NOT EXISTS ns_business_profiles_created_by_idx ON ns_business_profiles ("created_by_user_id");

-- business_goals: goals with target/current/unit and a status. Replaces the Base44 entity BusinessGoal.
CREATE TABLE IF NOT EXISTS ns_business_goals (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "title" text NOT NULL,
  "description" text,
  "category" text DEFAULT 'growth',
  "target_value" numeric,
  "current_value" numeric DEFAULT 0,
  "unit" text,
  "deadline" date,
  "priority" text DEFAULT 'medium',
  "status" text DEFAULT 'active',
  "owner_name" text,
  CONSTRAINT ns_business_goals_category_enum CHECK ("category" IS NULL OR "category" IN ('revenue', 'efficiency', 'growth', 'customer', 'operations', 'other')),
  CONSTRAINT ns_business_goals_priority_enum CHECK ("priority" IS NULL OR "priority" IN ('low', 'medium', 'high')),
  CONSTRAINT ns_business_goals_status_enum CHECK ("status" IS NULL OR "status" IN ('active', 'achieved', 'paused', 'missed'))
);
CREATE INDEX IF NOT EXISTS ns_business_goals_org_id_idx ON ns_business_goals ("org_id");
CREATE INDEX IF NOT EXISTS ns_business_goals_created_by_idx ON ns_business_goals ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_business_goals_status_idx ON ns_business_goals ("status");

-- projects: the brief, stage, status, progress and dates. Replaces the Base44 entity Project.
CREATE TABLE IF NOT EXISTS ns_projects (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "name" text NOT NULL,
  "code" text,
  "idea" text,
  "industry" text,
  "audience" text,
  "market" text,
  "objectives" text,
  "stage" text DEFAULT 'idea',
  "organization_type" text DEFAULT 'founder',
  "budget" numeric,
  "currency" text DEFAULT 'EGP',
  "website" text,
  "brand_status" text,
  "social_links" text,
  "services_requested" jsonb DEFAULT '[]'::jsonb,
  "notes" text,
  "attachments" jsonb DEFAULT '[]'::jsonb,
  "status" text DEFAULT 'draft',
  "language" text DEFAULT 'ar',
  "progress" numeric DEFAULT 0,
  "submitted_date" timestamptz,
  "analysis_started_date" timestamptz,
  "completed_date" timestamptz,
  CONSTRAINT ns_projects_stage_enum CHECK ("stage" IS NULL OR "stage" IN ('idea', 'research', 'prototype', 'operating')),
  CONSTRAINT ns_projects_organization_type_enum CHECK ("organization_type" IS NULL OR "organization_type" IN ('founder', 'startup', 'enterprise')),
  CONSTRAINT ns_projects_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'submitted', 'analyzing', 'needs_input', 'completed', 'archived')),
  CONSTRAINT ns_projects_language_enum CHECK ("language" IS NULL OR "language" IN ('ar', 'en'))
);
CREATE INDEX IF NOT EXISTS ns_projects_org_id_idx ON ns_projects ("org_id");
CREATE INDEX IF NOT EXISTS ns_projects_created_by_idx ON ns_projects ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_projects_status_idx ON ns_projects ("status");

-- tasks: tasks, including those a workflow created. Replaces the Base44 entity Task.
CREATE TABLE IF NOT EXISTS ns_biz_tasks (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "title" text NOT NULL,
  "description" text,
  "status" text DEFAULT 'todo',
  "priority" text DEFAULT 'medium',
  "assignee_user_id" uuid,
  "assignee_name" text,
  "due_date" date,
  "source" text DEFAULT 'manual',
  "workflow_run_id" uuid,
  "completed_date" timestamptz,
  CONSTRAINT ns_tasks_status_enum CHECK ("status" IS NULL OR "status" IN ('todo', 'in_progress', 'blocked', 'done')),
  CONSTRAINT ns_tasks_priority_enum CHECK ("priority" IS NULL OR "priority" IN ('low', 'medium', 'high')),
  CONSTRAINT ns_tasks_source_enum CHECK ("source" IS NULL OR "source" IN ('manual', 'workflow', 'agent'))
);
CREATE INDEX IF NOT EXISTS ns_tasks_org_id_idx ON ns_biz_tasks ("org_id");
CREATE INDEX IF NOT EXISTS ns_tasks_created_by_idx ON ns_biz_tasks ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_tasks_project_id_idx ON ns_biz_tasks ("project_id");
CREATE INDEX IF NOT EXISTS ns_tasks_workflow_run_id_idx ON ns_biz_tasks ("workflow_run_id");
CREATE INDEX IF NOT EXISTS ns_tasks_status_idx ON ns_biz_tasks ("status");

-- project_activitys: the per-project activity feed. Replaces the Base44 entity ProjectActivity.
-- ADDED COLUMN: the original carried no tenant column (it hung off the project);
-- org_id is added so the row can be guarded by the same policy as its project.
CREATE TABLE IF NOT EXISTS ns_project_activitys (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "owner_user_id" uuid,
  "type" text,
  "message" text NOT NULL,
  "actor" text,
  "actor_name" text,
  "meta" text
);
CREATE INDEX IF NOT EXISTS ns_project_activitys_org_id_idx ON ns_project_activitys ("org_id");
CREATE INDEX IF NOT EXISTS ns_project_activitys_created_by_idx ON ns_project_activitys ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_project_activitys_owner_user_id_idx ON ns_project_activitys ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_project_activitys_project_id_idx ON ns_project_activitys ("project_id");

-- blueprints: the generated business report and its review state. Replaces the Base44 entity Blueprint.
CREATE TABLE IF NOT EXISTS ns_blueprints (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "owner_user_id" uuid,
  "title" text NOT NULL,
  "language" text DEFAULT 'ar',
  "version" numeric DEFAULT 1,
  "status" text DEFAULT 'draft',
  "executive_summary" text,
  "confidence" text,
  "limitations" text,
  "assumptions" jsonb DEFAULT '[]'::jsonb,
  "sections" jsonb DEFAULT '[]'::jsonb,
  "financial_scenarios" jsonb DEFAULT '[]'::jsonb,
  "roadmap" jsonb DEFAULT '[]'::jsonb,
  "recommended_services" jsonb DEFAULT '[]'::jsonb,
  "sources" jsonb DEFAULT '[]'::jsonb,
  "review_note" text,
  "approved_date" timestamptz,
  CONSTRAINT ns_blueprints_language_enum CHECK ("language" IS NULL OR "language" IN ('ar', 'en')),
  CONSTRAINT ns_blueprints_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'in_review', 'approved', 'rejected')),
  CONSTRAINT ns_blueprints_confidence_enum CHECK ("confidence" IS NULL OR "confidence" IN ('low', 'medium', 'high'))
);
CREATE INDEX IF NOT EXISTS ns_blueprints_org_id_idx ON ns_blueprints ("org_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_created_by_idx ON ns_blueprints ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_owner_user_id_idx ON ns_blueprints ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_project_id_idx ON ns_blueprints ("project_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_status_idx ON ns_blueprints ("status");

-- agent_runs: one row per agent in a project's analysis. Replaces the Base44 entity AgentRun.
CREATE TABLE IF NOT EXISTS ns_agent_runs (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "owner_user_id" uuid,
  "agent_id" text NOT NULL,
  "agent_name" text,
  "order" numeric,
  "status" text DEFAULT 'pending',
  "summary" text,
  "output" text,
  "error" text,
  "attempts" numeric DEFAULT 0,
  "depends_on" jsonb DEFAULT '[]'::jsonb,
  "started_date" timestamptz,
  "completed_date" timestamptz,
  CONSTRAINT ns_agent_runs_status_enum CHECK ("status" IS NULL OR "status" IN ('pending', 'queued', 'running', 'completed', 'failed', 'requires_input', 'awaiting_review'))
);
CREATE INDEX IF NOT EXISTS ns_agent_runs_org_id_idx ON ns_agent_runs ("org_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_created_by_idx ON ns_agent_runs ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_owner_user_id_idx ON ns_agent_runs ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_project_id_idx ON ns_agent_runs ("project_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_status_idx ON ns_agent_runs ("status");

-- service_requests: a customer asking for services on a project. Replaces the Base44 entity ServiceRequest.
CREATE TABLE IF NOT EXISTS ns_service_requests (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "project_name" text,
  "owner_user_id" uuid,
  "owner_name" text,
  "owner_email" text,
  "service_keys" jsonb DEFAULT '[]'::jsonb,
  "service_names" jsonb DEFAULT '[]'::jsonb,
  "notes" text,
  "status" text DEFAULT 'submitted',
  CONSTRAINT ns_service_requests_status_enum CHECK ("status" IS NULL OR "status" IN ('submitted', 'in_review', 'quoted', 'approved', 'rejected', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS ns_service_requests_org_id_idx ON ns_service_requests ("org_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_created_by_idx ON ns_service_requests ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_owner_user_id_idx ON ns_service_requests ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_project_id_idx ON ns_service_requests ("project_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_status_idx ON ns_service_requests ("status");

-- services: the service catalogue. Replaces the Base44 entity Service.
-- org_id is NULL for the platform's own rows (everyone reads them) and set for a
-- company's own rows; this is the one table where the tenant column is nullable.
CREATE TABLE IF NOT EXISTS ns_services (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "key" text NOT NULL,
  "name_ar" text NOT NULL,
  "name_en" text NOT NULL,
  "description_ar" text,
  "description_en" text,
  "deliverables_ar" text,
  "deliverables_en" text,
  "category" text,
  "billing" text,
  "price_from" numeric,
  "installment_months" numeric,
  "installment_amount" numeric,
  "active" boolean DEFAULT true,
  "order" numeric,
  "org_id" text,
  CONSTRAINT ns_services_category_enum CHECK ("category" IS NULL OR "category" IN ('branding', 'digital', 'marketing', 'technical', 'support')),
  CONSTRAINT ns_services_billing_enum CHECK ("billing" IS NULL OR "billing" IN ('one_time', 'monthly'))
);
CREATE INDEX IF NOT EXISTS ns_services_org_id_idx ON ns_services ("org_id");
CREATE INDEX IF NOT EXISTS ns_services_created_by_idx ON ns_services ("created_by_user_id");

-- quotations: quotations, revisions, tax, and the share-link approval fields. Replaces the Base44 entity Quotation.
CREATE TABLE IF NOT EXISTS ns_quotations (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "project_name" text,
  "service_request_id" uuid,
  "owner_user_id" uuid,
  "owner_name" text,
  "reference" text,
  "items" jsonb DEFAULT '[]'::jsonb,
  "total" numeric,
  "monthly_total" numeric,
  "installment_monthly" numeric,
  "installment_total" numeric,
  "currency" text DEFAULT 'EGP',
  "timeline_days" numeric,
  "notes" text,
  "status" text DEFAULT 'draft',
  "revision" numeric DEFAULT 1,
  "decision_note" text,
  "decided_date" timestamptz,
  "history" jsonb DEFAULT '[]'::jsonb,
  "subtotal" numeric,
  "tax_rate" numeric,
  "tax_amount" numeric,
  "approved_name" text,
  "approved_at" timestamptz,
  "approved_revision" numeric,
  CONSTRAINT ns_quotations_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'sent', 'changes_requested', 'accepted', 'rejected', 'expired'))
);
CREATE INDEX IF NOT EXISTS ns_quotations_org_id_idx ON ns_quotations ("org_id");
CREATE INDEX IF NOT EXISTS ns_quotations_created_by_idx ON ns_quotations ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_quotations_owner_user_id_idx ON ns_quotations ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_quotations_project_id_idx ON ns_quotations ("project_id");
CREATE INDEX IF NOT EXISTS ns_quotations_service_request_id_idx ON ns_quotations ("service_request_id");
CREATE INDEX IF NOT EXISTS ns_quotations_status_idx ON ns_quotations ("status");

-- invoices: issued invoices with their tax line. Replaces the Base44 entity Invoice.
CREATE TABLE IF NOT EXISTS ns_billing_invoices (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "project_id" uuid,
  "project_name" text,
  "quotation_id" uuid,
  "owner_user_id" uuid,
  "owner_name" text,
  "reference" text,
  "amount" numeric NOT NULL,
  "monthly_amount" numeric,
  "currency" text DEFAULT 'EGP',
  "status" text DEFAULT 'unpaid',
  "due_date" timestamptz,
  "paid_date" timestamptz,
  "note" text,
  "subtotal" numeric,
  "tax_rate" numeric,
  "tax_amount" numeric,
  "org_id" text NOT NULL,
  CONSTRAINT ns_invoices_status_enum CHECK ("status" IS NULL OR "status" IN ('unpaid', 'paid', 'void'))
);
CREATE INDEX IF NOT EXISTS ns_invoices_org_id_idx ON ns_billing_invoices ("org_id");
CREATE INDEX IF NOT EXISTS ns_invoices_created_by_idx ON ns_billing_invoices ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_invoices_owner_user_id_idx ON ns_billing_invoices ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_invoices_project_id_idx ON ns_billing_invoices ("project_id");
CREATE INDEX IF NOT EXISTS ns_invoices_quotation_id_idx ON ns_billing_invoices ("quotation_id");
CREATE INDEX IF NOT EXISTS ns_invoices_status_idx ON ns_billing_invoices ("status");

-- subscriptions: recurring plans created on acceptance. Replaces the Base44 entity Subscription.
CREATE TABLE IF NOT EXISTS ns_subscriptions (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "project_name" text,
  "quotation_id" uuid,
  "owner_user_id" uuid,
  "owner_name" text,
  "plan_name" text NOT NULL,
  "services" jsonb DEFAULT '[]'::jsonb,
  "monthly_amount" numeric,
  "payment_plan" text DEFAULT 'full',
  "installment_months" numeric,
  "installment_amount" numeric,
  "installment_total" numeric,
  "currency" text DEFAULT 'EGP',
  "status" text DEFAULT 'active',
  "start_date" timestamptz,
  "renewal_date" timestamptz,
  "notes" text,
  "tax_rate" numeric,
  "tax_amount" numeric,
  "last_reminder_date" date,
  CONSTRAINT ns_subscriptions_payment_plan_enum CHECK ("payment_plan" IS NULL OR "payment_plan" IN ('full', 'installment')),
  CONSTRAINT ns_subscriptions_status_enum CHECK ("status" IS NULL OR "status" IN ('active', 'paused', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS ns_subscriptions_org_id_idx ON ns_subscriptions ("org_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_created_by_idx ON ns_subscriptions ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_owner_user_id_idx ON ns_subscriptions ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_project_id_idx ON ns_subscriptions ("project_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_quotation_id_idx ON ns_subscriptions ("quotation_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_status_idx ON ns_subscriptions ("status");

-- invoice_reminders: each reminder send: text, number, sender. Replaces the Base44 entity InvoiceReminder.
CREATE TABLE IF NOT EXISTS ns_invoice_reminders (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "invoice_id" uuid NOT NULL,
  "to_phone" text,
  "body" text NOT NULL,
  "status" text,
  "days_overdue" numeric,
  "sent_by_user_id" uuid,
  "sent_by_name" text,
  "automatic" boolean,
  CONSTRAINT ns_invoice_reminders_status_enum CHECK ("status" IS NULL OR "status" IN ('sent', 'queued', 'failed'))
);
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_org_id_idx ON ns_invoice_reminders ("org_id");
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_created_by_idx ON ns_invoice_reminders ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_invoice_id_idx ON ns_invoice_reminders ("invoice_id");
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_status_idx ON ns_invoice_reminders ("status");

-- notifications: one row per person, no org. Replaces the Base44 entity Notification.
CREATE TABLE IF NOT EXISTS ns_biz_notifications (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "owner_user_id" uuid NOT NULL,
  "title" text NOT NULL,
  "message" text,
  "type" text,
  "link" text,
  "read" boolean DEFAULT false
);
CREATE INDEX IF NOT EXISTS ns_notifications_created_by_idx ON ns_biz_notifications ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_notifications_owner_user_id_idx ON ns_biz_notifications ("owner_user_id");

-- audit_logs: the activity log. Replaces the Base44 entity AuditLog.
CREATE TABLE IF NOT EXISTS ns_audit_logs (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "actor_user_id" uuid,
  "actor_name" text,
  "action" text NOT NULL,
  "entity" text,
  "entity_id" text,
  "detail" text,
  "source" text DEFAULT 'ui',
  CONSTRAINT ns_audit_logs_source_enum CHECK ("source" IS NULL OR "source" IN ('ui', 'agent', 'workflow', 'system'))
);
CREATE INDEX IF NOT EXISTS ns_audit_logs_org_id_idx ON ns_audit_logs ("org_id");
CREATE INDEX IF NOT EXISTS ns_audit_logs_created_by_idx ON ns_audit_logs ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_audit_logs_entity_id_idx ON ns_audit_logs ("entity_id");

-- approval_requests: approvals with payload, hash, risk and decision. Replaces the Base44 entity ApprovalRequest.
CREATE TABLE IF NOT EXISTS ns_approval_requests (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "workflow_id" uuid,
  "workflow_run_id" uuid,
  "step_id" uuid,
  "agent_run_id" uuid,
  "source_type" text DEFAULT 'workflow',
  "requested_by_user_id" uuid,
  "action_type" text NOT NULL,
  "target_system" text,
  "payload" text NOT NULL,
  "payload_hash" text NOT NULL,
  "reason" text,
  "risk" text DEFAULT 'medium',
  "status" text DEFAULT 'pending',
  "expires_at" timestamptz,
  "decided_by_user_id" uuid,
  "decided_by_name" text,
  "decided_at" timestamptz,
  "decision_note" text,
  "executed_at" timestamptz,
  "execution_result" text,
  CONSTRAINT ns_approval_requests_source_type_enum CHECK ("source_type" IS NULL OR "source_type" IN ('workflow', 'agent', 'manual')),
  CONSTRAINT ns_approval_requests_action_type_enum CHECK ("action_type" IS NULL OR "action_type" IN ('send_email', 'call_api', 'send_webhook', 'update_record', 'create_task', 'delete_record', 'bulk_message', 'permissions', 'manual_review')),
  CONSTRAINT ns_approval_requests_risk_enum CHECK ("risk" IS NULL OR "risk" IN ('low', 'medium', 'high', 'critical')),
  CONSTRAINT ns_approval_requests_status_enum CHECK ("status" IS NULL OR "status" IN ('pending', 'approved', 'rejected', 'changes_requested', 'expired', 'executed', 'failed'))
);
CREATE INDEX IF NOT EXISTS ns_approval_requests_org_id_idx ON ns_approval_requests ("org_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_created_by_idx ON ns_approval_requests ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_project_id_idx ON ns_approval_requests ("project_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_workflow_id_idx ON ns_approval_requests ("workflow_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_workflow_run_id_idx ON ns_approval_requests ("workflow_run_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_status_idx ON ns_approval_requests ("status");

-- integrations: saved integrations and their test state. Replaces the Base44 entity Integration.
CREATE TABLE IF NOT EXISTS ns_integrations (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "provider" text NOT NULL,
  "name" text,
  "status" text DEFAULT 'disconnected',
  "auth_type" text DEFAULT 'api_key',
  "config" text,
  "credentials" text,
  "events" jsonb DEFAULT '[]'::jsonb,
  "actions" jsonb DEFAULT '[]'::jsonb,
  "last_tested_at" timestamptz,
  "last_test_ok" boolean DEFAULT false,
  "last_test_message" text,
  "last_error" text,
  "last_synced_at" timestamptz,
  CONSTRAINT ns_integrations_provider_enum CHECK ("provider" IS NULL OR "provider" IN ('shopify', 'woocommerce', 'google_sheets', 'whatsapp', 'email', 'custom_api')),
  CONSTRAINT ns_integrations_status_enum CHECK ("status" IS NULL OR "status" IN ('disconnected', 'connected', 'error')),
  CONSTRAINT ns_integrations_auth_type_enum CHECK ("auth_type" IS NULL OR "auth_type" IN ('api_key', 'oauth2', 'basic', 'webhook'))
);
CREATE INDEX IF NOT EXISTS ns_integrations_org_id_idx ON ns_integrations ("org_id");
CREATE INDEX IF NOT EXISTS ns_integrations_created_by_idx ON ns_integrations ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_integrations_status_idx ON ns_integrations ("status");

-- workflows: workflow definitions with nodes and edges. Replaces the Base44 entity Workflow.
CREATE TABLE IF NOT EXISTS ns_workflows (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "owner_user_id" uuid,
  "name" text NOT NULL,
  "description" text,
  "category" text DEFAULT 'other',
  "trigger" jsonb DEFAULT '{}'::jsonb,
  "status" text DEFAULT 'draft',
  "nodes" jsonb DEFAULT '[]'::jsonb,
  "edges" jsonb DEFAULT '[]'::jsonb,
  "version" numeric DEFAULT 1,
  "published_date" timestamptz,
  CONSTRAINT ns_workflows_category_enum CHECK ("category" IS NULL OR "category" IN ('order_processing', 'customer', 'inventory', 'support', 'reporting', 'other')),
  CONSTRAINT ns_workflows_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'published', 'active', 'paused', 'archived'))
);
CREATE INDEX IF NOT EXISTS ns_workflows_org_id_idx ON ns_workflows ("org_id");
CREATE INDEX IF NOT EXISTS ns_workflows_created_by_idx ON ns_workflows ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_workflows_owner_user_id_idx ON ns_workflows ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_workflows_project_id_idx ON ns_workflows ("project_id");
CREATE INDEX IF NOT EXISTS ns_workflows_status_idx ON ns_workflows ("status");

-- workflow_runs: one run of a workflow. Replaces the Base44 entity WorkflowRun.
CREATE TABLE IF NOT EXISTS ns_workflow_runs (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "workflow_id" uuid NOT NULL,
  "workflow_name" text,
  "project_id" uuid,
  "workflow_version" numeric DEFAULT 1,
  "trigger" text DEFAULT 'manual',
  "status" text DEFAULT 'running',
  "idempotency_key" text,
  "context" text,
  "current_node_id" text,
  "error" text,
  "triggered_by_user_id" uuid,
  "triggered_by_name" text,
  "started_date" timestamptz,
  "finished_date" timestamptz,
  CONSTRAINT ns_workflow_runs_trigger_enum CHECK ("trigger" IS NULL OR "trigger" IN ('manual', 'schedule', 'webhook', 'new_order', 'order_updated', 'new_customer', 'payment_status', 'inventory_threshold', 'new_support_request')),
  CONSTRAINT ns_workflow_runs_status_enum CHECK ("status" IS NULL OR "status" IN ('running', 'waiting_approval', 'completed', 'failed', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS ns_workflow_runs_org_id_idx ON ns_workflow_runs ("org_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_created_by_idx ON ns_workflow_runs ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_project_id_idx ON ns_workflow_runs ("project_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_workflow_id_idx ON ns_workflow_runs ("workflow_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_status_idx ON ns_workflow_runs ("status");

-- workflow_steps: one step of a run. Replaces the Base44 entity WorkflowStep.
CREATE TABLE IF NOT EXISTS ns_workflow_steps (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "run_id" uuid NOT NULL,
  "workflow_id" uuid,
  "node_id" text NOT NULL,
  "node_title" text,
  "node_type" text,
  "action" text,
  "order" numeric,
  "status" text DEFAULT 'pending',
  "attempt" numeric DEFAULT 1,
  "input" text,
  "output" text,
  "error" text,
  "started_date" timestamptz,
  "completed_date" timestamptz,
  CONSTRAINT ns_workflow_steps_status_enum CHECK ("status" IS NULL OR "status" IN ('pending', 'running', 'completed', 'failed', 'skipped', 'waiting_approval'))
);
CREATE INDEX IF NOT EXISTS ns_workflow_steps_org_id_idx ON ns_workflow_steps ("org_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_created_by_idx ON ns_workflow_steps ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_run_id_idx ON ns_workflow_steps ("run_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_workflow_id_idx ON ns_workflow_steps ("workflow_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_status_idx ON ns_workflow_steps ("status");

-- platform_settings: staff key/value settings, no org. Replaces the Base44 entity PlatformSetting.
CREATE TABLE IF NOT EXISTS ns_platform_settings (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "key" text NOT NULL,
  "value" text,
  "label" text
);
CREATE INDEX IF NOT EXISTS ns_platform_settings_created_by_idx ON ns_platform_settings ("created_by_user_id");

-- Madar business app -> Madar Suite: the data half, adapted to this schema.
--
-- Adapted from the port handed over on 2026-12-11 (001_tables.sql, 002_rls.sql).
-- Three changes were forced by this schema; nothing else was touched:
--
-- 1. org_id is TEXT here, not uuid. The Suite's orgs are text ids ('org_...'),
--    so a uuid column would never match ns_my_orgs() or any other table.
-- 2. The policies call this schema's helpers, which return SETOF text rather
--    than rows with an org_id column: org_id IN (SELECT public.ns_my_orgs()).
-- 3. Three table names already exist in this schema with a different shape
--    (ns_invoices, ns_tasks, ns_notifications are the live JSONB collections),
--    so the ported ones are ns_billing_invoices, ns_biz_tasks, ns_biz_notifications.
--    Whether they replace the live tables or live beside them is a product
--    decision that has not been taken yet; the ported modules read the biz_
--    tables until it is.
--
-- MADAR business app -> Madar Suite: row level security for the ported tables.
--
-- Every block below replaces one of my original rules. The original rule is
-- quoted on the line above each policy so the Suite agent can compare them one
-- at a time.
--
-- ASSUMPTIONS (correct in one place if wrong, nothing else depends on them):
--   ns_my_orgs()               -> rows with an org_id column: the orgs the caller belongs to
--   ns_orgs_with_roles(text[]) -> rows with an org_id column: the orgs where the caller holds one of those roles
--   auth.uid()                 -> the caller's user id, as the Suite's GoTrue/PostgREST setup provides it
--
-- THREE RULES OF THIS FILE
--   1. Read is membership of the org. My original read rule was "the row I
--      created, or platform staff". That was narrower on purpose (a company's
--      rows were personal), and widening it to the whole org is a real change:
--      in the Suite, colleagues see each other's projects, quotations and
--      invoices. Anything that must stay narrower (money, salaries) belongs in
--      the API layer or in a role check, not in a row policy.
--   2. Write is the role that is allowed to write that kind of row. Where my
--      original rule was "platform staff only" the policy here says no member
--      may write, and the module's server code writes with a service role.
--   3. Per-record nuance my server functions enforced (a person may delete only
--      their own task, an employee needs the money switch) is NOT in these
--      policies. It stays in the API, exactly as it was.

BEGIN;

-- ---------------------------------------------------------------------------
-- business_profiles
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_business_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_business_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_business_profiles_read ON ns_business_profiles;
CREATE POLICY ns_business_profiles_read ON ns_business_profiles FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_business_profiles_write ON ns_business_profiles;
CREATE POLICY ns_business_profiles_write ON ns_business_profiles FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- business_goals
-- replaced: read = created_by_id = caller OR platform admin; write = owner/admin of the company
ALTER TABLE ns_business_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_business_goals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_business_goals_read ON ns_business_goals;
CREATE POLICY ns_business_goals_read ON ns_business_goals FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_business_goals_write ON ns_business_goals;
CREATE POLICY ns_business_goals_write ON ns_business_goals FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- projects
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update/delete = creator or platform admin
-- Any member may create a project (that was true before: the customer creates
-- their own); the creator check becomes "the row records who created it".
ALTER TABLE ns_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_projects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_projects_read ON ns_projects;
CREATE POLICY ns_projects_read ON ns_projects FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_projects_write ON ns_projects;
CREATE POLICY ns_projects_write ON ns_projects FOR ALL
  USING (org_id IN (SELECT public.ns_my_orgs()))
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()) AND created_by_user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- tasks
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update = creator or platform admin; delete = platform admin only
-- Delete was staff-only in the app's row rules; the app itself deletes through
-- deleteTask, which checks the delete switch. Here members may write their org's
-- tasks and the delete rule stays in the API.
ALTER TABLE ns_biz_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_biz_tasks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_tasks_read ON ns_biz_tasks;
CREATE POLICY ns_tasks_read ON ns_biz_tasks FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_tasks_write ON ns_biz_tasks;
CREATE POLICY ns_tasks_write ON ns_biz_tasks FOR ALL
  USING (org_id IN (SELECT public.ns_my_orgs()))
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()));

-- ---------------------------------------------------------------------------
-- project_activitys
-- replaced: read = owner_id = caller OR platform admin; insert = owner_id = caller
-- Append-only: a member may read the org's feed and add to it, never change or
-- remove an entry.
ALTER TABLE ns_project_activitys ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_project_activitys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_project_activitys_read ON ns_project_activitys;
CREATE POLICY ns_project_activitys_read ON ns_project_activitys FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_project_activitys_append ON ns_project_activitys;
CREATE POLICY ns_project_activitys_append ON ns_project_activitys FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()));

-- ---------------------------------------------------------------------------
-- blueprints
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Written only by the analysis (service role). No member writes.
ALTER TABLE ns_blueprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_blueprints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_blueprints_read ON ns_blueprints;
CREATE POLICY ns_blueprints_read ON ns_blueprints FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_blueprints_write ON ns_blueprints;
CREATE POLICY ns_blueprints_write ON ns_blueprints FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- agent_runs
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_agent_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_agent_runs_read ON ns_agent_runs;
CREATE POLICY ns_agent_runs_read ON ns_agent_runs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_agent_runs_write ON ns_agent_runs;
CREATE POLICY ns_agent_runs_write ON ns_agent_runs FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- service_requests
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update = platform admin
-- A member asks for services; the status moves only through the module's code.
ALTER TABLE ns_service_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_service_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_service_requests_read ON ns_service_requests;
CREATE POLICY ns_service_requests_read ON ns_service_requests FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_service_requests_write ON ns_service_requests;
CREATE POLICY ns_service_requests_write ON ns_service_requests FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()) AND created_by_user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- services (the catalogue: platform rows have org_id NULL and are readable by everyone)
-- replaced: read = every signed-in caller; write = platform admin, or the company for its own rows
ALTER TABLE ns_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_services FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_services_read ON ns_services;
CREATE POLICY ns_services_read ON ns_services FOR SELECT
  USING (org_id IS NULL OR org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_services_write ON ns_services;
CREATE POLICY ns_services_write ON ns_services FOR ALL
  USING (org_id IS NOT NULL AND org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])))
  WITH CHECK (org_id IS NOT NULL AND org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])));

-- ---------------------------------------------------------------------------
-- quotations
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Built by Madar staff, decided by the customer through the module's own
-- functions. No member writes the row directly.
ALTER TABLE ns_quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_quotations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_quotations_read ON ns_quotations;
CREATE POLICY ns_quotations_read ON ns_quotations FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_quotations_write ON ns_quotations;
CREATE POLICY ns_quotations_write ON ns_quotations FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- invoices
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_billing_invoices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoices_read ON ns_billing_invoices;
CREATE POLICY ns_invoices_read ON ns_billing_invoices FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_invoices_write ON ns_billing_invoices;
CREATE POLICY ns_invoices_write ON ns_billing_invoices FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- subscriptions
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- The owner pauses or cancels; the plan itself is created on acceptance.
ALTER TABLE ns_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_subscriptions_read ON ns_subscriptions;
CREATE POLICY ns_subscriptions_read ON ns_subscriptions FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_subscriptions_write ON ns_subscriptions;
CREATE POLICY ns_subscriptions_write ON ns_subscriptions FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])));

-- ---------------------------------------------------------------------------
-- invoice_reminders
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Written only by the reminder functions. Append-only by design.
ALTER TABLE ns_invoice_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_invoice_reminders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoice_reminders_read ON ns_invoice_reminders;
CREATE POLICY ns_invoice_reminders_read ON ns_invoice_reminders FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_invoice_reminders_write ON ns_invoice_reminders;
CREATE POLICY ns_invoice_reminders_write ON ns_invoice_reminders FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- notifications (per person, no org)
-- replaced: read = owner_id = caller OR platform admin; update = owner_id = caller; insert/delete = platform admin
ALTER TABLE ns_biz_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_biz_notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_notifications_read ON ns_biz_notifications;
CREATE POLICY ns_notifications_read ON ns_biz_notifications FOR SELECT
  USING (owner_user_id = auth.uid());
DROP POLICY IF EXISTS ns_notifications_write ON ns_biz_notifications;
CREATE POLICY ns_notifications_write ON ns_biz_notifications FOR UPDATE
  USING (owner_user_id = auth.uid()) WITH CHECK (owner_user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- audit_logs (the activity log)
-- replaced: read = created_by_id = caller OR platform admin; insert = platform admin; update/delete = platform admin
-- A member reads the org's log; nobody edits it. The owners/admins rule the app
-- applies (listAuditLog) is narrower than this and stays in the API.
ALTER TABLE ns_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_audit_logs_read ON ns_audit_logs;
CREATE POLICY ns_audit_logs_read ON ns_audit_logs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_audit_logs_write ON ns_audit_logs;
CREATE POLICY ns_audit_logs_write ON ns_audit_logs FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- approval_requests
-- replaced: read = created_by_id = caller OR platform admin; insert = platform admin; update = platform admin
-- The owner or admin decides; the payload is written by the module.
ALTER TABLE ns_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_approval_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_approval_requests_read ON ns_approval_requests;
CREATE POLICY ns_approval_requests_read ON ns_approval_requests FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_approval_requests_write ON ns_approval_requests;
CREATE POLICY ns_approval_requests_write ON ns_approval_requests FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])));

-- ---------------------------------------------------------------------------
-- integrations
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Credentials live in this row, so only the owner and admins see it at all.
ALTER TABLE ns_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_integrations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_integrations_read ON ns_integrations;
CREATE POLICY ns_integrations_read ON ns_integrations FOR SELECT
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));
DROP POLICY IF EXISTS ns_integrations_write ON ns_integrations;
CREATE POLICY ns_integrations_write ON ns_integrations FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- workflows
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update/delete = creator or platform admin
ALTER TABLE ns_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_workflows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_workflows_read ON ns_workflows;
CREATE POLICY ns_workflows_read ON ns_workflows FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_workflows_write ON ns_workflows;
CREATE POLICY ns_workflows_write ON ns_workflows FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- workflow_runs
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin, plus the run actions the app exposed to owners
ALTER TABLE ns_workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_workflow_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_workflow_runs_read ON ns_workflow_runs;
CREATE POLICY ns_workflow_runs_read ON ns_workflow_runs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_workflow_runs_write ON ns_workflow_runs;
CREATE POLICY ns_workflow_runs_write ON ns_workflow_runs FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- workflow_steps
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_workflow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_workflow_steps FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_workflow_steps_read ON ns_workflow_steps;
CREATE POLICY ns_workflow_steps_read ON ns_workflow_steps FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_workflow_steps_write ON ns_workflow_steps;
CREATE POLICY ns_workflow_steps_write ON ns_workflow_steps FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- platform_settings (no org: staff key/value)
-- replaced: read = platform admin; write = platform admin
ALTER TABLE ns_platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_platform_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_platform_settings_read ON ns_platform_settings;
CREATE POLICY ns_platform_settings_read ON ns_platform_settings FOR SELECT
  USING (false);
DROP POLICY IF EXISTS ns_platform_settings_write ON ns_platform_settings;
CREATE POLICY ns_platform_settings_write ON ns_platform_settings FOR ALL
  USING (false) WITH CHECK (false);

COMMIT;

-- VERIFICATION after applying (each must return 0 rows unless noted):
--   select count(*) from ns_projects p where not exists (select 1 from ns_orgs o where o.id = p.org_id);
--   select count(*) from ns_quotations where org_id is null;
--   select count(*) from ns_billing_invoices where org_id is null;
--   select relname, relrowsecurity, relforcerowsecurity from pg_class
--     where relname like 'ns_%' and relkind = 'r' order by relname;  -- every row true, true


-- Grants for the ported tables. The policies decide which rows a caller sees;
-- these grants decide whether the role may touch the table at all. Without them
-- every query comes back 42501 even though the policy would allow it.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ns_business_profiles','ns_business_goals','ns_projects','ns_biz_tasks',
    'ns_project_activitys','ns_blueprints','ns_agent_runs','ns_service_requests',
    'ns_services','ns_quotations','ns_billing_invoices','ns_subscriptions',
    'ns_invoice_reminders','ns_biz_notifications','ns_audit_logs',
    'ns_approval_requests','ns_integrations','ns_workflows','ns_workflow_runs',
    'ns_workflow_steps','ns_platform_settings'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END $$;


-- Quotations are created by staff through this function and never by a direct
-- insert: the write policy on ns_quotations is false on purpose, so the only way
-- in is here, where the role, the reference and the tax line are decided.
CREATE OR REPLACE FUNCTION public.ns_quotation_create(
  p_org text, p_customer text, p_items jsonb, p_service_request text DEFAULT NULL, p_vat numeric DEFAULT 14)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_sub numeric := 0;
  v_tax numeric;
  v_total numeric;
  v_ref text;
  v_id uuid;
  v_row public.ns_quotations;
  it jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'unauthorized'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = p_org AND m.user_id = v_uid;
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','admin') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'staff_only');
  END IF;
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'no_items');
  END IF;

  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_sub := v_sub + (COALESCE((it->>'qty')::numeric, 0) * COALESCE((it->>'price')::numeric, 0));
  END LOOP;
  v_sub := round(v_sub, 2);
  v_tax := round(v_sub * COALESCE(p_vat, 14) / 100, 2);
  v_total := round(v_sub + v_tax, 2);

  -- QTN- plus six characters, unique per company
  LOOP
    v_ref := 'QTN-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.ns_quotations q WHERE q.org_id = p_org AND q.reference = v_ref);
  END LOOP;

  INSERT INTO public.ns_quotations
    (org_id, created_by_user_id, owner_user_id, owner_name, reference, service_request_id,
     items, subtotal, tax_rate, tax_amount, total, currency, status, revision, history)
  VALUES
    (p_org, v_uid, v_uid, p_customer, v_ref, NULLIF(p_service_request, '')::uuid,
     p_items, v_sub, COALESCE(p_vat, 14), v_tax, v_total, 'ج.م', 'draft', 1,
     jsonb_build_array(jsonb_build_object('at', now(), 'what', 'created', 'by', v_role)))
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'quotation', to_jsonb(v_row));
END $$;
REVOKE ALL ON FUNCTION public.ns_quotation_create(text, text, jsonb, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_quotation_create(text, text, jsonb, text, numeric) TO authenticated;

-- =============================================================================
-- 12) reports computed where the data is, not in the browser
--     The app used to download every invoice and every journal entry and add
--     them up on the phone. These two functions return the answer instead.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.ns_aging_report(p_as_of date DEFAULT CURRENT_DATE)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH open_inv AS (
    SELECT i.partner_id,
           i.total - i.collected AS left_amount,
           COALESCE(i.due_date, i.doc_date + 14) AS due
    FROM public.ns_invoice_docs i
    WHERE i.org_id IN (SELECT public.ns_my_orgs())
      AND i.kind = 'sale'
      AND COALESCE(i.status, '') NOT IN ('paid', 'returned', 'cancelled')
      AND i.total - i.collected > 0
  ), bucketed AS (
    SELECT partner_id, left_amount,
           CASE WHEN p_as_of - due <= 0 THEN 'd0'
                WHEN p_as_of - due <= 30 THEN 'd31'
                WHEN p_as_of - due <= 60 THEN 'd61'
                ELSE 'd90' END AS bucket,
           GREATEST(p_as_of - due, 0) AS late_days
    FROM open_inv
  ), per_client AS (
    SELECT partner_id,
           SUM(left_amount) AS total,
           SUM(left_amount) FILTER (WHERE late_days > 0) AS late,
           SUM(left_amount) FILTER (WHERE bucket = 'd0')  AS d0,
           SUM(left_amount) FILTER (WHERE bucket = 'd31') AS d31,
           SUM(left_amount) FILTER (WHERE bucket = 'd61') AS d61,
           SUM(left_amount) FILTER (WHERE bucket = 'd90') AS d90
    FROM bucketed GROUP BY partner_id
  )
  SELECT jsonb_build_object(
    'as_of', p_as_of,
    'outstanding', COALESCE(SUM(total),0),
    'buckets', jsonb_build_object(
      'd0', COALESCE(SUM(d0),0), 'd31', COALESCE(SUM(d31),0),
      'd61', COALESCE(SUM(d61),0), 'd90', COALESCE(SUM(d90),0)),
    'clients', COALESCE(jsonb_agg(jsonb_build_object(
      'partnerId', partner_id,
      'name', COALESCE((SELECT p.data->>'name' FROM public.ns_partners p
                        WHERE p.org_id IN (SELECT public.ns_my_orgs()) AND p.data->>'id' = partner_id LIMIT 1), partner_id),
      'total', total, 'late', COALESCE(late,0),
      'buckets', jsonb_build_object('d0', COALESCE(d0,0), 'd31', COALESCE(d31,0),
                                    'd61', COALESCE(d61,0), 'd90', COALESCE(d90,0))
    )), '[]'::jsonb)
  ) FROM per_client;
$$;

DROP FUNCTION IF EXISTS public.ns_trial_balance();
CREATE OR REPLACE FUNCTION public.ns_trial_balance(p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH entries AS (
    SELECT j.data
    FROM public.ns_journals j
    WHERE j.org_id IN (SELECT public.ns_my_orgs())
      AND (p_from IS NULL OR (j.data->>'date')::date >= p_from)
      AND (p_to IS NULL OR (j.data->>'date')::date <= p_to)
  ), lines AS (
    SELECT l->>'code' AS code,
           COALESCE((l->>'debit')::numeric,0) AS debit,
           COALESCE((l->>'credit')::numeric,0) AS credit
    FROM entries e, jsonb_array_elements(e.data->'lines') l
  ), per_acct AS (
    SELECT code, SUM(debit) AS debit, SUM(credit) AS credit FROM lines GROUP BY code
  )
  SELECT jsonb_build_object(
    'rows', COALESCE(jsonb_agg(jsonb_build_object(
      'code', code, 'debit', debit, 'credit', credit, 'balance', debit - credit) ORDER BY code), '[]'::jsonb),
    'debit', COALESCE(SUM(debit),0), 'credit', COALESCE(SUM(credit),0),
    'difference', COALESCE(SUM(debit) - SUM(credit), 0),
    -- how many entries the figures were computed over, so a windowed list can
    -- say what it is a window of
    'entries', (SELECT count(*) FROM entries)
  ) FROM per_acct;
$$;


-- The dashboard asks the same question as the statements: what are the figures
-- over every invoice, not over the newest 400 the browser happens to hold.
DROP FUNCTION IF EXISTS public.ns_dashboard_figures();
DROP FUNCTION IF EXISTS public.ns_dashboard_figures(integer);
CREATE OR REPLACE FUNCTION public.ns_dashboard_figures(p_months integer DEFAULT 6)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH inv AS (
    SELECT i.org_id AS org_id,
           i.id AS id,
           i.kind AS kind,
           i.status AS status,
           i.partner_id AS partner_id,
           to_char(i.doc_date, 'YYYY-MM-DD') AS d,
           i.total AS total
    FROM public.ns_invoice_docs i
    WHERE i.org_id IN (SELECT public.ns_my_orgs())
  ), monthly AS (
    SELECT to_char(date_trunc('month', d::date), 'YYYY-MM') AS month, SUM(total) AS total
    FROM inv
    WHERE kind = 'sale' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date >= (date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval)::date
    GROUP BY 1
  ), late AS (
    SELECT inv.id, inv.partner_id, inv.d, inv.total,
           (CURRENT_DATE - inv.d::date) AS days,
           -- the name comes with the row: the browser's partner list is a
           -- separate window and the two do not always arrive together
           (SELECT p.data->>'name' FROM public.ns_partners p
             WHERE p.org_id = inv.org_id AND p.data->>'id' = inv.partner_id LIMIT 1) AS partner
    FROM inv
    WHERE kind = 'sale' AND status = 'unpaid' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date < CURRENT_DATE - 14
    ORDER BY d ASC LIMIT 50
  )
  SELECT jsonb_build_object(
    'revenue', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'sale' AND COALESCE(status,'') <> 'cancelled'), 0),
    'spend', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'purchase' AND COALESCE(status,'') <> 'cancelled'), 0),
    'unpaid_count', (SELECT count(*) FROM inv WHERE status = 'unpaid'),
    'overdue_count', (SELECT count(*) FROM inv WHERE kind = 'sale' AND status = 'unpaid'
                        AND d ~ '^[0-9]{4}-[0-9]{2}' AND d::date < CURRENT_DATE - 14),
    'overdue', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'partner_id', partner_id, 'partner', partner, 'date', d, 'total', total, 'days', days) ORDER BY d) FROM late), '[]'::jsonb),
    'monthly', COALESCE((SELECT jsonb_agg(jsonb_build_object('month', month, 'total', total) ORDER BY month) FROM monthly), '[]'::jsonb)
  );
$$;

-- The bell shows how many alerts are unread. The feed it lists is capped at the
-- newest 200, so a count taken from the feed would undercount.
DROP FUNCTION IF EXISTS public.ns_notifications_unread();
CREATE OR REPLACE FUNCTION public.ns_notifications_unread()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM public.ns_biz_notifications n
  WHERE n.org_id IN (SELECT public.ns_my_orgs()) AND n.read = false;
$$;

REVOKE ALL ON FUNCTION public.ns_notifications_unread() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_notifications_unread() TO authenticated;

REVOKE ALL ON FUNCTION public.ns_dashboard_figures(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_dashboard_figures(integer) TO authenticated;

REVOKE ALL ON FUNCTION public.ns_aging_report(date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ns_trial_balance(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_aging_report(date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ns_trial_balance(date, date) TO authenticated;
