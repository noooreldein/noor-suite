-- Noor Suite — the database schema.
--
-- GENERATED. This file is a schema-only dump of a database that has every
-- migration applied, not a hand-written file. That is deliberate: the previous
-- hand-kept version had drifted from the database it was supposed to create
-- (functions that read tables only a later migration created, a missing comma
-- that silently skipped a dozen tables), so a fresh install produced a database
-- the app could not use. A dump cannot drift that way.
--
-- Regenerate after adding a migration:
--   pg_dump -h 127.0.0.1 -U postgres -d postgres --schema-only --no-owner \
--           --no-comments --schema=public > docs/supabase-schema.sql
-- then re-apply the header above.
--
-- deploy/migrate.sh applies this file, then docs/merge/port/*.sql in order (those
-- stay as the record of how the columns were introduced and are idempotent).

SET statement_timeout = 0;
--
-- PostgreSQL database dump
--
-- PostgreSQL database dump
--


-- Dumped from database version 14.25 (Ubuntu 14.25-0ubuntu0.22.04.2)
-- Dumped by pg_dump version 14.24 (Ubuntu 14.24-0ubuntu0.22.04.1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: ns_accounts_led_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_accounts_led_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_led_sync(NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;


--
-- Name: ns_accounts_led_unsync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_accounts_led_unsync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN DELETE FROM public.ns_led_accounts WHERE org_id = OLD.org_id AND id = COALESCE(OLD.data->>'id', OLD.id); RETURN OLD; END; $$;


--
-- Name: ns_advances_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_advances_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_hr_sync('advances', NEW.org_id, NEW.user_id, NEW.data, NEW.created_at, NEW.updated_at); RETURN NEW; END; $$;


--
-- Name: ns_aging_report(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_aging_report(p_as_of date DEFAULT CURRENT_DATE) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
      'name', COALESCE((SELECT p.name FROM public.ns_business_partners p
                        WHERE p.org_id IN (SELECT public.ns_my_orgs()) AND p.id = partner_id LIMIT 1), partner_id),
      'total', total, 'late', COALESCE(late,0),
      'buckets', jsonb_build_object('d0', COALESCE(d0,0), 'd31', COALESCE(d31,0),
                                    'd61', COALESCE(d61,0), 'd90', COALESCE(d90,0))
    )), '[]'::jsonb)
  ) FROM per_client;
$$;


--
-- Name: ns_ai_budget_take(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_ai_budget_take(p_org text, p_limit integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_calls integer;
BEGIN
  IF p_org IS NULL OR p_org = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'no_org');
  END IF;
  -- a caller may only spend its own company's budget
  IF p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_a_member');
  END IF;
  -- p_limit <= 0 means no cap configured on this deployment
  IF p_limit IS NULL OR p_limit <= 0 THEN
    RETURN jsonb_build_object('ok', true, 'limit', NULL, 'used', NULL);
  END IF;

  INSERT INTO public.ns_ai_usage (org_id, day, calls)
  VALUES (p_org, CURRENT_DATE, 1)
  ON CONFLICT (org_id, day) DO UPDATE
    SET calls = public.ns_ai_usage.calls + 1
    WHERE public.ns_ai_usage.calls < p_limit
  RETURNING calls INTO v_calls;

  IF v_calls IS NULL THEN
    SELECT calls INTO v_calls FROM public.ns_ai_usage WHERE org_id = p_org AND day = CURRENT_DATE;
    RETURN jsonb_build_object('ok', false, 'code', 'budget_exhausted', 'limit', p_limit, 'used', COALESCE(v_calls, 0));
  END IF;
  RETURN jsonb_build_object('ok', true, 'limit', p_limit, 'used', v_calls);
END $$;


--
-- Name: ns_ai_budget_used(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_ai_budget_used(p_org text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'day', CURRENT_DATE,
    'used', COALESCE((SELECT calls FROM public.ns_ai_usage
                       WHERE org_id = p_org AND day = CURRENT_DATE
                         AND p_org IN (SELECT public.ns_my_orgs())), 0)
  );
$$;


--
-- Name: ns_analysis_project_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_analysis_project_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- both sides as text: the two tables this guards do not agree on the type
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_projects p
    WHERE p.id::text = NEW.project_id::text AND p.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'project % is not a project of company %', NEW.project_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: ns_apply_op(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_apply_op(p_op jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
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
      WHEN 'ns_work_orders' THEN ARRAY['owner','manager']
      ELSE NULL END;
    IF v_req IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_table'); END IF;
    IF NOT (v_role = ANY(v_req)) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_role'); END IF;
  END LOOP;

  v_computed := '{}'::jsonb;
  FOR d IN SELECT * FROM jsonb_array_elements(COALESCE(p_op->'deltas','[]'::jsonb)) LOOP
    v_id := d->>'p'; v_br := d->>'b'; v_dlt := (d->>'d')::numeric;
    IF (v_computed->v_id) IS NULL THEN
      -- the product lives in the catalogue now and its quantities in the stock
      -- table. Reading the old JSONB blob is what made a product created in the
      -- app invisible to every operation: the screen said it added stock, and
      -- the function answered product_not_found.
      PERFORM 1 FROM public.ns_catalog_products
       WHERE id = v_id AND org_id = v_org FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'product_not_found', 'msg', 'منتج غير موجود: ' || v_id);
      END IF;
      SELECT COALESCE(jsonb_object_agg(branch_id, qty), '{}'::jsonb) INTO v_bs
        FROM public.ns_product_stock WHERE org_id = v_org AND product_id = v_id;
      IF v_bs = '{}'::jsonb THEN v_bs := jsonb_build_object('main', 0); END IF;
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
      WHEN 'ns_work_orders' THEN ARRAY['owner','manager']
      ELSE NULL END;
    IF v_req IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_table'); END IF;
    IF NOT (v_role = ANY(v_req)) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden_role'); END IF;
    EXECUTE format('DELETE FROM public.%I WHERE id = $1 AND (org_id = $2 OR (org_id IS NULL AND user_id = $3))', t)
      USING v_id, v_org, v_user;
  END LOOP;

  FOR pr IN SELECT * FROM jsonb_each(v_computed) LOOP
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
END $_$;


--
-- Name: ns_catalog(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_catalog(p_search text DEFAULT NULL::text, p_limit integer DEFAULT 500) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_catalog_products WHERE org_id IN (SELECT public.ns_my_orgs())),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'sku', c.sku, 'name', c.name, 'category', c.category, 'unit', c.unit,
        'packUnit', c.pack_unit, 'barcode', c.barcode, 'cost', c.cost, 'price', c.price,
        'minStock', c.min_stock, 'isService', c.is_service,
        'stock', COALESCE((SELECT SUM(s.qty) FROM public.ns_product_stock s WHERE s.product_id = c.id), 0),
        'branchStock', COALESCE((SELECT jsonb_object_agg(s.branch_id, s.qty) FROM public.ns_product_stock s WHERE s.product_id = c.id), '{}'::jsonb)
      ) ORDER BY c.name)
      FROM (SELECT * FROM public.ns_catalog_products
            WHERE org_id IN (SELECT public.ns_my_orgs())
              AND (p_search IS NULL OR p_search = '' OR name ILIKE '%' || p_search || '%' OR sku ILIKE '%' || p_search || '%')
            ORDER BY name LIMIT greatest(p_limit, 1)) c), '[]'::jsonb)
  );
$$;


--
-- Name: ns_crm_sync(text, uuid, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_crm_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_crm_leads (id, org_id, user_id, name, company, phone, stage, value, notes, created_at, updated_at)
  VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'company',''), NULLIF(p_data->>'phone',''),
          NULLIF(p_data->>'stage',''), COALESCE(NULLIF(p_data->>'value','')::numeric,0), NULLIF(p_data->>'notes',''),
          COALESCE(p_created, now()), now())
  ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, company = EXCLUDED.company, phone = EXCLUDED.phone,
    stage = EXCLUDED.stage, value = EXCLUDED.value, notes = EXCLUDED.notes, updated_at = now();
END; $$;


--
-- Name: ns_dashboard_figures(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_dashboard_figures(p_months integer DEFAULT 6) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
           (SELECT p.name FROM public.ns_business_partners p
             WHERE p.org_id = inv.org_id AND p.id = inv.partner_id LIMIT 1) AS partner
    FROM inv
    WHERE kind = 'sale' AND status = 'unpaid' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date < CURRENT_DATE - 14
    ORDER BY d ASC LIMIT 50
  ), entries AS (
    SELECT e.id FROM public.ns_journal_entries e
    WHERE e.org_id IN (SELECT public.ns_my_orgs())
  ), per_code AS (
    SELECT l.code AS code, SUM(l.debit) AS debit, SUM(l.credit) AS credit
    FROM public.ns_journal_lines l
    WHERE l.entry_id IN (SELECT id FROM entries)
    GROUP BY l.code
  ), books AS (
    SELECT
      COALESCE(SUM(CASE WHEN a.acct_type = 'revenue'
        THEN COALESCE(a.opening, 0) + COALESCE(pc.credit, 0) - COALESCE(pc.debit, 0) END), 0) AS revenue,
      COALESCE(SUM(CASE WHEN a.acct_type = 'expense'
        THEN COALESCE(a.opening, 0) + COALESCE(pc.debit, 0) - COALESCE(pc.credit, 0) END), 0) AS expenses
    FROM public.ns_led_accounts a
    LEFT JOIN per_code pc ON pc.code = a.code
    WHERE a.org_id IN (SELECT public.ns_my_orgs())
      AND a.is_group = false
  )
  SELECT jsonb_build_object(
    'revenue', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'sale' AND COALESCE(status,'') <> 'cancelled'), 0),
    'spend', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'purchase' AND COALESCE(status,'') <> 'cancelled'), 0),
    'unpaid_count', (SELECT count(*) FROM inv WHERE status = 'unpaid'),
    'overdue_count', (SELECT count(*) FROM inv WHERE kind = 'sale' AND status = 'unpaid'
                        AND d ~ '^[0-9]{4}-[0-9]{2}' AND d::date < CURRENT_DATE - 14),
    'overdue', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'partner_id', partner_id, 'partner', partner, 'date', d, 'total', total, 'days', days) ORDER BY d) FROM late), '[]'::jsonb),
    'monthly', COALESCE((SELECT jsonb_agg(jsonb_build_object('month', month, 'total', total) ORDER BY month) FROM monthly), '[]'::jsonb),
    -- the two figures the profit is made of, so the card can be rebuilt from them
    'ledger_revenue', (SELECT revenue FROM books),
    'ledger_expenses', (SELECT expenses FROM books),
    'net_profit', (SELECT revenue - expenses FROM books)
  );
$$;


--
-- Name: ns_employees_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_employees_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_hr_sync('employees', NEW.org_id, NEW.user_id, NEW.data, NEW.created_at, NEW.updated_at); RETURN NEW; END; $$;


--
-- Name: ns_hr_payroll_sync(text, uuid, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_hr_payroll_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(p_data->>'id',''); v_pos int := 0; l jsonb;
BEGIN
  -- the same guard as the eleven above: the policy's question, asked by the function
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_hr_payroll_runs (id, org_id, user_id, run_month, run_date, gross, total, advances, status,
      journal_account, paid_from, cancelled_at, cancelled_by, reversal_ref, created_at, updated_at)
  VALUES (v_id, p_org, p_user, NULLIF(p_data->>'month',''), NULLIF(p_data->>'date','')::date,
      NULLIF(p_data->>'gross','')::numeric, COALESCE(NULLIF(p_data->>'total','')::numeric,0),
      NULLIF(p_data->>'advances','')::numeric, NULLIF(p_data->>'status',''),
      NULLIF(p_data->>'journalAccount',''), NULLIF(p_data->>'paidFrom',''),
      NULLIF(p_data->>'cancelledAt','')::timestamptz, NULLIF(p_data->>'cancelledBy',''), NULLIF(p_data->>'reversalRef',''),
      COALESCE(p_created, now()), now())
  ON CONFLICT (id) DO UPDATE SET run_month = EXCLUDED.run_month, run_date = EXCLUDED.run_date, gross = EXCLUDED.gross,
    total = EXCLUDED.total, advances = EXCLUDED.advances, status = EXCLUDED.status,
    journal_account = EXCLUDED.journal_account, paid_from = EXCLUDED.paid_from, cancelled_at = EXCLUDED.cancelled_at,
    cancelled_by = EXCLUDED.cancelled_by, reversal_ref = EXCLUDED.reversal_ref, updated_at = now();

  DELETE FROM public.ns_hr_payroll_lines WHERE run_id = v_id;
  FOR l IN SELECT * FROM jsonb_array_elements(COALESCE(p_data->'lines','[]'::jsonb)) LOOP
    INSERT INTO public.ns_hr_payroll_lines (id, run_id, org_id, employee_id, name, salary, allowances, deductions,
        gross, net, advance, unpaid, position)
    VALUES (v_id || ':' || v_pos, v_id, p_org, NULLIF(l->>'employeeId',''), NULLIF(l->>'name',''),
        NULLIF(l->>'salary','')::numeric, NULLIF(l->>'allowances','')::numeric, NULLIF(l->>'deductions','')::numeric,
        NULLIF(l->>'gross','')::numeric, COALESCE(NULLIF(l->>'net','')::numeric,0),
        NULLIF(l->>'advance','')::numeric, NULLIF(l->>'unpaid','')::numeric, v_pos);
    v_pos := v_pos + 1;
  END LOOP;
END; $$;


--
-- Name: ns_hr_sync(text, text, uuid, jsonb, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_hr_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone, p_updated timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(p_data->>'id', '');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'employees' THEN
    INSERT INTO public.ns_hr_employees (id, org_id, user_id, name, role, department, phone, salary, allowances, deductions, leave_balance, hired_at, salary_history, created_at, updated_at)
    VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'role',''), NULLIF(p_data->>'department',''),
            NULLIF(p_data->>'phone',''), COALESCE(NULLIF(p_data->>'salary','')::numeric,0),
            COALESCE(NULLIF(p_data->>'allowances','')::numeric,0), COALESCE(NULLIF(p_data->>'deductions','')::numeric,0),
            NULLIF(p_data->>'leaveBalance','')::numeric, NULLIF(p_data->>'hiredAt','')::date, p_data->'salaryHistory',
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, department = EXCLUDED.department,
      phone = EXCLUDED.phone, salary = EXCLUDED.salary, allowances = EXCLUDED.allowances, deductions = EXCLUDED.deductions,
      leave_balance = EXCLUDED.leave_balance, hired_at = EXCLUDED.hired_at, salary_history = EXCLUDED.salary_history, updated_at = now();
  ELSIF p_which = 'advances' THEN
    INSERT INTO public.ns_hr_advances (id, org_id, user_id, employee_id, amount, remaining, issued_on, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'employeeId',''), COALESCE(NULLIF(p_data->>'amount','')::numeric,0),
            COALESCE(NULLIF(p_data->>'remaining','')::numeric,0), NULLIF(p_data->>'date','')::date,
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET employee_id = EXCLUDED.employee_id, amount = EXCLUDED.amount,
      remaining = EXCLUDED.remaining, issued_on = EXCLUDED.issued_on, updated_at = now();
  ELSIF p_which = 'leaves' THEN
    INSERT INTO public.ns_hr_leaves (id, org_id, user_id, employee_id, leave_type, from_date, to_date, days, status, requested_at, approved_at, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'employeeId',''), NULLIF(p_data->>'type',''),
            NULLIF(p_data->>'from','')::date, NULLIF(p_data->>'to','')::date,
            COALESCE(NULLIF(p_data->>'days','')::numeric,0), NULLIF(p_data->>'status',''),
            NULLIF(p_data->>'requestedAt','')::timestamptz, NULLIF(p_data->>'approvedAt','')::timestamptz,
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET employee_id = EXCLUDED.employee_id, leave_type = EXCLUDED.leave_type,
      from_date = EXCLUDED.from_date, to_date = EXCLUDED.to_date, days = EXCLUDED.days, status = EXCLUDED.status,
      requested_at = EXCLUDED.requested_at, approved_at = EXCLUDED.approved_at, updated_at = now();
  END IF;
END;
$$;


--
-- Name: ns_invoice_cancel(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_cancel(p_id text, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_row public.ns_invoice_docs; v_role text;
BEGIN
  SELECT * INTO v_row FROM public.ns_invoice_docs WHERE id = p_id FOR UPDATE;
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = v_row.org_id AND m.user_id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','accountant') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  IF v_row.status = 'cancelled' THEN RETURN jsonb_build_object('ok', true, 'already', true, 'doc_no', v_row.doc_no); END IF;
  UPDATE public.ns_invoice_docs
     SET status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason, updated_at = now()
   WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'doc_no', v_row.doc_no);
END;
$$;


--
-- Name: ns_invoice_docs_no_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_docs_no_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.doc_no IS NOT NULL THEN
    RAISE EXCEPTION 'invoice % carries number % — cancel it, do not delete it', OLD.id, OLD.doc_no
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;


--
-- Name: ns_invoice_docs_number(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_docs_number() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.doc_no IS NULL AND COALESCE(NEW.status, '') <> 'draft' THEN
    NEW.doc_no := public.ns_invoice_next_no(NEW.org_id, NEW.kind, EXTRACT(YEAR FROM COALESCE(NEW.doc_date, CURRENT_DATE))::int);
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ns_invoice_docs_shift_open(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_docs_shift_open() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_closed text;
BEGIN
  IF NEW.shift_id IS NULL THEN RETURN NEW; END IF;
  SELECT s.data->>'closedAt' INTO v_closed FROM public.ns_shifts s WHERE s.id = NEW.shift_id;
  IF v_closed IS NOT NULL AND v_closed <> '' THEN
    RAISE EXCEPTION 'shift % is closed — a sale cannot be added to it', NEW.shift_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ns_invoice_next_no(text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_next_no(p_org text, p_kind text, p_year integer) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_no     integer;
  v_prefix text;
  v_used   integer;
BEGIN
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'a company id is required' USING ERRCODE = '22023';
  END IF;
  IF current_setting('request.jwt.claims', true) IS NOT NULL
     AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of this company' USING ERRCODE = '42501';
  END IF;

  v_prefix := CASE p_kind
    WHEN 'sale' THEN 'INV-' WHEN 'purchase' THEN 'PUR-' WHEN 'return' THEN 'RET-' ELSE 'DOC-' END
    || p_year::text || '-';

  -- what the company already holds, so a new number can never land on it
  SELECT COALESCE(max(NULLIF(regexp_replace(doc_no, '^.*-', ''), '')::integer), 0)
    INTO v_used
    FROM public.ns_invoice_docs
   WHERE org_id = p_org AND doc_no LIKE v_prefix || '%';

  INSERT INTO public.ns_invoice_series (org_id, kind, year, last)
  VALUES (p_org, p_kind, p_year, GREATEST(v_used + 1, 1))
  ON CONFLICT (org_id, kind, year) DO UPDATE
    SET last = GREATEST(public.ns_invoice_series.last + 1, v_used + 1)
  RETURNING last INTO v_no;

  RETURN v_prefix || lpad(v_no::text, 6, '0');
END; $$;


--
-- Name: ns_invoice_outstanding(text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_outstanding(p_org text, p_invoice text, p_total numeric) RETURNS numeric
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- It was a SQL function, so it could not carry a guard statement; as plpgsql it can, and a
  -- caller outside the company gets a refusal rather than a silently wrong number.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  RETURN GREATEST(0, round(p_total - COALESCE((
    SELECT sum(amount) FROM public.ns_payments
     WHERE org_id = p_org AND invoice_id = p_invoice
  ), 0), 2));
END
$$;


--
-- Name: ns_invoice_prefix(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_prefix(p_kind text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE p_kind
    WHEN 'sale' THEN 'INV'
    WHEN 'purchase' THEN 'PUR'
    WHEN 'sale_return' THEN 'RET'
    WHEN 'return' THEN 'RET'
    ELSE 'DOC' END;
$$;


--
-- Name: ns_invoice_reminder_invoice_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_reminder_invoice_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.invoice_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_invoice_docs i
    WHERE i.id::text = NEW.invoice_id::text AND i.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'ns_invoice_reminders_invoice_in_org: invoice % is not an invoice of company %',
      NEW.invoice_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation',
            CONSTRAINT = 'ns_invoice_reminders_invoice_in_org';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: ns_invoice_save(jsonb, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_save(p_e jsonb, p_user uuid, p_org text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  -- the id is global, so an invoice id that belongs to another company must be
  -- refused here: the ON CONFLICT below would otherwise rewrite that row
  IF EXISTS (SELECT 1 FROM public.ns_invoice_docs WHERE id = p_e->>'id' AND org_id <> p_org) THEN
    RAISE EXCEPTION 'invoice % belongs to another company', p_e->>'id' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- the foreign keys decide whether the partner and the branch exist; this only
  -- turns their violation into a sentence the person filling the form can act on
  BEGIN
  INSERT INTO public.ns_invoice_docs (
    id, org_id, user_id, kind, partner_id, branch_id, doc_date, due_date, subtotal, vat,
    total, collected, status, note, payment_method, shift_id, work_order_id, secret, etax,
    original_id, created_at, updated_at)
  VALUES (
    p_e->>'id', p_org, p_user, COALESCE(NULLIF(p_e->>'kind', ''), 'sale'),
    NULLIF(p_e->>'partnerId', ''), NULLIF(p_e->>'branchId', ''),
    NULLIF(p_e->>'date', '')::date, NULLIF(p_e->>'dueDate', '')::date,
    COALESCE((p_e->>'subtotal')::numeric, 0), COALESCE((p_e->>'vat')::numeric, 0),
    COALESCE((p_e->>'total')::numeric, 0), COALESCE((p_e->>'collected')::numeric, 0),
    NULLIF(p_e->>'status', ''), p_e->>'note', p_e->>'paymentMethod',
    p_e->>'shiftId', p_e->>'workOrderId', p_e->>'secret', p_e->'etax',
    NULLIF(p_e->>'originalId', ''),
    COALESCE(NULLIF(p_e->>'createdAt', '')::timestamptz, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    kind = EXCLUDED.kind, partner_id = EXCLUDED.partner_id, branch_id = EXCLUDED.branch_id,
    doc_date = EXCLUDED.doc_date, due_date = EXCLUDED.due_date,
    subtotal = EXCLUDED.subtotal, vat = EXCLUDED.vat, total = EXCLUDED.total,
    collected = EXCLUDED.collected, status = EXCLUDED.status, note = EXCLUDED.note,
    payment_method = EXCLUDED.payment_method, shift_id = EXCLUDED.shift_id,
    work_order_id = EXCLUDED.work_order_id,
    -- a write that does not mention the e-invoice record must not erase it
    secret = COALESCE(EXCLUDED.secret, public.ns_invoice_docs.secret),
    etax = COALESCE(EXCLUDED.etax, public.ns_invoice_docs.etax),
    original_id = COALESCE(EXCLUDED.original_id, public.ns_invoice_docs.original_id),
    updated_at = now();
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'الفاتورة تشير إلى جهة أو فرع غير موجود في هذه الشركة'
      USING ERRCODE = '23503',
            HINT = 'اختر الجهة والفرع من القائمة، أو أنشئهما أولاً.';
  END;

  -- the lines are replaced wholesale: an invoice edit is a new set of lines
  DELETE FROM public.ns_invoice_lines WHERE invoice_id = p_e->>'id';
  INSERT INTO public.ns_invoice_lines (
    org_id, invoice_id, position, product_id, name, qty, price, unit, factor, base_qty, cost, labor)
  SELECT p_org, p_e->>'id', (it.ord - 1),
         NULLIF(it.line->>'productId', ''), COALESCE(it.line->>'name', ''),
         COALESCE((it.line->>'qty')::numeric, 0), COALESCE((it.line->>'price')::numeric, 0),
         it.line->>'unit', (it.line->>'factor')::numeric, (it.line->>'baseQty')::numeric,
         (it.line->>'cost')::numeric,
         CASE WHEN jsonb_typeof(it.line->'labor') = 'boolean' THEN (it.line->>'labor')::boolean ELSE NULL END
  FROM jsonb_array_elements(COALESCE(p_e->'items', '[]'::jsonb)) WITH ORDINALITY AS it(line, ord);
END;
$$;


--
-- Name: ns_invoice_upsert(jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_invoice_upsert(p_e jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_user uuid := auth.uid(); v_role text;
BEGIN
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'unauthenticated'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = p_org AND m.user_id = v_user;
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','accountant','cashier','sales') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  PERFORM public.ns_invoice_save(p_e, v_user, p_org);
  RETURN jsonb_build_object('ok', true, 'id', p_e->>'id');
END;
$$;


--
-- Name: ns_join_org(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_join_org(p_code text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: ns_journal_page(integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_journal_page(p_offset integer DEFAULT 0, p_limit integer DEFAULT 200) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH j AS (
    SELECT e.id, e.org_id, e.entry_date, e.note, e.source, e.ref, e.created_at
    FROM public.ns_journal_entries e
    WHERE e.org_id IN (SELECT public.ns_my_orgs())
    ORDER BY e.entry_date DESC NULLS LAST, e.created_at DESC
    LIMIT greatest(p_limit, 1) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_journal_entries WHERE org_id IN (SELECT public.ns_my_orgs())),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', j.id, 'org_id', j.org_id,
        'data', jsonb_build_object('id', j.id, 'date', to_char(j.entry_date, 'YYYY-MM-DD'),
                 'note', j.note, 'source', j.source, 'ref', j.ref,
                 'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', l.code, 'debit', l.debit, 'credit', l.credit) ORDER BY l.position)
                                    FROM public.ns_journal_lines l WHERE l.entry_id = j.id), '[]'::jsonb)))
      ORDER BY j.entry_date DESC NULLS LAST, j.created_at DESC) FROM j), '[]'::jsonb)
  );
$$;


--
-- Name: ns_journal_period_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_journal_period_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF public.ns_period_is_closed(NEW.org_id, NEW.entry_date) THEN
    RAISE EXCEPTION 'period % is closed for company %', to_char(NEW.entry_date, 'YYYY-MM'), NEW.org_id
      USING ERRCODE = 'check_violation',
            HINT = 'reopen the period in settings, or post the entry into an open period';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ns_journal_save(jsonb, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_journal_save(p_e jsonb, p_user uuid, p_org text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ns_journal_entries WHERE id = p_e->>'id' AND org_id <> p_org) THEN
    RAISE EXCEPTION 'journal entry % belongs to another company', p_e->>'id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- a journal that does not balance is not a journal, it is a wrong number in
  -- the books: refuse it here, in the same transaction, rather than let the trial
  -- balance carry the difference until someone notices a quarter later
  DECLARE
    v_debit numeric := 0;
    v_credit numeric := 0;
    v_lines integer := 0;
  BEGIN
    SELECT COALESCE(sum(COALESCE((l.line->>'debit')::numeric, (l.line->>'d')::numeric, 0)), 0),
           COALESCE(sum(COALESCE((l.line->>'credit')::numeric, (l.line->>'c')::numeric, 0)), 0),
           count(*)
      INTO v_debit, v_credit, v_lines
      FROM jsonb_array_elements(COALESCE(p_e->'lines', '[]'::jsonb)) AS l(line);

    IF v_lines < 2 THEN
      RAISE EXCEPTION 'journal % needs at least two lines', p_e->>'id' USING ERRCODE = 'check_violation';
    END IF;
    IF abs(v_debit - v_credit) > 0.005 THEN
      RAISE EXCEPTION 'journal % does not balance: debit % credit %', p_e->>'id', v_debit, v_credit
        USING ERRCODE = 'check_violation';
    END IF;
  END;

  INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref, created_at, updated_at)
  VALUES (p_e->>'id', p_org, p_user, NULLIF(p_e->>'date', '')::date, p_e->>'note', p_e->>'source',
          NULLIF(p_e->>'ref', ''), COALESCE(NULLIF(p_e->>'createdAt', '')::timestamptz, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    entry_date = EXCLUDED.entry_date, note = EXCLUDED.note, source = EXCLUDED.source,
    ref = EXCLUDED.ref, updated_at = now();

  DELETE FROM public.ns_journal_lines WHERE entry_id = p_e->>'id';
  -- the same two shapes the backfill accepts: {code, debit, credit} and the
  -- older {a, d, c} that names its account by an alias
  INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit)
  SELECT p_org, p_e->>'id', (l.ord - 1),
         COALESCE(NULLIF(l.line->>'code', ''),
                  CASE l.line->>'a'
                    WHEN 'cash' THEN '1101'
                    WHEN 'bank' THEN '1102'
                    WHEN 'inventory' THEN '1103'
                    WHEN 'receivable' THEN '1104'
                    WHEN 'payable' THEN '2101'
                    WHEN 'vat' THEN '2102'
                    WHEN 'capital' THEN '3101'
                    WHEN 'revenue' THEN '4101'
                    WHEN 'sales' THEN '4101'
                    WHEN 'cogs' THEN '5101'
                    WHEN 'purchases' THEN '1103'
                    WHEN 'salaries' THEN '5201'
                    WHEN 'rent' THEN '5202'
                    WHEN 'utilities' THEN '5203'
                    ELSE '5204' END),
         COALESCE((l.line->>'debit')::numeric, (l.line->>'d')::numeric, 0),
         COALESCE((l.line->>'credit')::numeric, (l.line->>'c')::numeric, 0)
  FROM jsonb_array_elements(COALESCE(p_e->'lines', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord);
END;
$$;


--
-- Name: ns_journal_upsert(jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_journal_upsert(p_e jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_user uuid := auth.uid(); v_role text;
BEGIN
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'unauthenticated'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = p_org AND m.user_id = v_user;
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','accountant') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  PERFORM public.ns_journal_save(p_e, v_user, p_org);
  RETURN jsonb_build_object('ok', true, 'id', p_e->>'id');
END;
$$;


--
-- Name: ns_jsonb_employee_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_jsonb_employee_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_employee text;
BEGIN
  -- only rows that actually carry a reference are checked
  IF NEW.data IS NULL OR NOT (NEW.data ? 'employeeId') THEN
    RETURN NEW;
  END IF;
  v_employee := nullif(NEW.data ->> 'employeeId', '');
  IF v_employee IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_hr_employees e
    WHERE e.id = v_employee AND e.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION '%: employee % is not an employee of org %', TG_NAME, v_employee, NEW.org_id
      USING ERRCODE = '23503',
            HINT = 'The employee must exist in this company before a leave, advance or attendance row can name it.';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: ns_jsonb_ref_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_jsonb_ref_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  pair text;
  key_name text;
  target text;
  v_ref text;
  v_key text;
  v_row jsonb;
  found int;
BEGIN
  v_row := to_jsonb(NEW);
  -- one trigger may carry several pairs: flatten them all first
  FOREACH pair IN ARRAY string_to_array(array_to_string(TG_ARGV, ','), ',') LOOP
    key_name := split_part(pair, ':', 1);
    target := split_part(pair, ':', 2);
    -- a typed row keeps the same reference in a snake_case column
    v_key := lower(regexp_replace(key_name, '([A-Z])', '_\1', 'g'));
    IF v_row ? 'data' THEN
      IF NOT (v_row -> 'data' ? key_name) THEN
        CONTINUE;
      END IF;
      v_ref := nullif(v_row -> 'data' ->> key_name, '');
    ELSE
      IF NOT (v_row ? v_key) THEN
        CONTINUE;
      END IF;
      v_ref := nullif(v_row ->> v_key, '');
    END IF;
    IF v_ref IS NULL THEN
      CONTINUE;
    END IF;
    -- the referenced row must exist in the same company
    EXECUTE format('SELECT 1 FROM public.%I WHERE id = $1 AND org_id = $2', target)
      INTO found USING v_ref, NEW.org_id;
    IF found IS NULL THEN
      RAISE EXCEPTION '%: %.% names % % which is not a row of this company', TG_NAME, TG_TABLE_NAME, key_name, target, v_ref
        USING ERRCODE = '23503',
              HINT = format('Create the %s row in this company first, or clear %s on this row.', target, key_name);
    END IF;
  END LOOP;
  RETURN NEW;
END $_$;


--
-- Name: ns_leads_crm_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_leads_crm_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_crm_sync(NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;


--
-- Name: ns_leads_crm_unsync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_leads_crm_unsync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN DELETE FROM public.ns_crm_leads WHERE org_id = OLD.org_id AND id = COALESCE(OLD.data->>'id', OLD.id); RETURN OLD; END; $$;


--
-- Name: ns_leaves_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_leaves_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_hr_sync('leaves', NEW.org_id, NEW.user_id, NEW.data, NEW.created_at, NEW.updated_at); RETURN NEW; END; $$;


--
-- Name: ns_led_sync(text, uuid, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_led_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_led_accounts (id, org_id, user_id, code, name, acct_type, parent, is_group, opening, created_at, updated_at)
  VALUES (v_id, p_org, p_user, NULLIF(p_data->>'code',''), COALESCE(p_data->>'name',''), NULLIF(p_data->>'type',''),
          NULLIF(p_data->>'parent',''), COALESCE((p_data->>'isGroup')::boolean, false),
          COALESCE(NULLIF(p_data->>'opening','')::numeric, 0), COALESCE(p_created, now()), now())
  ON CONFLICT (org_id, id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, acct_type = EXCLUDED.acct_type,
    parent = EXCLUDED.parent, is_group = EXCLUDED.is_group, opening = EXCLUDED.opening, updated_at = now();
END; $$;


--
-- Name: ns_misc_row_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_misc_row_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_misc_sync(TG_ARGV[0], NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;


--
-- Name: ns_misc_row_unsync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_misc_row_unsync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(OLD.data->>'id', OLD.id);
BEGIN
  IF TG_ARGV[0] = 'companySettings' THEN DELETE FROM public.ns_co_company_settings WHERE org_id = OLD.org_id AND id = v_id;
  ELSIF TG_ARGV[0] = 'activity' THEN DELETE FROM public.ns_aud_activity WHERE org_id = OLD.org_id AND id = v_id;
  ELSIF TG_ARGV[0] = 'workOrders' THEN DELETE FROM public.ns_wo_work_orders WHERE org_id = OLD.org_id AND id = v_id;
  END IF;
  RETURN OLD; END; $$;


--
-- Name: ns_misc_sync(text, text, uuid, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_misc_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'companySettings' THEN
    INSERT INTO public.ns_co_company_settings (id, org_id, user_id, po_approval_limit, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'poApprovalLimit','')::numeric, COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET po_approval_limit = EXCLUDED.po_approval_limit, updated_at = now();
  ELSIF p_which = 'activity' THEN
    INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, month, total, doc, doc_type,
        revision, client_ip, user_agent, created_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'at','')::timestamptz, NULLIF(p_data->>'by',''), NULLIF(p_data->>'kind',''),
        NULLIF(p_data->>'ref',''), NULLIF(p_data->>'text',''), NULLIF(p_data->>'month',''),
        NULLIF(p_data->>'total','')::numeric, NULLIF(p_data->>'doc',''), NULLIF(p_data->>'doc_type',''),
        NULLIF(p_data->>'revision','')::int, NULLIF(p_data->>'client_ip',''), NULLIF(p_data->>'user_agent',''),
        COALESCE(p_created, now()))
    ON CONFLICT (org_id, id) DO UPDATE SET at = EXCLUDED.at, actor = EXCLUDED.actor, kind = EXCLUDED.kind,
      ref = EXCLUDED.ref, text = EXCLUDED.text, month = EXCLUDED.month, total = EXCLUDED.total, doc = EXCLUDED.doc,
      doc_type = EXCLUDED.doc_type, revision = EXCLUDED.revision, client_ip = EXCLUDED.client_ip,
      user_agent = EXCLUDED.user_agent;
  ELSIF p_which = 'workOrders' THEN
    INSERT INTO public.ns_wo_work_orders (id, org_id, user_id, number, customer_id, technician, description, status,
        due_date, delivered_at, parts, labor, subtotal, vat, total, invoice_id, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'number',''), NULLIF(p_data->>'customerId',''),
        NULLIF(p_data->>'technician',''), NULLIF(p_data->>'description',''), NULLIF(p_data->>'status',''),
        NULLIF(p_data->>'dueDate','')::date, NULLIF(p_data->>'deliveredAt','')::timestamptz,
        COALESCE(p_data->'parts','[]'::jsonb), COALESCE(p_data->'labor','[]'::jsonb),
        COALESCE(NULLIF(p_data->>'subtotal','')::numeric,0), COALESCE(NULLIF(p_data->>'vat','')::numeric,0),
        COALESCE(NULLIF(p_data->>'total','')::numeric,0), NULLIF(p_data->>'invoiceId',''),
        COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET number = EXCLUDED.number, customer_id = EXCLUDED.customer_id,
      technician = EXCLUDED.technician, description = EXCLUDED.description, status = EXCLUDED.status,
      due_date = EXCLUDED.due_date, delivered_at = EXCLUDED.delivered_at, parts = EXCLUDED.parts, labor = EXCLUDED.labor,
      subtotal = EXCLUDED.subtotal, vat = EXCLUDED.vat, total = EXCLUDED.total, invoice_id = EXCLUDED.invoice_id,
      updated_at = now();
  END IF;
END; $$;


--
-- Name: ns_my_orgs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_my_orgs() RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT org_id FROM public.ns_members WHERE user_id = auth.uid()
$$;


--
-- Name: ns_net_profit_monthly(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_net_profit_monthly(p_months integer DEFAULT 6) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH span AS (
    SELECT (date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval)::date AS first_day
  ), e AS (
    SELECT je.id, je.entry_date
    FROM public.ns_journal_entries je, span
    WHERE je.org_id IN (SELECT public.ns_my_orgs())
      AND je.entry_date >= span.first_day
  ), per_month_type AS (
    SELECT to_char(date_trunc('month', e.entry_date), 'YYYY-MM') AS month,
           a.acct_type AS t,
           SUM(CASE WHEN a.acct_type = 'revenue' THEN l.credit - l.debit
                    WHEN a.acct_type = 'expense' THEN l.debit - l.credit
                    ELSE 0 END) AS amount
    FROM e
    JOIN public.ns_journal_lines l ON l.entry_id = e.id
    JOIN public.ns_led_accounts a
      ON a.code = l.code
     AND a.org_id IN (SELECT public.ns_my_orgs())
     AND a.is_group = false
    GROUP BY 1, 2
  ), months AS (
    SELECT month,
           SUM(CASE WHEN t = 'revenue' THEN amount WHEN t = 'expense' THEN -amount ELSE 0 END) AS net,
           SUM(CASE WHEN t = 'revenue' THEN amount ELSE 0 END) AS revenue,
           SUM(CASE WHEN t = 'expense' THEN amount ELSE 0 END) AS expenses
    FROM per_month_type
    GROUP BY month
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('month', month, 'net', net, 'revenue', revenue, 'expenses', expenses) ORDER BY month), '[]'::jsonb)
  FROM months;
$$;


--
-- Name: ns_notifications_unread(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_notifications_unread() RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT count(*)::int FROM public.ns_biz_notifications n
  WHERE n.org_id IN (SELECT public.ns_my_orgs()) AND n.read = false;
$$;


--
-- Name: ns_op_row_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_op_row_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  PERFORM public.ns_op_sync(TG_ARGV[0], NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;


--
-- Name: ns_op_row_unsync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_op_row_unsync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF TG_ARGV[0] = 'branches' THEN DELETE FROM public.ns_op_branches WHERE org_id = OLD.org_id AND id = COALESCE(OLD.data->>'id', OLD.id);
  ELSIF TG_ARGV[0] = 'shifts' THEN DELETE FROM public.ns_op_shifts WHERE id = COALESCE(OLD.data->>'id', OLD.id);
  END IF;
  RETURN OLD; END; $$;


--
-- Name: ns_op_sync(text, text, uuid, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_op_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'branches' THEN
    INSERT INTO public.ns_op_branches (id, org_id, user_id, name, address, created_at, updated_at)
    VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'address',''), COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, updated_at = now();
  ELSIF p_which = 'shifts' THEN
    INSERT INTO public.ns_op_shifts (id, org_id, user_id, opened_at, closed_at, opening_cash, counted_cash,
        expected_cash, cash_diff, sales_count, sales_total, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'openedAt','')::timestamptz, NULLIF(p_data->>'closedAt','')::timestamptz,
        COALESCE(NULLIF(p_data->>'openingCash','')::numeric,0), NULLIF(p_data->>'countedCash','')::numeric,
        NULLIF(p_data->>'expectedCash','')::numeric, NULLIF(p_data->>'diff','')::numeric,
        NULLIF(p_data->>'salesCount','')::int, NULLIF(p_data->>'salesTotal','')::numeric,
        COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET opened_at = EXCLUDED.opened_at, closed_at = EXCLUDED.closed_at,
      opening_cash = EXCLUDED.opening_cash, counted_cash = EXCLUDED.counted_cash, expected_cash = EXCLUDED.expected_cash,
      cash_diff = EXCLUDED.cash_diff, sales_count = EXCLUDED.sales_count, sales_total = EXCLUDED.sales_total, updated_at = now();
  END IF;
END; $$;


--
-- Name: ns_orgs_with_roles(text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_orgs_with_roles(p_roles text[]) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT org_id FROM public.ns_members WHERE user_id = auth.uid() AND role = ANY(p_roles)
$$;


--
-- Name: ns_partner_list(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_partner_list(p_search text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'type', p.type, 'phone', p.phone, 'email', p.email,
      'address', p.address, 'paymentTerms', p.payment_terms, 'notes', p.notes,
      'salesTotal', COALESCE((SELECT SUM(d.total) FROM public.ns_invoice_docs d
                              WHERE d.partner_id = p.id AND d.kind = 'sale' AND COALESCE(d.status,'') <> 'cancelled'), 0),
      'outstanding', COALESCE((SELECT SUM(d.total - d.collected) FROM public.ns_invoice_docs d
                              WHERE d.partner_id = p.id AND d.kind = 'sale' AND COALESCE(d.status,'') <> 'cancelled'
                                AND d.total - d.collected > 0), 0)
    ) ORDER BY p.name), '[]'::jsonb)
  FROM public.ns_business_partners p
  WHERE p.org_id IN (SELECT public.ns_my_orgs())
    AND (p_search IS NULL OR p_search = '' OR p.name ILIKE '%' || p_search || '%' OR p.phone ILIKE '%' || p_search || '%');
$$;


--
-- Name: ns_partner_totals(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_partner_totals(p_partner_id text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH d AS (
    SELECT * FROM public.ns_invoice_docs
    WHERE partner_id = p_partner_id
      AND org_id IN (SELECT public.ns_my_orgs())
      AND COALESCE(status, '') <> 'cancelled'
  )
  SELECT jsonb_build_object(
    'sales_total', COALESCE((SELECT SUM(total) FROM d WHERE kind = 'sale'), 0),
    'sales_count', (SELECT count(*) FROM d WHERE kind = 'sale'),
    'purchases_total', COALESCE((SELECT SUM(total) FROM d WHERE kind = 'purchase'), 0),
    'purchases_count', (SELECT count(*) FROM d WHERE kind = 'purchase'),
    'outstanding', COALESCE((SELECT SUM(total - collected) FROM d
                              WHERE kind = 'sale' AND total - collected > 0), 0),
    'unpaid_count', (SELECT count(*) FROM d WHERE kind = 'sale' AND status = 'unpaid'),
    'last_sale', (SELECT max(doc_date) FROM d WHERE kind = 'sale')
  );
$$;


--
-- Name: ns_partners_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_partners_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_business_partners (id, org_id, user_id, name, type, phone, email, address, payment_terms, notes, created_at, updated_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id, COALESCE(NEW.data->>'name', ''),
          NULLIF(NEW.data->>'type', ''), NULLIF(NEW.data->>'phone', ''), NULLIF(NEW.data->>'email', ''),
          NULLIF(NEW.data->>'address', ''),
          COALESCE(NULLIF(NEW.data->>'paymentTerms', '')::int, NULLIF(NEW.data->>'terms', '')::int),
          NULLIF(NEW.data->>'notes', ''),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, type = EXCLUDED.type, phone = EXCLUDED.phone, email = EXCLUDED.email,
    address = EXCLUDED.address, payment_terms = EXCLUDED.payment_terms, notes = EXCLUDED.notes,
    updated_at = now();
  RETURN NEW;
END;
$$;


--
-- Name: ns_payment_activity(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payment_activity() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, total, doc, doc_type)
  VALUES ('act_pay_' || NEW.id, NEW.org_id, NEW.taken_by, COALESCE(NEW.created_at, now()),
          NULL, 'collection', NEW.invoice_id, NEW.note, NEW.amount, NEW.id, 'payment')
  ON CONFLICT (org_id, id) DO NOTHING;
  RETURN NEW;
END $$;


--
-- Name: ns_payment_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payment_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_total numeric;
  v_already numeric;
BEGIN
  SELECT COALESCE(total, 0) INTO v_total
    FROM public.ns_invoice_docs
   WHERE org_id = NEW.org_id AND id = NEW.invoice_id;

  IF v_total IS NULL THEN
    -- an invoice that does not exist cannot be collected against
    RAISE EXCEPTION 'invoice % does not exist in company %', NEW.invoice_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO v_already
    FROM public.ns_payments
   WHERE org_id = NEW.org_id AND invoice_id = NEW.invoice_id AND id <> NEW.id;

  IF v_already + NEW.amount > v_total + 0.005 THEN
    RAISE EXCEPTION 'collection of % exceeds the % still owed on invoice %', NEW.amount, round(v_total - v_already, 2), NEW.invoice_id
      USING ERRCODE = 'check_violation',
            HINT = 'collect the outstanding balance or less';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: ns_payment_reconcile_once(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payment_reconcile_once() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- clearing both is how an accountant undoes a wrong match; moving a settled one to a
  -- different line is not a correction, it is a second assignment
  IF OLD.reconciled_at IS NOT NULL
     AND NEW.reconciled_at IS NOT NULL
     AND (NEW.reconciled_at <> OLD.reconciled_at OR COALESCE(NEW.reconciled_ref, '') <> COALESCE(OLD.reconciled_ref, '')) THEN
    RAISE EXCEPTION 'payment % is already reconciled against line %', OLD.id, OLD.reconciled_ref
      USING ERRCODE = 'check_violation',
            HINT = 'clear the existing match before assigning a different one';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ns_payment_save(jsonb, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payment_save(p_payment jsonb, p_org text, p_lines jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_id text := p_payment->>'id';
  v_invoice text := p_payment->>'invoiceId';
  v_amount numeric := COALESCE((p_payment->>'amount')::numeric, 0);
  v_method text := COALESCE(p_payment->>'method', 'cash');
  v_total numeric;
  v_collected numeric;
  v_left numeric;
  v_status text;
  v_entry text := 'jp_' || COALESCE(p_payment->>'id', '');
  v_line jsonb;
  v_pos integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'accountant'::text,'cashier'::text,'sales'::text]) o
     WHERE o = p_org
  ) THEN
    RAISE EXCEPTION 'not a member of company % with rights to collect', p_org
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- the invoice, locked: the balance this call checks against is the server's own collected
  -- column, not the caller's view, and the lock is what serialises two devices collecting
  -- the same balance — the second one waits, then sees the first one's payment
  SELECT total, collected INTO v_total, v_collected
    FROM public.ns_invoice_docs
   WHERE org_id = p_org AND id = v_invoice
   FOR UPDATE;

  IF v_total IS NULL THEN
    RAISE EXCEPTION 'invoice % does not exist in company %', v_invoice, p_org
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- already written: this is a retry, and it must not collect anything a second time
  IF EXISTS (SELECT 1 FROM public.ns_payments WHERE org_id = p_org AND id = v_id) THEN
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'duplicate', true,
                              'collected', v_collected, 'total', v_total,
                              'outstanding', v_total - v_collected,
                              'status', (SELECT status FROM public.ns_invoice_docs WHERE org_id = p_org AND id = v_invoice));
  END IF;

  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'a collection of % is not money', v_amount
      USING ERRCODE = 'check_violation';
  END IF;

  v_left := v_total - v_collected;
  IF v_amount > v_left + 0.005 THEN
    RAISE EXCEPTION 'collection of % exceeds the % outstanding on invoice %', v_amount, round(v_left, 2), v_invoice
      USING ERRCODE = 'check_violation', HINT = 'collect the balance, not more';
  END IF;


  INSERT INTO public.ns_payments (id, org_id, invoice_id, partner_id, paid_on, amount, method, reference, note, taken_by)
  VALUES (v_id, p_org, v_invoice, NULLIF(p_payment->>'partnerId', ''), COALESCE((p_payment->>'date')::date, current_date),
          v_amount, v_method, NULLIF(p_payment->>'reference', ''), p_payment->>'note',
          NULLIF(p_payment->>'takenBy', '')::uuid);

  v_collected := v_collected + v_amount;
  v_status := CASE WHEN v_collected >= v_total - 0.005 THEN 'paid'
                   WHEN v_collected > 0 THEN 'partial'
                   ELSE 'unpaid' END;

  -- the typed table is the one the guard and the reports read, so it is written first
  UPDATE public.ns_invoice_docs
     SET collected = v_collected, status = v_status, updated_at = now()
   WHERE org_id = p_org AND id = v_invoice;

  -- the entry, in the same transaction: a payment whose entry is missing is a till that took
  -- money the ledger never heard about
  IF NOT EXISTS (SELECT 1 FROM public.ns_journal_entries WHERE id = v_entry) THEN
    INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref)
    VALUES (v_entry, p_org, NULLIF(p_payment->>'takenBy', '')::uuid,
            COALESCE((p_payment->>'date')::date, current_date),
            p_payment->>'note', 'payment', v_invoice);
    FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
    LOOP
      INSERT INTO public.ns_journal_lines (org_id, entry_id, "position", code, debit, credit)
      VALUES (p_org, v_entry, v_pos, v_line->>'code',
              COALESCE((v_line->>'debit')::numeric, 0), COALESCE((v_line->>'credit')::numeric, 0));
      v_pos := v_pos + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'collected', v_collected, 'total', v_total,
                            'outstanding', v_total - v_collected, 'status', v_status);
END;
$$;


--
-- Name: ns_payroll_run_upsert(jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payroll_run_upsert(p_run jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_id      text;
  v_line    jsonb;
  v_pos     integer := 0;
  v_sum     numeric := 0;
  v_lines   jsonb;
BEGIN
  -- the caller must belong to the company, in a role that runs payroll
  IF NOT EXISTS (
    SELECT 1 FROM ns_orgs_with_roles(ARRAY['owner', 'manager', 'accountant']) o
    WHERE o = p_org
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;

  v_id := COALESCE(NULLIF(p_run->>'id', ''), 'pay_' || replace(gen_random_uuid()::text, '-', ''));
  v_lines := COALESCE(p_run->'lines', '[]'::jsonb);

  -- the run table is keyed by id alone, so an upsert could otherwise land on a
  -- row that belongs to another company. Refuse rather than overwrite.
  IF EXISTS (SELECT 1 FROM ns_hr_payroll_runs r WHERE r.id = v_id AND r.org_id <> p_org) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'id_belongs_to_another_company');
  END IF;

  -- the total the header carries must be the total of its lines: a run that
  -- says one thing and pays another is the defect this function exists to stop
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_sum := v_sum + COALESCE((v_line->>'net')::numeric, 0);
  END LOOP;

  IF p_run ? 'total' AND (p_run->>'total') IS NOT NULL
     AND abs(COALESCE((p_run->>'total')::numeric, 0) - v_sum) > 0.01 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'total_mismatch',
                              'total', (p_run->>'total')::numeric, 'lines_total', v_sum);
  END IF;

  INSERT INTO ns_hr_payroll_runs
    (id, org_id, run_month, run_date, gross, total, advances, status,
     journal_account, paid_from, cancelled_at, cancelled_by, reversal_ref)
  VALUES
    (v_id, p_org, p_run->>'month', (p_run->>'date')::date,
     COALESCE((p_run->>'gross')::numeric, 0), v_sum,
     COALESCE((p_run->>'advances')::numeric, 0), COALESCE(p_run->>'status', 'paid'),
     p_run->>'journalAccount', p_run->>'paidFrom',
     NULLIF(p_run->>'cancelledAt', '')::timestamptz, p_run->>'cancelledBy', p_run->>'reversalRef')
  ON CONFLICT (id) DO UPDATE SET
    run_month = EXCLUDED.run_month,
    run_date = EXCLUDED.run_date,
    gross = EXCLUDED.gross,
    total = EXCLUDED.total,
    advances = EXCLUDED.advances,
    status = EXCLUDED.status,
    journal_account = EXCLUDED.journal_account,
    paid_from = EXCLUDED.paid_from,
    cancelled_at = EXCLUDED.cancelled_at,
    cancelled_by = EXCLUDED.cancelled_by,
    reversal_ref = EXCLUDED.reversal_ref,
    updated_at = now();

  -- the lines are replaced, not merged: a run's lines are what the run says now
  DELETE FROM ns_hr_payroll_lines WHERE org_id = p_org AND run_id = v_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_pos := v_pos + 1;
    INSERT INTO ns_hr_payroll_lines
      (id, org_id, run_id, employee_id, name, salary, allowances, deductions,
       gross, net, advance, unpaid, position)
    VALUES
      (v_id || '_' || v_pos, p_org, v_id, v_line->>'employeeId', COALESCE(v_line->>'name', ''),
       COALESCE((v_line->>'salary')::numeric, 0), COALESCE((v_line->>'allowances')::numeric, 0),
       COALESCE((v_line->>'deductions')::numeric, 0), COALESCE((v_line->>'gross')::numeric, 0),
       COALESCE((v_line->>'net')::numeric, 0), COALESCE((v_line->>'advance')::numeric, 0),
       COALESCE((v_line->>'unpaid')::numeric, 0), v_pos);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'lines', v_pos, 'total', v_sum);
END;
$$;


--
-- Name: ns_payroll_runs_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payroll_runs_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN PERFORM public.ns_hr_payroll_sync(NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;


--
-- Name: ns_payroll_runs_unsync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_payroll_runs_unsync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN DELETE FROM public.ns_hr_payroll_runs WHERE id = COALESCE(OLD.data->>'id', OLD.id); RETURN OLD; END; $$;


--
-- Name: ns_period_close(text, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_period_close(p_period text, p_user uuid, p_org text, p_name text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.ns_closed_periods (org_id, period, closed_at, closed_by, closed_by_name)
  VALUES (p_org, p_period, now(), p_user, p_name)
  ON CONFLICT (org_id, period) DO UPDATE
    SET closed_at = now(), closed_by = p_user, closed_by_name = p_name, reopened_at = NULL;
END;
$$;


--
-- Name: ns_period_is_closed(text, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_period_is_closed(p_org text, p_date date) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.ns_closed_periods
     WHERE org_id = p_org
       AND period = to_char(p_date, 'YYYY-MM')
       AND reopened_at IS NULL
  );
END
$$;


--
-- Name: ns_period_reopen(text, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_period_reopen(p_period text, p_user uuid, p_org text, p_name text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  UPDATE public.ns_closed_periods
     SET reopened_at = now(), reopened_by = p_user, reopened_by_name = p_name
   WHERE org_id = p_org AND period = p_period AND reopened_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'period % is not closed for company %', p_period, p_org USING ERRCODE = 'check_violation';
  END IF;
END;
$$;


--
-- Name: ns_pre_request(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_pre_request() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE claims jsonb;
BEGIN
  claims := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  -- the two variables a legacy app's policies expect, set for this transaction only
  PERFORM set_config('app.current_user_id', coalesce(claims->>'sub', ''), true);
  PERFORM set_config('app.is_admin', coalesce(claims->>'is_admin', 'false'), true);
END $$;


--
-- Name: ns_product_stock_apply(text, text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_product_stock_apply(p_org text, p_product text, p_branch text, p_qty numeric) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  -- p_qty is the quantity the branch should hold after this write, not a movement.
  -- A caller that holds a movement adds it to the current quantity first, which is
  -- what ns_apply_op does before it calls this; passing the movement itself would
  -- set the shelf to the size of the sale.
  IF p_qty IS NOT NULL AND p_qty < 0 THEN
    RAISE EXCEPTION 'stock cannot be set below zero: product % in branch % would become %', p_product, COALESCE(p_branch, 'main'), p_qty
      USING ERRCODE = '23514',
            HINT = 'Pass the resulting quantity (current + movement), not the movement.';
  END IF;
  INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
  VALUES (p_org, p_product, COALESCE(p_branch, 'main'), p_qty)
  ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
END;
$$;


--
-- Name: ns_product_upsert(jsonb, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_product_upsert(p_e jsonb, p_org text, p_branch text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_id text;
  v_branch text;
  v_qty numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ns_orgs_with_roles(ARRAY['owner', 'manager', 'warehouse', 'accountant']) o
    WHERE o = p_org
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;

  -- the catalogue is keyed by text, like the app's own ids: keep the id the app
  -- made, and mint one only when there is none
  v_id := COALESCE(NULLIF(p_e->>'id', ''), 'pro_' || replace(gen_random_uuid()::text, '-', ''));

  -- the same rule as the payroll run: a row that exists in another company is
  -- refused rather than overwritten
  IF EXISTS (SELECT 1 FROM ns_catalog_products p WHERE p.id = v_id AND p.org_id <> p_org) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'id_belongs_to_another_company');
  END IF;

  INSERT INTO ns_catalog_products
    (id, org_id, sku, name, category, unit, pack_unit, barcode, cost, price, min_stock, is_service)
  VALUES
    (v_id, p_org, p_e->>'sku', COALESCE(p_e->>'name', ''), p_e->>'category', p_e->>'unit',
     p_e->'packUnit', p_e->>'barcode',
     COALESCE((p_e->>'cost')::numeric, 0), COALESCE((p_e->>'price')::numeric, 0),
     COALESCE((p_e->>'minStock')::numeric, 0), COALESCE((p_e->>'isService')::boolean, false))
  ON CONFLICT (id) DO UPDATE SET
    sku = EXCLUDED.sku, name = EXCLUDED.name, category = EXCLUDED.category,
    unit = EXCLUDED.unit, pack_unit = EXCLUDED.pack_unit, barcode = EXCLUDED.barcode,
    cost = EXCLUDED.cost, price = EXCLUDED.price, min_stock = EXCLUDED.min_stock,
    is_service = EXCLUDED.is_service, updated_at = now();

  -- stock: the app sends a branch map when it knows one, or a single figure for
  -- the branch it is working in. Either way the rows are replaced, not merged, so
  -- a quantity removed from the app is removed here too.
  -- a quantity below zero is refused here for the same reason the stock function
  -- refuses it: this payload carries an absolute quantity, and no path in the app
  -- sells stock the company does not have
  IF p_e ? 'branchStock' AND jsonb_typeof(p_e->'branchStock') = 'object'
     AND EXISTS (SELECT 1 FROM jsonb_each_text(p_e->'branchStock') x
                  WHERE COALESCE(NULLIF(x.value, '')::numeric, 0) < 0) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'negative_stock',
                              'msg', 'لا يمكن أن يكون المخزون أقل من صفر');
  END IF;
  IF p_e ? 'stock' AND (p_e->>'stock') IS NOT NULL AND COALESCE((p_e->>'stock')::numeric, 0) < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'negative_stock',
                              'msg', 'لا يمكن أن يكون المخزون أقل من صفر');
  END IF;
  IF p_e ? 'branchStock' AND jsonb_typeof(p_e->'branchStock') = 'object' THEN
    DELETE FROM ns_product_stock
     WHERE org_id = p_org AND product_id = v_id
       AND branch_id NOT IN (SELECT jsonb_object_keys(p_e->'branchStock'));
    FOR v_branch IN SELECT jsonb_object_keys(p_e->'branchStock') LOOP
      v_qty := COALESCE((p_e->'branchStock'->>v_branch)::numeric, 0);
      INSERT INTO ns_product_stock (id, org_id, product_id, branch_id, qty)
      VALUES (gen_random_uuid(), p_org, v_id::text, v_branch, v_qty)
      ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
    END LOOP;
  ELSIF p_e ? 'stock' AND (p_e->>'stock') IS NOT NULL AND COALESCE(p_branch, '') <> '' THEN
    INSERT INTO ns_product_stock (id, org_id, product_id, branch_id, qty)
    VALUES (gen_random_uuid(), p_org, v_id::text, p_branch, COALESCE((p_e->>'stock')::numeric, 0))
    ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;


--
-- Name: ns_products_sync_catalog(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_products_sync_catalog() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_catalog_products (id, org_id, user_id, sku, name, category, unit, pack_unit, barcode, cost, price, min_stock, created_at, updated_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id,
          NULLIF(NEW.data->>'sku', ''), COALESCE(NEW.data->>'name', ''),
          NULLIF(NEW.data->>'category', ''), NULLIF(NEW.data->>'unit', ''), NULLIF(NEW.data->>'packUnit', ''),
          NULLIF(NEW.data->>'barcode', ''),
          COALESCE(NULLIF(NEW.data->>'cost', '')::numeric, 0),
          COALESCE(NULLIF(NEW.data->>'price', '')::numeric, 0),
          COALESCE(NULLIF(NEW.data->>'minStock', '')::numeric, 0),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()),
          now())
  ON CONFLICT (id) DO UPDATE SET
    sku = EXCLUDED.sku, name = EXCLUDED.name, category = EXCLUDED.category, unit = EXCLUDED.unit,
    pack_unit = EXCLUDED.pack_unit, barcode = EXCLUDED.barcode, cost = EXCLUDED.cost,
    price = EXCLUDED.price, min_stock = EXCLUDED.min_stock, updated_at = now();
  RETURN NEW;
END;
$$;


--
-- Name: ns_products_sync_stock(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_products_sync_stock() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE bs record;
BEGIN
  -- a row with no company is a legacy global product: it has no tenant to
  -- write stock rows for
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.data ? 'branchStock' THEN
    FOR bs IN SELECT * FROM jsonb_each_text(NEW.data->'branchStock') AS x(k, v) LOOP
      PERFORM public.ns_product_stock_apply(NEW.org_id, COALESCE(NEW.data->>'id', NEW.id), bs.k, COALESCE(NULLIF(bs.v, '')::numeric, 0));
    END LOOP;
  ELSE
    PERFORM public.ns_product_stock_apply(NEW.org_id, COALESCE(NEW.data->>'id', NEW.id), 'main', COALESCE(NULLIF(NEW.data->>'stock', '')::numeric, 0));
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ns_purchase_order_line_lock(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_order_line_lock() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_status text;
  v_order text;
BEGIN
  v_order := COALESCE(NEW.order_id, OLD.order_id);
  SELECT status INTO v_status FROM public.ns_purchase_order_docs WHERE id = v_order;
  IF v_status IS DISTINCT FROM 'received' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'order % is received: a line cannot be removed', v_order
      USING ERRCODE = 'check_violation', HINT = 'raise a purchase return or an adjustment entry instead';
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'order % is received: a line cannot be added', v_order
      USING ERRCODE = 'check_violation', HINT = 'raise a purchase return or an adjustment entry instead';
  END IF;

  IF NEW.qty IS DISTINCT FROM OLD.qty OR NEW.cost IS DISTINCT FROM OLD.cost OR NEW.base_qty IS DISTINCT FROM OLD.base_qty THEN
    RAISE EXCEPTION 'order % is received: a line quantity or price cannot change after it posted', v_order
      USING ERRCODE = 'check_violation', HINT = 'raise a purchase return or an adjustment entry instead';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: ns_purchase_order_receipt_status(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_order_receipt_status(p_org text, p_order text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN count(*) = 0 THEN 'ordered'
    WHEN bool_and(received_qty >= qty) THEN 'received'
    WHEN bool_or(received_qty > 0) THEN 'partially_received'
    ELSE 'ordered'
  END
  FROM public.ns_purchase_order_lines
  WHERE org_id = p_org AND order_id = p_order;
$$;


--
-- Name: ns_purchase_order_total_lock(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_order_total_lock() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF OLD.status = 'received' AND NEW.total IS DISTINCT FROM OLD.total THEN
    RAISE EXCEPTION 'order % is received: its total is fixed at %', OLD.id, OLD.total
      USING ERRCODE = 'check_violation',
            HINT = 'raise a purchase return or an adjustment entry instead of editing a received order';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ns_purchase_order_upsert(jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_order_upsert(p_order jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_id     text;
  v_line   jsonb;
  v_pos    integer := 0;
  v_sum    numeric := 0;
  v_items  jsonb;
  v_data   jsonb;
  v_status text;
BEGIN
  -- the caller must belong to the company, in a role that may buy
  IF NOT EXISTS (
    SELECT 1 FROM ns_orgs_with_roles(ARRAY['owner', 'manager', 'warehouse', 'accountant']) o
    WHERE o = p_org
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;

  v_id     := COALESCE(NULLIF(p_order->>'id', ''), 'po_' || replace(gen_random_uuid()::text, '-', ''));
  v_items  := COALESCE(p_order->'items', '[]'::jsonb);
  v_status := COALESCE(NULLIF(p_order->>'status', ''), 'draft');

  -- the order table is keyed by id alone, so an upsert could otherwise land on
  -- a row that belongs to another company. Refuse rather than overwrite.
  IF EXISTS (SELECT 1 FROM ns_purchase_orders r WHERE r.id = v_id AND r.org_id <> p_org) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'id_belongs_to_another_company');
  END IF;

  -- an order that says it has gone to the supplier, with nothing on it, is not
  -- an order: it is a row that will never receive anything
  IF jsonb_array_length(v_items) = 0 AND v_status IN ('ordered', 'received') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_lines', 'status', v_status);
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_pos := v_pos + 1;

    IF COALESCE((v_line->>'qty')::numeric, 0) <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_qty_not_positive', 'position', v_pos);
    END IF;

    IF COALESCE((v_line->>'cost')::numeric, 0) < 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_cost_negative', 'position', v_pos);
    END IF;

    -- every line's product must be this company's catalogue row: a line naming
    -- another company's product is a wrong total nobody can explain later
    IF NULLIF(v_line->>'productId', '') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM ns_catalog_products p
      WHERE p.id = v_line->>'productId' AND p.org_id = p_org
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unknown_product',
                                'position', v_pos, 'product_id', v_line->>'productId');
    END IF;

    v_sum := v_sum + round(COALESCE((v_line->>'qty')::numeric, 0)
                           * COALESCE((v_line->>'cost')::numeric, 0), 2);
  END LOOP;

  -- the total the header carries must be the total of its lines, to the piastre
  IF p_order ? 'total' AND NULLIF(p_order->>'total', '') IS NOT NULL
     AND abs(COALESCE((p_order->>'total')::numeric, 0) - v_sum) > 0.01 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'total_mismatch',
                              'total', (p_order->>'total')::numeric, 'lines_total', v_sum);
  END IF;

  -- the stored total is the one the lines add up to, never the one the caller
  -- sent: the header and the lines cannot disagree if only one of them is kept
  v_data := p_order || jsonb_build_object(
    'id', v_id, 'items', v_items, 'total', v_sum, 'status', v_status);

  INSERT INTO ns_purchase_orders (id, user_id, org_id, data)
  VALUES (v_id, auth.uid(), p_org, v_data)
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data,
    updated_at = now();

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'lines', v_pos,
                            'total', v_sum, 'status', v_status);
END;
$$;


--
-- Name: ns_purchase_orders_delete_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_orders_delete_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  DELETE FROM public.ns_purchase_order_docs
  WHERE id = COALESCE(OLD.data->>'id', OLD.id) AND org_id = OLD.org_id;
  RETURN OLD;
END;
$$;


--
-- Name: ns_purchase_orders_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_orders_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_purchase_order_docs (id, org_id, user_id, order_no, supplier_id, status, ordered_on, expected_on, total, notes, approved_by, created_at, updated_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id,
          NULLIF(NEW.data->>'number', ''), NULLIF(NEW.data->>'supplierId', ''), NULLIF(NEW.data->>'status', ''),
          NULLIF(NEW.data->>'date', '')::date, NULLIF(NEW.data->>'expectedDate', '')::date,
          COALESCE(NULLIF(NEW.data->>'total', '')::numeric, 0), NULLIF(NEW.data->>'notes', ''),
          NULLIF(NEW.data->>'approvedBy', ''),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    order_no = EXCLUDED.order_no, supplier_id = EXCLUDED.supplier_id, status = EXCLUDED.status,
    ordered_on = EXCLUDED.ordered_on, expected_on = EXCLUDED.expected_on, total = EXCLUDED.total,
    notes = EXCLUDED.notes, approved_by = EXCLUDED.approved_by, updated_at = now();

  DELETE FROM public.ns_purchase_order_lines WHERE order_id = COALESCE(NEW.data->>'id', NEW.id);
  INSERT INTO public.ns_purchase_order_lines (org_id, order_id, position, product_id, name, qty, cost, unit, factor, base_qty)
  SELECT NEW.org_id, COALESCE(NEW.data->>'id', NEW.id), (l.ord - 1), NULLIF(l.line->>'productId', ''),
         COALESCE(l.line->>'name', ''), COALESCE(NULLIF(l.line->>'qty', '')::numeric, 0),
         COALESCE(NULLIF(l.line->>'cost', '')::numeric, 0), NULLIF(l.line->>'unit', ''),
         NULLIF(l.line->>'factor', '')::numeric, NULLIF(l.line->>'baseQty', '')::numeric
  FROM jsonb_array_elements(COALESCE(NEW.data->'items', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord);
  RETURN NEW;
END;
$$;


--
-- Name: ns_purchase_receipt_save(jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_receipt_save(p_receipt jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_order text := p_receipt->>'orderId';
  v_id text := p_receipt->>'id';
  v_line jsonb;
  v_qty numeric;
  v_ordered numeric;
  v_received numeric;
  v_status text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text]) o
     WHERE o = p_org
  ) THEN
    RAISE EXCEPTION 'not a member of company % with rights to receive', p_org
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- already written: this is a retry, and it must not receive anything a second time
  IF EXISTS (SELECT 1 FROM public.ns_purchase_receipts WHERE org_id = p_org AND id = v_id) THEN
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'duplicate', true,
                              'status', public.ns_purchase_order_receipt_status(p_org, v_order));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.ns_purchase_order_docs WHERE org_id = p_org AND id = v_order) THEN
    RAISE EXCEPTION 'order % does not exist in company %', v_order, p_org
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  INSERT INTO public.ns_purchase_receipts (id, org_id, order_id, received_on, received_by, received_by_name, note)
  VALUES (v_id, p_org, v_order, COALESCE((p_receipt->>'date')::date, current_date),
          NULLIF(p_receipt->>'receivedBy', '')::uuid, p_receipt->>'receivedByName', p_receipt->>'note');

  FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_receipt->'lines', '[]'::jsonb))
  LOOP
    v_qty := COALESCE((v_line->>'qty')::numeric, 0);
    IF v_qty <= 0 THEN CONTINUE; END IF;

    SELECT qty, received_qty INTO v_ordered, v_received
      FROM public.ns_purchase_order_lines
     WHERE org_id = p_org AND order_id = v_order AND id = (v_line->>'orderLineId')::uuid
     FOR UPDATE;

    IF v_ordered IS NULL THEN
      RAISE EXCEPTION 'line % is not part of order %', v_line->>'orderLineId', v_order
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_received + v_qty > v_ordered THEN
      RAISE EXCEPTION 'receipt of % exceeds the % still outstanding on line %', v_qty, v_ordered - v_received, v_line->>'orderLineId'
        USING ERRCODE = 'check_violation', HINT = 'receive what arrived, not more than was ordered';
    END IF;

    INSERT INTO public.ns_purchase_receipt_lines (id, org_id, receipt_id, order_line_id, qty)
    VALUES (v_id || ':' || (v_line->>'orderLineId'), p_org, v_id, v_line->>'orderLineId', v_qty);

    UPDATE public.ns_purchase_order_lines
       SET received_qty = received_qty + v_qty
     WHERE org_id = p_org AND order_id = v_order AND id = (v_line->>'orderLineId')::uuid;
  END LOOP;

  v_status := public.ns_purchase_order_receipt_status(p_org, v_order);
  UPDATE public.ns_purchase_order_docs SET status = v_status
   WHERE org_id = p_org AND id = v_order AND status <> 'cancelled';

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'status', v_status);
END;
$$;


--
-- Name: ns_purchase_return_save(jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_purchase_return_save(p_return jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_order text := p_return->>'orderId';
  v_id text := p_return->>'id';
  v_line jsonb;
  v_qty numeric;
  v_ordered numeric;
  v_received numeric;
  v_status text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text]) o
     WHERE o = p_org
  ) THEN
    RAISE EXCEPTION 'not a member of company % with rights to return', p_org
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- already written: a retry must not take the stock out a second time
  IF EXISTS (SELECT 1 FROM public.ns_purchase_returns WHERE org_id = p_org AND id = v_id) THEN
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'duplicate', true,
                              'status', public.ns_purchase_order_receipt_status(p_org, v_order));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.ns_purchase_order_docs WHERE org_id = p_org AND id = v_order) THEN
    RAISE EXCEPTION 'order % does not exist in company %', v_order, p_org
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  INSERT INTO public.ns_purchase_returns (id, org_id, order_id, returned_on, returned_by, returned_by_name, note)
  VALUES (v_id, p_org, v_order, COALESCE((p_return->>'date')::date, current_date),
          NULLIF(p_return->>'returnedBy', '')::uuid, p_return->>'returnedByName', p_return->>'note');

  FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_return->'lines', '[]'::jsonb))
  LOOP
    v_qty := COALESCE((v_line->>'qty')::numeric, 0);
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'a return line has to be a quantity above zero' USING ERRCODE = 'check_violation';
    END IF;

    SELECT qty, received_qty INTO v_ordered, v_received
      FROM public.ns_purchase_order_lines
     WHERE org_id = p_org AND order_id = v_order AND id = (v_line->>'orderLineId')::uuid
     FOR UPDATE;

    IF v_ordered IS NULL THEN
      RAISE EXCEPTION 'line % is not part of order %', v_line->>'orderLineId', v_order
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_qty > v_received THEN
      RAISE EXCEPTION 'return of % exceeds the % actually received on line %', v_qty, v_received, v_line->>'orderLineId'
        USING ERRCODE = 'check_violation', HINT = 'a return gives back what arrived, not what was ordered';
    END IF;

    INSERT INTO public.ns_purchase_return_lines (id, org_id, return_id, order_line_id, qty)
    VALUES (v_id || ':' || (v_line->>'orderLineId'), p_org, v_id, (v_line->>'orderLineId')::uuid, v_qty);

    UPDATE public.ns_purchase_order_lines SET received_qty = received_qty - v_qty
     WHERE org_id = p_org AND order_id = v_order AND id = (v_line->>'orderLineId')::uuid;
  END LOOP;

  v_status := public.ns_purchase_order_receipt_status(p_org, v_order);
  UPDATE public.ns_purchase_order_docs SET status = v_status
   WHERE org_id = p_org AND id = v_order AND status <> 'cancelled';

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'status', v_status);
END;
$$;


--
-- Name: ns_quotation_create(text, text, jsonb, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_quotation_create(p_org text, p_customer text, p_items jsonb, p_service_request text DEFAULT NULL::text, p_vat numeric DEFAULT 14) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: ns_ref_delete_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_ref_delete_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  pair text;
  spec text;
  child text;
  col text;
  json_key text;
  n bigint;
  blockers text[] := '{}';
BEGIN
  FOREACH pair IN ARRAY TG_ARGV LOOP
    -- "child_table:column" for a typed column,
    -- "child_table:data.key" for a reference inside a JSONB row
    child := split_part(pair, ':', 1);
    spec := split_part(pair, ':', 2);
    IF child = '' OR spec = '' THEN
      CONTINUE;
    END IF;
    IF to_regclass('public.' || child) IS NULL THEN
      CONTINUE;
    END IF;

    IF spec LIKE 'data.%' THEN
      json_key := substr(spec, 6);
      EXECUTE format('SELECT count(*) FROM public.%I WHERE org_id = $1 AND data ->> %L = $2', child)
        INTO n USING OLD.org_id, json_key, OLD.id;
    ELSE
      col := spec;
      EXECUTE format('SELECT count(*) FROM public.%I WHERE org_id = $1 AND %I::text = $2', child, col)
        INTO n USING OLD.org_id, OLD.id;
    END IF;

    IF n > 0 THEN
      blockers := blockers || format('%s row(s) in %s', n, child);
    END IF;
  END LOOP;

  IF array_length(blockers, 1) > 0 THEN
    RAISE EXCEPTION 'cannot delete % % in %: % still point at it',
      TG_TABLE_NAME, OLD.id, OLD.org_id, array_to_string(blockers, ', ')
      USING ERRCODE = 'foreign_key_violation',
            HINT = 'Remove or re-point those rows first, or keep this row.';
  END IF;
  RETURN OLD;
END $_$;


--
-- Name: ns_repair_missing_branch(boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_repair_missing_branch(p_apply boolean DEFAULT false) RETURNS TABLE(org_id text, company text, branch_key text, stock_rows bigint, move_rows bigint, invoice_rows bigint, action text)
    LANGUAGE plpgsql
    AS $$
DECLARE
  r record;
  v_company text;
  v_owner uuid;
  v_other_branches int;
BEGIN
  FOR r IN
    SELECT x.org_id, x.branch_key
      FROM (
        SELECT s1.org_id, s1.branch_id AS branch_key FROM public.ns_product_stock s1 WHERE s1.branch_id IS NOT NULL
        UNION
        SELECT m1.org_id, m1.branch_id AS branch_key FROM public.ns_stock_movements m1 WHERE m1.branch_id IS NOT NULL
        UNION
        SELECT d1.org_id, d1.branch_id AS branch_key FROM public.ns_invoice_docs d1 WHERE d1.branch_id IS NOT NULL
      ) x
     WHERE NOT EXISTS (
             SELECT 1 FROM public.ns_op_branches b
              WHERE b.org_id = x.org_id AND b.id = x.branch_key)
     ORDER BY x.org_id, x.branch_key
  LOOP
    org_id := r.org_id;
    branch_key := r.branch_key;
    stock_rows := (SELECT count(*) FROM public.ns_product_stock s
                    WHERE s.org_id = r.org_id AND s.branch_id = r.branch_key);
    move_rows := (SELECT count(*) FROM public.ns_stock_movements m
                   WHERE m.org_id = r.org_id AND m.branch_id = r.branch_key);
    invoice_rows := (SELECT count(*) FROM public.ns_invoice_docs d
                      WHERE d.org_id = r.org_id AND d.branch_id = r.branch_key);
    company := NULL;
    SELECT o.name, o.owner_id INTO company, v_owner
      FROM public.ns_orgs o WHERE o.id = r.org_id;
    IF NOT FOUND THEN
      action := 'skipped: no company row';
      RAISE NOTICE 'repair: % % — skipped, no ns_orgs row', org_id, branch_key;
      RETURN NEXT;
      CONTINUE;
    END IF;
    v_other_branches := (SELECT count(*) FROM public.ns_op_branches b WHERE b.org_id = r.org_id);
    IF v_other_branches > 0 THEN
      action := 'skipped: company already has branches under other ids';
      RAISE NOTICE 'repair: % (%) % — skipped, company already has % branch row(s) under other ids',
        org_id, company, branch_key, v_other_branches;
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF p_apply THEN
      INSERT INTO public.ns_op_branches (id, org_id, user_id, name)
      VALUES (r.branch_key, r.org_id, v_owner, 'الفرع الرئيسي')
      ON CONFLICT (org_id, id) DO NOTHING;
      action := 'created';
      RAISE NOTICE 'repair: % (%) % — created, % stock rows, % movements, % invoices',
        org_id, company, branch_key, stock_rows, move_rows, invoice_rows;
    ELSE
      action := 'would create';
      RAISE NOTICE 'repair: % (%) % — would create, % stock rows, % movements, % invoices',
        org_id, company, branch_key, stock_rows, move_rows, invoice_rows;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;


--
-- Name: ns_return_cap_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_return_cap_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_line record;
  v_sold numeric;
  v_ret  numeric;
BEGIN
  IF NEW.kind NOT IN ('return', 'sale_return') THEN RETURN NEW; END IF;
  IF NEW.original_id IS NULL OR NEW.original_id = '' THEN RETURN NEW; END IF;
  IF COALESCE(NEW.status, '') = 'cancelled' THEN RETURN NEW; END IF;

  FOR v_line IN SELECT product_id, sum(qty) AS qty FROM public.ns_invoice_lines
                 WHERE invoice_id = NEW.id AND product_id IS NOT NULL
                 GROUP BY product_id LOOP

    SELECT COALESCE(sum(l.qty), 0) INTO v_sold
      FROM public.ns_invoice_lines l
     WHERE l.invoice_id = NEW.original_id AND l.product_id = v_line.product_id;

    SELECT COALESCE(sum(l.qty), 0) INTO v_ret
      FROM public.ns_invoice_lines l
      JOIN public.ns_invoice_docs d ON d.id = l.invoice_id
     WHERE d.original_id = NEW.original_id
       AND l.product_id = v_line.product_id
       AND COALESCE(d.status, '') <> 'cancelled';

    IF v_ret > v_sold THEN
      RAISE EXCEPTION 'المرتجع أكبر من الكمية المبيعة: المبيع % والمرتجع %', v_sold, v_ret
        USING ERRCODE = '23514',
              HINT = 'عدّل الكمية المرتجعة أو ارجع للفاتورة الأصلية.';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;


--
-- Name: ns_run_reminders(date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_run_reminders(p_today date DEFAULT CURRENT_DATE, p_org text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  r record;
  v_n int := 0;
  v_days int;
  v_kind text;
  v_title text;
  v_body text;
  v_caller uuid := auth.uid();
  v_scopes text[];
BEGIN
  IF v_caller IS NOT NULL THEN
    -- a person may only run the reminders for a company they belong to, and naming a company
    -- they do not belong to is refused rather than quietly ignored
    v_scopes := public.ns_my_orgs();
    IF v_scopes IS NULL OR array_length(v_scopes, 1) IS NULL THEN
      RAISE EXCEPTION 'not a member of any company' USING ERRCODE = '42501';
    END IF;
    IF p_org IS NOT NULL AND NOT (p_org = ANY(v_scopes)) THEN
      RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
    END IF;
  END IF;

  FOR r IN
    SELECT i.org_id, i.id, i.doc_no, i.total, p.name AS customer,
           COALESCE(i.due_date, i.doc_date + 14) AS due
    FROM public.ns_invoice_docs i
    LEFT JOIN public.ns_business_partners p
      ON p.org_id = i.org_id AND p.id = i.partner_id
    WHERE i.kind = 'sale'
      AND COALESCE(i.status,'') NOT IN ('paid','returned','cancelled')
      AND i.total > 0
      AND (i.total - i.collected) > 0
      -- the scheduler sees every company; a person sees their own, and only the one they named
      AND (v_caller IS NULL OR i.org_id = ANY(v_scopes))
      AND (p_org IS NULL OR i.org_id = p_org)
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
    v_body := COALESCE('«' || r.customer || '» ', '')
              || 'فاتورة ' || COALESCE(r.doc_no || ' ', '') || 'بمبلغ ' || to_char(r.total, 'FM999G999G999G999')
              || CASE WHEN v_kind = 'due_soon'
                      THEN ' مستحقة في ' || r.due::text
                      ELSE ' متأخرة ' || abs(v_days)::text || ' يوم' END;

    INSERT INTO public.ns_biz_notifications (org_id, owner_user_id, created_by_user_id, title, message, type, read)
    SELECT r.org_id, m.user_id, m.user_id, v_title, v_body, 'invoice_reminder', false
    FROM public.ns_members m
    WHERE m.org_id = r.org_id AND m.role IN ('owner','manager');
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'created', v_n, 'run_for', p_today, 'org', p_org);
END $$;


--
-- Name: ns_schema_version(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_schema_version() RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT '2026-12-12.1'::text $$;


--
-- Name: ns_share_approve(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_share_approve(p_token text, p_name text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.ns_share_links;
  v_recent int;
  v_cap constant int := 5;
BEGIN
  IF p_name IS NULL OR length(btrim(p_name)) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'name_required');
  END IF;
  SELECT * INTO v_row FROM public.ns_share_links
    WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
      AND revoked_at IS NULL AND expires_at > now();
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found'); END IF;

  -- how many times this link has been approved in the last hour, counted before writing
  SELECT count(*) INTO v_recent FROM public.ns_share_approvals
    WHERE link_id = v_row.id AND approved_at > now() - interval '1 hour';
  IF v_recent >= v_cap THEN
    RETURN jsonb_build_object('ok', false, 'code', 'too_many');
  END IF;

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


--
-- Name: ns_share_create(text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_share_create(p_doc_type text, p_doc_id text, p_days integer DEFAULT 30) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: ns_share_get(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_share_get(p_token text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: ns_share_peek(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_share_peek(p_token text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: ns_share_revoke(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_share_revoke(p_link_id text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: ns_share_snapshot(text, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_share_snapshot(p_doc_type text, p_doc jsonb, p_org text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  v_company text;
  v_customer text;
  v_items jsonb;
BEGIN
  SELECT name INTO v_company FROM public.ns_orgs WHERE id = p_org;
  SELECT name INTO v_customer FROM public.ns_business_partners WHERE id = p_doc->>'partnerId';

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


--
-- Name: ns_shift_close(text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_shift_close(p_shift_id text, p_counted_cash numeric DEFAULT NULL::numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_shift jsonb; v_org text; v_role text; v_open numeric; v_total numeric; v_count int; v_cash numeric;
BEGIN
  SELECT data, org_id INTO v_shift, v_org FROM public.ns_shifts WHERE id = p_shift_id FOR UPDATE;
  IF v_shift IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = v_org AND m.user_id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','cashier','accountant') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  IF COALESCE(v_shift->>'closedAt', '') <> '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'already_closed', 'closed_at', v_shift->>'closedAt',
                              'sales_total', (v_shift->>'salesTotal')::numeric);
  END IF;

  SELECT COALESCE(count(*), 0),
         COALESCE(SUM(total), 0),
         COALESCE(SUM(collected) FILTER (WHERE COALESCE(payment_method, 'cash') = 'cash'), 0)
    INTO v_count, v_total, v_cash
    FROM public.ns_invoice_docs
   WHERE shift_id = p_shift_id AND org_id = v_org AND COALESCE(status, '') <> 'cancelled';

  v_open := COALESCE((v_shift->>'openingCash')::numeric, 0);
  UPDATE public.ns_shifts
     SET data = data || jsonb_build_object(
           'closedAt', now(),
           'salesCount', v_count,
           'salesTotal', v_total,
           'expectedCash', v_open + v_cash,
           'countedCash', p_counted_cash,
           'diff', CASE WHEN p_counted_cash IS NULL THEN NULL ELSE p_counted_cash - (v_open + v_cash) END),
         updated_at = now()
   WHERE id = p_shift_id;

  RETURN jsonb_build_object('ok', true, 'sales_count', v_count, 'sales_total', v_total,
                            'cash', v_cash, 'expected_cash', v_open + v_cash,
                            'counted_cash', p_counted_cash,
                            'diff', CASE WHEN p_counted_cash IS NULL THEN NULL ELSE p_counted_cash - (v_open + v_cash) END);
END;
$$;


--
-- Name: ns_shift_totals(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_shift_totals(p_shift_id text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH d AS (
    SELECT * FROM public.ns_invoice_docs
    WHERE shift_id = p_shift_id AND org_id IN (SELECT public.ns_my_orgs())
      AND COALESCE(status, '') <> 'cancelled'
  )
  SELECT jsonb_build_object(
    'count', (SELECT count(*) FROM d),
    'total', COALESCE((SELECT SUM(total) FROM d), 0),
    'cash', COALESCE((SELECT SUM(collected) FROM d WHERE COALESCE(payment_method, 'cash') = 'cash'), 0)
  );
$$;


--
-- Name: ns_status_activity(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_status_activity() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_seq integer;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  -- a per-record sequence, so every transition gets its own row and a re-run is a no-op
  -- NEW.id is uuid on the ported tables and text on the Suite's own, so the reference
  -- is cast once here rather than assumed
  SELECT count(*) + 1 INTO v_seq
    FROM public.ns_aud_activity
   WHERE org_id = NEW.org_id AND ref = NEW.id::text AND kind = v_kind;

  INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, total, doc, doc_type)
  VALUES ('act_' || v_kind || '_' || NEW.id::text || '_' || v_seq, NEW.org_id, NULL, now(), NULL, v_kind, NEW.id::text,
          COALESCE(OLD.status, '—') || ' → ' || COALESCE(NEW.status, '—'),
          -- the amount is read through the row as json, because the tables this fires on
          -- do not all have a `total` column and a trigger that names one that is missing
          -- fails at the first project
          COALESCE((to_jsonb(NEW)->>'total')::numeric, 0), NEW.id::text, v_kind)
  ON CONFLICT (org_id, id) DO NOTHING;
  RETURN NEW;
END $$;


--
-- Name: ns_stock_history(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_stock_history(p_product_id text DEFAULT NULL::text, p_limit integer DEFAULT 200) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_stock_movements
               WHERE org_id IN (SELECT public.ns_my_orgs())
                 AND (p_product_id IS NULL OR product_id = p_product_id)),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'date', m.moved_on, 'productId', m.product_id,
               'branch', m.branch_id, 'qty', m.qty, 'type', m.move_type, 'ref', m.ref, 'name', m.name)
             ORDER BY m.moved_on DESC NULLS LAST, m.created_at DESC)
      FROM (SELECT * FROM public.ns_stock_movements
            WHERE org_id IN (SELECT public.ns_my_orgs())
              AND (p_product_id IS NULL OR product_id = p_product_id)
            ORDER BY moved_on DESC NULLS LAST, created_at DESC
            LIMIT greatest(p_limit, 1)) m), '[]'::jsonb)
  );
$$;


--
-- Name: ns_stock_moves_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_stock_moves_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_stock_movements (id, org_id, user_id, product_id, branch_id, qty, move_type, ref, moved_on, name, created_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id,
          NULLIF(NEW.data->>'productId', ''),
          COALESCE(NULLIF(NEW.data->>'branchId', ''), NULLIF(NEW.data->>'branch', ''), 'main'),
          COALESCE(NULLIF(NEW.data->>'qty', '')::numeric, NULLIF(NEW.data->>'delta', '')::numeric, 0),
          NULLIF(NEW.data->>'type', ''), NULLIF(NEW.data->>'ref', ''),
          NULLIF(NEW.data->>'date', '')::date, NULLIF(NEW.data->>'name', ''),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;


--
-- Name: ns_stock_totals(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_stock_totals() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'rows', (SELECT count(*) FROM public.ns_product_stock WHERE org_id IN (SELECT public.ns_my_orgs())),
    'qty', COALESCE((SELECT SUM(qty) FROM public.ns_product_stock WHERE org_id IN (SELECT public.ns_my_orgs())), 0),
    'by_branch', COALESCE((SELECT jsonb_object_agg(branch_id, qty) FROM (
        SELECT branch_id, SUM(qty) AS qty FROM public.ns_product_stock
        WHERE org_id IN (SELECT public.ns_my_orgs()) GROUP BY 1) b), '{}'::jsonb)
  );
$$;


--
-- Name: ns_touch(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_touch() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;


--
-- Name: ns_trial_balance(date, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_trial_balance(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH entries AS (
    SELECT e.id FROM public.ns_journal_entries e
    WHERE e.org_id IN (SELECT public.ns_my_orgs())
      AND (p_from IS NULL OR e.entry_date >= p_from)
      AND (p_to IS NULL OR e.entry_date <= p_to)
  ), lines AS (
    SELECT l.code, l.debit, l.credit
    FROM public.ns_journal_lines l
    WHERE l.entry_id IN (SELECT id FROM entries)
  ), per_acct AS (
    SELECT code, SUM(debit) AS debit, SUM(credit) AS credit FROM lines GROUP BY code
  )
  SELECT jsonb_build_object(
    'rows', COALESCE(jsonb_agg(jsonb_build_object(
      'code', code, 'debit', debit, 'credit', credit, 'balance', debit - credit) ORDER BY code), '[]'::jsonb),
    'debit', COALESCE(SUM(debit),0), 'credit', COALESCE(SUM(credit),0),
    'difference', COALESCE(SUM(debit) - SUM(credit), 0),
    'entries', (SELECT count(*) FROM entries)
  ) FROM per_acct;
$$;


--
-- Name: ns_typed_ref_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_typed_ref_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  pair text;
  col_name text;
  target text;
  v_ref text;
  found int;
BEGIN
  FOREACH pair IN ARRAY string_to_array(array_to_string(TG_ARGV, ','), ',') LOOP
    col_name := split_part(pair, ':', 1);
    target := split_part(pair, ':', 2);
    EXECUTE format('SELECT ($1).%I::text', col_name) INTO v_ref USING NEW;
    IF v_ref IS NULL OR v_ref = '' THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT 1 FROM public.%I WHERE id::text = $1 AND org_id = $2', target)
      INTO found USING v_ref, NEW.org_id;
    IF found IS NULL THEN
      RAISE EXCEPTION '%: %.% names % % which is not a row of this company',
        TG_NAME, TG_TABLE_NAME, col_name, target, v_ref
        USING ERRCODE = '23503',
              HINT = format('Create the %s row in this company first, or clear %s on this row.', target, col_name);
    END IF;
  END LOOP;
  RETURN NEW;
END $_$;


--
-- Name: ns_whoami(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ns_whoami() RETURNS jsonb
    LANGUAGE sql
    AS $$
  SELECT jsonb_build_object(
    'uid_from_claims', auth.uid(),
    'app_current_user_id', current_setting('app.current_user_id', true),
    'app_is_admin', current_setting('app.is_admin', true));
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: ns_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_accounts (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_accounts ALTER COLUMN id SET (pg_attver=2589966008);
ALTER TABLE ONLY public.ns_accounts ALTER COLUMN user_id SET (pg_attver=2589966008);
ALTER TABLE ONLY public.ns_accounts ALTER COLUMN org_id SET (pg_attver=2589966008);
ALTER TABLE ONLY public.ns_accounts ALTER COLUMN data SET (pg_attver=2589966008);
ALTER TABLE ONLY public.ns_accounts ALTER COLUMN created_at SET (pg_attver=2589966008);
ALTER TABLE ONLY public.ns_accounts ALTER COLUMN updated_at SET (pg_attver=2589966008);


--
-- Name: ns_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_activity (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid(),
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_activity ALTER COLUMN id SET (pg_attver=2589994320);
ALTER TABLE ONLY public.ns_activity ALTER COLUMN user_id SET (pg_attver=2589994320);
ALTER TABLE ONLY public.ns_activity ALTER COLUMN org_id SET (pg_attver=2589994320);
ALTER TABLE ONLY public.ns_activity ALTER COLUMN data SET (pg_attver=2589994320);
ALTER TABLE ONLY public.ns_activity ALTER COLUMN created_at SET (pg_attver=2589994320);
ALTER TABLE ONLY public.ns_activity ALTER COLUMN updated_at SET (pg_attver=2589994320);


--
-- Name: ns_advances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_advances (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_advances ALTER COLUMN id SET (pg_attver=2590010752);
ALTER TABLE ONLY public.ns_advances ALTER COLUMN user_id SET (pg_attver=2590010752);
ALTER TABLE ONLY public.ns_advances ALTER COLUMN org_id SET (pg_attver=2590010752);
ALTER TABLE ONLY public.ns_advances ALTER COLUMN data SET (pg_attver=2590010752);
ALTER TABLE ONLY public.ns_advances ALTER COLUMN created_at SET (pg_attver=2590010752);
ALTER TABLE ONLY public.ns_advances ALTER COLUMN updated_at SET (pg_attver=2590010752);


--
-- Name: ns_agent_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_agent_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid NOT NULL,
    owner_user_id uuid,
    agent_id text NOT NULL,
    agent_name text,
    "order" numeric,
    status text DEFAULT 'pending'::text,
    summary text,
    output text,
    error text,
    attempts numeric DEFAULT 0,
    depends_on jsonb DEFAULT '[]'::jsonb,
    started_date timestamp with time zone,
    completed_date timestamp with time zone,
    CONSTRAINT ns_agent_runs_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['pending'::text, 'queued'::text, 'running'::text, 'completed'::text, 'failed'::text, 'requires_input'::text, 'awaiting_review'::text]))))
);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN id SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN created_date SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN updated_date SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN created_by_user_id SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN org_id SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN project_id SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN owner_user_id SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN agent_id SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN agent_name SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN "order" SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN status SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN summary SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN output SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN error SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN attempts SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN depends_on SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN started_date SET (pg_attver=2590031544);
ALTER TABLE ONLY public.ns_agent_runs ALTER COLUMN completed_date SET (pg_attver=2590031544);

ALTER TABLE ONLY public.ns_agent_runs FORCE ROW LEVEL SECURITY;


--
-- Name: ns_ai_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_ai_usage (
    org_id text NOT NULL,
    day date DEFAULT CURRENT_DATE NOT NULL,
    calls integer DEFAULT 0 NOT NULL
);
ALTER TABLE ONLY public.ns_ai_usage ALTER COLUMN org_id SET (pg_attver=2590064280);
ALTER TABLE ONLY public.ns_ai_usage ALTER COLUMN day SET (pg_attver=2590064280);
ALTER TABLE ONLY public.ns_ai_usage ALTER COLUMN calls SET (pg_attver=2590064280);


--
-- Name: ns_analysis_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_analysis_runs (
    id text NOT NULL,
    org_id text NOT NULL,
    project_id text NOT NULL,
    created_by_user_id text,
    agent_id text NOT NULL,
    agent_name text NOT NULL,
    "order" integer NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    depends_on text[] DEFAULT '{}'::text[] NOT NULL,
    summary text,
    output text,
    error text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ns_analysis_runs_order_check CHECK ((("order" >= 1) AND ("order" <= 20))),
    CONSTRAINT ns_analysis_runs_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'queued'::text, 'running'::text, 'completed'::text, 'failed'::text])))
);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN id SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN org_id SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN project_id SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN created_by_user_id SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN agent_id SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN agent_name SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN "order" SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN status SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN attempts SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN depends_on SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN summary SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN output SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN error SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN started_at SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN completed_at SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN created_at SET (pg_attver=2590084024);
ALTER TABLE ONLY public.ns_analysis_runs ALTER COLUMN updated_at SET (pg_attver=2590084024);

ALTER TABLE ONLY public.ns_analysis_runs FORCE ROW LEVEL SECURITY;


--
-- Name: ns_approval_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_approval_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid,
    workflow_id uuid,
    workflow_run_id uuid,
    step_id uuid,
    agent_run_id uuid,
    source_type text DEFAULT 'workflow'::text,
    requested_by_user_id uuid,
    action_type text NOT NULL,
    target_system text,
    payload text NOT NULL,
    payload_hash text NOT NULL,
    reason text,
    risk text DEFAULT 'medium'::text,
    status text DEFAULT 'pending'::text,
    expires_at timestamp with time zone,
    decided_by_user_id uuid,
    decided_by_name text,
    decided_at timestamp with time zone,
    decision_note text,
    executed_at timestamp with time zone,
    execution_result text,
    CONSTRAINT ns_approval_requests_action_type_enum CHECK (((action_type IS NULL) OR (action_type = ANY (ARRAY['send_email'::text, 'call_api'::text, 'send_webhook'::text, 'update_record'::text, 'create_task'::text, 'delete_record'::text, 'bulk_message'::text, 'permissions'::text, 'manual_review'::text])))),
    CONSTRAINT ns_approval_requests_risk_enum CHECK (((risk IS NULL) OR (risk = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'critical'::text])))),
    CONSTRAINT ns_approval_requests_source_type_enum CHECK (((source_type IS NULL) OR (source_type = ANY (ARRAY['workflow'::text, 'agent'::text, 'manual'::text])))),
    CONSTRAINT ns_approval_requests_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'changes_requested'::text, 'expired'::text, 'executed'::text, 'failed'::text]))))
);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN created_date SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN updated_date SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN created_by_user_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN org_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN project_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN workflow_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN workflow_run_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN step_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN agent_run_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN source_type SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN requested_by_user_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN action_type SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN target_system SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN payload SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN payload_hash SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN reason SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN risk SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN status SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN expires_at SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN decided_by_user_id SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN decided_by_name SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN decided_at SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN decision_note SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN executed_at SET (pg_attver=2590112784);
ALTER TABLE ONLY public.ns_approval_requests ALTER COLUMN execution_result SET (pg_attver=2590112784);

ALTER TABLE ONLY public.ns_approval_requests FORCE ROW LEVEL SECURITY;


--
-- Name: ns_attendance; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_attendance (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_attendance ALTER COLUMN id SET (pg_attver=2590151944);
ALTER TABLE ONLY public.ns_attendance ALTER COLUMN user_id SET (pg_attver=2590151944);
ALTER TABLE ONLY public.ns_attendance ALTER COLUMN org_id SET (pg_attver=2590151944);
ALTER TABLE ONLY public.ns_attendance ALTER COLUMN data SET (pg_attver=2590151944);
ALTER TABLE ONLY public.ns_attendance ALTER COLUMN created_at SET (pg_attver=2590151944);
ALTER TABLE ONLY public.ns_attendance ALTER COLUMN updated_at SET (pg_attver=2590151944);


--
-- Name: ns_aud_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_aud_activity (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    at timestamp with time zone,
    actor text,
    kind text,
    ref text,
    text text,
    month text,
    total numeric(14,2),
    doc text,
    doc_type text,
    revision integer,
    client_ip text,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN id SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN org_id SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN user_id SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN at SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN actor SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN kind SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN ref SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN text SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN month SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN total SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN doc SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN doc_type SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN revision SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN client_ip SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN user_agent SET (pg_attver=2590172704);
ALTER TABLE ONLY public.ns_aud_activity ALTER COLUMN created_at SET (pg_attver=2590172704);

ALTER TABLE ONLY public.ns_aud_activity FORCE ROW LEVEL SECURITY;


--
-- Name: ns_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_backups (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    size bigint
);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN id SET (pg_attver=2590192800);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN user_id SET (pg_attver=2590192800);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN org_id SET (pg_attver=2590192800);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN data SET (pg_attver=2590192800);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN created_at SET (pg_attver=2590192800);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN updated_at SET (pg_attver=2590192800);
ALTER TABLE ONLY public.ns_backups ALTER COLUMN size SET (pg_attver=2590192800);


--
-- Name: ns_billing_invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_billing_invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    project_id uuid NOT NULL,
    project_name text,
    quotation_id uuid,
    owner_user_id uuid,
    owner_name text,
    reference text,
    amount numeric NOT NULL,
    monthly_amount numeric,
    currency text DEFAULT 'EGP'::text,
    status text DEFAULT 'unpaid'::text,
    due_date timestamp with time zone,
    paid_date timestamp with time zone,
    note text,
    subtotal numeric,
    tax_rate numeric,
    tax_amount numeric,
    org_id text NOT NULL,
    CONSTRAINT ns_invoices_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['unpaid'::text, 'paid'::text, 'void'::text]))))
);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN id SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN created_date SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN updated_date SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN created_by_user_id SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN project_id SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN project_name SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN quotation_id SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN owner_user_id SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN owner_name SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN reference SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN amount SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN monthly_amount SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN currency SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN status SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN due_date SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN paid_date SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN note SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN subtotal SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN tax_rate SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN tax_amount SET (pg_attver=2590209616);
ALTER TABLE ONLY public.ns_billing_invoices ALTER COLUMN org_id SET (pg_attver=2590209616);

ALTER TABLE ONLY public.ns_billing_invoices FORCE ROW LEVEL SECURITY;


--
-- Name: ns_biz_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_biz_notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    owner_user_id uuid DEFAULT auth.uid() NOT NULL,
    title text NOT NULL,
    message text,
    type text,
    link text,
    read boolean DEFAULT false,
    org_id text NOT NULL
);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN id SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN created_date SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN updated_date SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN created_by_user_id SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN owner_user_id SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN title SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN message SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN type SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN link SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN read SET (pg_attver=2590252376);
ALTER TABLE ONLY public.ns_biz_notifications ALTER COLUMN org_id SET (pg_attver=2590252376);

ALTER TABLE ONLY public.ns_biz_notifications FORCE ROW LEVEL SECURITY;


--
-- Name: ns_biz_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_biz_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid,
    title text NOT NULL,
    description text,
    status text DEFAULT 'todo'::text,
    priority text DEFAULT 'medium'::text,
    assignee_user_id uuid,
    assignee_name text,
    due_date date,
    source text DEFAULT 'manual'::text,
    workflow_run_id uuid,
    completed_date timestamp with time zone,
    CONSTRAINT ns_tasks_priority_enum CHECK (((priority IS NULL) OR (priority = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])))),
    CONSTRAINT ns_tasks_source_enum CHECK (((source IS NULL) OR (source = ANY (ARRAY['manual'::text, 'workflow'::text, 'agent'::text])))),
    CONSTRAINT ns_tasks_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['todo'::text, 'in_progress'::text, 'blocked'::text, 'done'::text]))))
);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN id SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN created_date SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN updated_date SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN created_by_user_id SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN org_id SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN project_id SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN title SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN description SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN status SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN priority SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN assignee_user_id SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN assignee_name SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN due_date SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN source SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN workflow_run_id SET (pg_attver=2590272928);
ALTER TABLE ONLY public.ns_biz_tasks ALTER COLUMN completed_date SET (pg_attver=2590272928);

ALTER TABLE ONLY public.ns_biz_tasks FORCE ROW LEVEL SECURITY;


--
-- Name: ns_blueprints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_blueprints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid NOT NULL,
    owner_user_id uuid,
    title text NOT NULL,
    language text DEFAULT 'ar'::text,
    version numeric DEFAULT 1,
    status text DEFAULT 'draft'::text,
    executive_summary text,
    confidence text,
    limitations text,
    assumptions jsonb DEFAULT '[]'::jsonb,
    sections jsonb DEFAULT '[]'::jsonb,
    financial_scenarios jsonb DEFAULT '[]'::jsonb,
    roadmap jsonb DEFAULT '[]'::jsonb,
    recommended_services jsonb DEFAULT '[]'::jsonb,
    sources jsonb DEFAULT '[]'::jsonb,
    review_note text,
    approved_date timestamp with time zone,
    reviewed_by text,
    reviewed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT ns_blueprints_confidence_enum CHECK (((confidence IS NULL) OR (confidence = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])))),
    CONSTRAINT ns_blueprints_language_enum CHECK (((language IS NULL) OR (language = ANY (ARRAY['ar'::text, 'en'::text])))),
    CONSTRAINT ns_blueprints_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['draft'::text, 'in_review'::text, 'approved'::text, 'rejected'::text]))))
);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN id SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN created_date SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN updated_date SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN created_by_user_id SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN org_id SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN project_id SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN owner_user_id SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN title SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN language SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN version SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN status SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN executive_summary SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN confidence SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN limitations SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN assumptions SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN sections SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN financial_scenarios SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN roadmap SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN recommended_services SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN sources SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN review_note SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN approved_date SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN reviewed_by SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN reviewed_at SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN created_at SET (pg_attver=2590305496);
ALTER TABLE ONLY public.ns_blueprints ALTER COLUMN updated_at SET (pg_attver=2590305496);

ALTER TABLE ONLY public.ns_blueprints FORCE ROW LEVEL SECURITY;


--
-- Name: ns_branches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_branches (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_branches ALTER COLUMN id SET (pg_attver=2590349592);
ALTER TABLE ONLY public.ns_branches ALTER COLUMN user_id SET (pg_attver=2590349592);
ALTER TABLE ONLY public.ns_branches ALTER COLUMN org_id SET (pg_attver=2590349592);
ALTER TABLE ONLY public.ns_branches ALTER COLUMN data SET (pg_attver=2590349592);
ALTER TABLE ONLY public.ns_branches ALTER COLUMN created_at SET (pg_attver=2590349592);
ALTER TABLE ONLY public.ns_branches ALTER COLUMN updated_at SET (pg_attver=2590349592);


--
-- Name: ns_business_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_business_goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    title text NOT NULL,
    description text,
    category text DEFAULT 'growth'::text,
    target_value numeric,
    current_value numeric DEFAULT 0,
    unit text,
    deadline date,
    priority text DEFAULT 'medium'::text,
    status text DEFAULT 'active'::text,
    owner_name text,
    CONSTRAINT ns_business_goals_category_enum CHECK (((category IS NULL) OR (category = ANY (ARRAY['revenue'::text, 'efficiency'::text, 'growth'::text, 'customer'::text, 'operations'::text, 'other'::text])))),
    CONSTRAINT ns_business_goals_priority_enum CHECK (((priority IS NULL) OR (priority = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])))),
    CONSTRAINT ns_business_goals_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['active'::text, 'achieved'::text, 'paused'::text, 'missed'::text]))))
);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN id SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN created_date SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN updated_date SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN created_by_user_id SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN org_id SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN title SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN description SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN category SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN target_value SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN current_value SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN unit SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN deadline SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN priority SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN status SET (pg_attver=2590366392);
ALTER TABLE ONLY public.ns_business_goals ALTER COLUMN owner_name SET (pg_attver=2590366392);

ALTER TABLE ONLY public.ns_business_goals FORCE ROW LEVEL SECURITY;


--
-- Name: ns_business_partners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_business_partners (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    name text DEFAULT ''::text NOT NULL,
    type text,
    phone text,
    email text,
    address text,
    payment_terms integer,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN id SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN org_id SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN user_id SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN name SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN type SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN phone SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN email SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN address SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN payment_terms SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN notes SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN created_at SET (pg_attver=2590397960);
ALTER TABLE ONLY public.ns_business_partners ALTER COLUMN updated_at SET (pg_attver=2590397960);

ALTER TABLE ONLY public.ns_business_partners FORCE ROW LEVEL SECURITY;


--
-- Name: ns_business_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_business_profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    description text,
    target_market text,
    business_model text,
    key_products text,
    channels text,
    processes text,
    website text,
    employees numeric,
    notes text,
    updated_by_name text
);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN id SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN created_date SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN updated_date SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN created_by_user_id SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN org_id SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN description SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN target_market SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN business_model SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN key_products SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN channels SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN processes SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN website SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN employees SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN notes SET (pg_attver=2590417296);
ALTER TABLE ONLY public.ns_business_profiles ALTER COLUMN updated_by_name SET (pg_attver=2590417296);

ALTER TABLE ONLY public.ns_business_profiles FORCE ROW LEVEL SECURITY;


--
-- Name: ns_catalog_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_catalog_products (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    sku text,
    name text DEFAULT ''::text NOT NULL,
    category text,
    unit text,
    pack_unit text,
    barcode text,
    cost numeric(14,2) DEFAULT 0 NOT NULL,
    price numeric(14,2) DEFAULT 0 NOT NULL,
    min_stock numeric(14,3) DEFAULT 0 NOT NULL,
    is_service boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN id SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN org_id SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN user_id SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN sku SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN name SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN category SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN unit SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN pack_unit SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN barcode SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN cost SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN price SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN min_stock SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN is_service SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN created_at SET (pg_attver=2590441968);
ALTER TABLE ONLY public.ns_catalog_products ALTER COLUMN updated_at SET (pg_attver=2590441968);

ALTER TABLE ONLY public.ns_catalog_products FORCE ROW LEVEL SECURITY;


--
-- Name: ns_closed_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_closed_periods (
    org_id text NOT NULL,
    period text NOT NULL,
    closed_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_by uuid,
    closed_by_name text,
    reopened_at timestamp with time zone,
    reopened_by uuid,
    reopened_by_name text,
    CONSTRAINT ns_closed_periods_period_shape CHECK ((period ~ '^[0-9]{4}-[0-9]{2}$'::text))
);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN org_id SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN period SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN closed_at SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN closed_by SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN closed_by_name SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN reopened_at SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN reopened_by SET (pg_attver=2590467056);
ALTER TABLE ONLY public.ns_closed_periods ALTER COLUMN reopened_by_name SET (pg_attver=2590467056);


--
-- Name: ns_co_company_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_co_company_settings (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    po_approval_limit numeric(14,2),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_co_company_settings ALTER COLUMN id SET (pg_attver=2590484552);
ALTER TABLE ONLY public.ns_co_company_settings ALTER COLUMN org_id SET (pg_attver=2590484552);
ALTER TABLE ONLY public.ns_co_company_settings ALTER COLUMN user_id SET (pg_attver=2590484552);
ALTER TABLE ONLY public.ns_co_company_settings ALTER COLUMN po_approval_limit SET (pg_attver=2590484552);
ALTER TABLE ONLY public.ns_co_company_settings ALTER COLUMN created_at SET (pg_attver=2590484552);
ALTER TABLE ONLY public.ns_co_company_settings ALTER COLUMN updated_at SET (pg_attver=2590484552);

ALTER TABLE ONLY public.ns_co_company_settings FORCE ROW LEVEL SECURITY;


--
-- Name: ns_company_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_company_settings (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_company_settings ALTER COLUMN id SET (pg_attver=2590499968);
ALTER TABLE ONLY public.ns_company_settings ALTER COLUMN user_id SET (pg_attver=2590499968);
ALTER TABLE ONLY public.ns_company_settings ALTER COLUMN org_id SET (pg_attver=2590499968);
ALTER TABLE ONLY public.ns_company_settings ALTER COLUMN data SET (pg_attver=2590499968);
ALTER TABLE ONLY public.ns_company_settings ALTER COLUMN created_at SET (pg_attver=2590499968);
ALTER TABLE ONLY public.ns_company_settings ALTER COLUMN updated_at SET (pg_attver=2590499968);


--
-- Name: ns_crm_leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_crm_leads (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    name text DEFAULT ''::text NOT NULL,
    company text,
    phone text,
    stage text,
    value numeric(14,2) DEFAULT 0 NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN id SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN org_id SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN user_id SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN name SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN company SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN phone SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN stage SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN value SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN notes SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN created_at SET (pg_attver=2590517336);
ALTER TABLE ONLY public.ns_crm_leads ALTER COLUMN updated_at SET (pg_attver=2590517336);

ALTER TABLE ONLY public.ns_crm_leads FORCE ROW LEVEL SECURITY;


--
-- Name: ns_employees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_employees (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_employees ALTER COLUMN id SET (pg_attver=2590544056);
ALTER TABLE ONLY public.ns_employees ALTER COLUMN user_id SET (pg_attver=2590544056);
ALTER TABLE ONLY public.ns_employees ALTER COLUMN org_id SET (pg_attver=2590544056);
ALTER TABLE ONLY public.ns_employees ALTER COLUMN data SET (pg_attver=2590544056);
ALTER TABLE ONLY public.ns_employees ALTER COLUMN created_at SET (pg_attver=2590544056);
ALTER TABLE ONLY public.ns_employees ALTER COLUMN updated_at SET (pg_attver=2590544056);


--
-- Name: ns_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_files (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    key text NOT NULL,
    filename text NOT NULL,
    mime text,
    size bigint NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT ns_files_size_check CHECK (((size > 0) AND (size <= 10485760)))
);
ALTER TABLE ONLY public.ns_files ALTER COLUMN id SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN org_id SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN user_id SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN key SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN filename SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN mime SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN size SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN data SET (pg_attver=2590560600);
ALTER TABLE ONLY public.ns_files ALTER COLUMN created_at SET (pg_attver=2590560600);


--
-- Name: ns_hr_advances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_hr_advances (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    employee_id text,
    amount numeric(14,2) DEFAULT 0 NOT NULL,
    remaining numeric(14,2) DEFAULT 0 NOT NULL,
    issued_on date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN id SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN org_id SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN user_id SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN employee_id SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN amount SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN remaining SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN issued_on SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN created_at SET (pg_attver=2590580896);
ALTER TABLE ONLY public.ns_hr_advances ALTER COLUMN updated_at SET (pg_attver=2590580896);

ALTER TABLE ONLY public.ns_hr_advances FORCE ROW LEVEL SECURITY;


--
-- Name: ns_hr_employees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_hr_employees (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    name text DEFAULT ''::text NOT NULL,
    role text,
    department text,
    phone text,
    salary numeric(14,2) DEFAULT 0 NOT NULL,
    allowances numeric(14,2) DEFAULT 0 NOT NULL,
    deductions numeric(14,2) DEFAULT 0 NOT NULL,
    leave_balance numeric(6,2),
    hired_at date,
    salary_history jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN id SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN org_id SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN user_id SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN name SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN role SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN department SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN phone SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN salary SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN allowances SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN deductions SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN leave_balance SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN hired_at SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN salary_history SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN created_at SET (pg_attver=2590617712);
ALTER TABLE ONLY public.ns_hr_employees ALTER COLUMN updated_at SET (pg_attver=2590617712);

ALTER TABLE ONLY public.ns_hr_employees FORCE ROW LEVEL SECURITY;


--
-- Name: ns_hr_leaves; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_hr_leaves (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    employee_id text,
    leave_type text,
    from_date date,
    to_date date,
    days numeric(6,2) DEFAULT 0 NOT NULL,
    status text,
    requested_at timestamp with time zone,
    approved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN id SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN org_id SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN user_id SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN employee_id SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN leave_type SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN from_date SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN to_date SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN days SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN status SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN requested_at SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN approved_at SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN created_at SET (pg_attver=2590657608);
ALTER TABLE ONLY public.ns_hr_leaves ALTER COLUMN updated_at SET (pg_attver=2590657608);

ALTER TABLE ONLY public.ns_hr_leaves FORCE ROW LEVEL SECURITY;


--
-- Name: ns_hr_payroll_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_hr_payroll_lines (
    id text NOT NULL,
    run_id text NOT NULL,
    org_id text NOT NULL,
    employee_id text,
    name text,
    salary numeric(14,2),
    allowances numeric(14,2),
    deductions numeric(14,2),
    gross numeric(14,2),
    net numeric(14,2) DEFAULT 0 NOT NULL,
    advance numeric(14,2),
    unpaid numeric(14,2),
    "position" integer DEFAULT 0 NOT NULL
);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN id SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN run_id SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN org_id SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN employee_id SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN name SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN salary SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN allowances SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN deductions SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN gross SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN net SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN advance SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN unpaid SET (pg_attver=2590678920);
ALTER TABLE ONLY public.ns_hr_payroll_lines ALTER COLUMN "position" SET (pg_attver=2590678920);

ALTER TABLE ONLY public.ns_hr_payroll_lines FORCE ROW LEVEL SECURITY;


--
-- Name: ns_hr_payroll_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_hr_payroll_runs (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    run_month text,
    run_date date,
    gross numeric(14,2),
    total numeric(14,2) DEFAULT 0 NOT NULL,
    advances numeric(14,2),
    status text,
    journal_account text,
    paid_from text,
    cancelled_at timestamp with time zone,
    cancelled_by text,
    reversal_ref text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN id SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN org_id SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN user_id SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN run_month SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN run_date SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN gross SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN total SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN advances SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN status SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN journal_account SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN paid_from SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN cancelled_at SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN cancelled_by SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN reversal_ref SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN created_at SET (pg_attver=2590699536);
ALTER TABLE ONLY public.ns_hr_payroll_runs ALTER COLUMN updated_at SET (pg_attver=2590699536);

ALTER TABLE ONLY public.ns_hr_payroll_runs FORCE ROW LEVEL SECURITY;


--
-- Name: ns_integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_integrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    provider text NOT NULL,
    name text,
    status text DEFAULT 'disconnected'::text,
    auth_type text DEFAULT 'api_key'::text,
    config text,
    credentials text,
    events jsonb DEFAULT '[]'::jsonb,
    actions jsonb DEFAULT '[]'::jsonb,
    last_tested_at timestamp with time zone,
    last_test_ok boolean DEFAULT false,
    last_test_message text,
    last_error text,
    last_synced_at timestamp with time zone,
    CONSTRAINT ns_integrations_auth_type_enum CHECK (((auth_type IS NULL) OR (auth_type = ANY (ARRAY['api_key'::text, 'oauth2'::text, 'basic'::text, 'webhook'::text])))),
    CONSTRAINT ns_integrations_provider_enum CHECK (((provider IS NULL) OR (provider = ANY (ARRAY['shopify'::text, 'woocommerce'::text, 'google_sheets'::text, 'whatsapp'::text, 'email'::text, 'custom_api'::text])))),
    CONSTRAINT ns_integrations_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['disconnected'::text, 'connected'::text, 'error'::text]))))
);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN id SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN created_date SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN updated_date SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN created_by_user_id SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN org_id SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN provider SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN name SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN status SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN auth_type SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN config SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN credentials SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN events SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN actions SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN last_tested_at SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN last_test_ok SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN last_test_message SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN last_error SET (pg_attver=2590721536);
ALTER TABLE ONLY public.ns_integrations ALTER COLUMN last_synced_at SET (pg_attver=2590721536);

ALTER TABLE ONLY public.ns_integrations FORCE ROW LEVEL SECURITY;


--
-- Name: ns_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_invites (
    id text NOT NULL,
    org_id text NOT NULL,
    code text NOT NULL,
    role text NOT NULL,
    used boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN id SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN org_id SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN code SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN role SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN used SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN expires_at SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN created_at SET (pg_attver=2590756392);
ALTER TABLE ONLY public.ns_invites ALTER COLUMN updated_at SET (pg_attver=2590756392);


--
-- Name: ns_invoice_docs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_invoice_docs (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    kind text NOT NULL,
    partner_id text,
    branch_id text,
    doc_date date,
    due_date date,
    subtotal numeric(14,2) DEFAULT 0 NOT NULL,
    vat numeric(14,2) DEFAULT 0 NOT NULL,
    total numeric(14,2) DEFAULT 0 NOT NULL,
    collected numeric(14,2) DEFAULT 0 NOT NULL,
    status text,
    note text,
    payment_method text,
    shift_id text,
    work_order_id text,
    secret text,
    etax jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cancelled_at timestamp with time zone,
    cancel_reason text,
    doc_no text,
    original_id text,
    CONSTRAINT ns_invoice_docs_kind_check CHECK ((kind = ANY (ARRAY['sale'::text, 'purchase'::text, 'sale_return'::text, 'return'::text])))
);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN org_id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN user_id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN kind SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN partner_id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN branch_id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN doc_date SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN due_date SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN subtotal SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN vat SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN total SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN collected SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN status SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN note SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN payment_method SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN shift_id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN work_order_id SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN secret SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN etax SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN created_at SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN updated_at SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN cancelled_at SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN cancel_reason SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN doc_no SET (pg_attver=2590773744);
ALTER TABLE ONLY public.ns_invoice_docs ALTER COLUMN original_id SET (pg_attver=2590773744);

ALTER TABLE ONLY public.ns_invoice_docs FORCE ROW LEVEL SECURITY;


--
-- Name: ns_invoice_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_invoice_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id text NOT NULL,
    invoice_id text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    product_id text,
    name text DEFAULT ''::text NOT NULL,
    qty numeric(14,3) DEFAULT 0 NOT NULL,
    price numeric(14,2) DEFAULT 0 NOT NULL,
    unit text,
    factor numeric(14,3),
    base_qty numeric(14,3),
    cost numeric(14,2),
    line_total numeric(14,2) GENERATED ALWAYS AS (round((qty * price), 2)) STORED,
    labor boolean
);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN id SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN org_id SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN invoice_id SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN "position" SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN product_id SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN name SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN qty SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN price SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN unit SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN factor SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN base_qty SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN cost SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN line_total SET (pg_attver=2590806864);
ALTER TABLE ONLY public.ns_invoice_lines ALTER COLUMN labor SET (pg_attver=2590806864);

ALTER TABLE ONLY public.ns_invoice_lines FORCE ROW LEVEL SECURITY;


--
-- Name: ns_invoice_reminders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_invoice_reminders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    invoice_id text NOT NULL,
    to_phone text,
    body text NOT NULL,
    status text,
    days_overdue numeric,
    sent_by_user_id uuid,
    sent_by_name text,
    automatic boolean,
    CONSTRAINT ns_invoice_reminders_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['sent'::text, 'queued'::text, 'failed'::text]))))
);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN id SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN created_date SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN updated_date SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN created_by_user_id SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN org_id SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN invoice_id SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN to_phone SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN body SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN status SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN days_overdue SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN sent_by_user_id SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN sent_by_name SET (pg_attver=2590831672);
ALTER TABLE ONLY public.ns_invoice_reminders ALTER COLUMN automatic SET (pg_attver=2590831672);

ALTER TABLE ONLY public.ns_invoice_reminders FORCE ROW LEVEL SECURITY;


--
-- Name: ns_invoice_series; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_invoice_series (
    org_id text NOT NULL,
    kind text NOT NULL,
    year integer NOT NULL,
    last integer DEFAULT 0 NOT NULL
);
ALTER TABLE ONLY public.ns_invoice_series ALTER COLUMN org_id SET (pg_attver=2590853896);
ALTER TABLE ONLY public.ns_invoice_series ALTER COLUMN kind SET (pg_attver=2590853896);
ALTER TABLE ONLY public.ns_invoice_series ALTER COLUMN year SET (pg_attver=2590853896);
ALTER TABLE ONLY public.ns_invoice_series ALTER COLUMN last SET (pg_attver=2590853896);

ALTER TABLE ONLY public.ns_invoice_series FORCE ROW LEVEL SECURITY;


--
-- Name: ns_invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_invoices (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_invoices ALTER COLUMN id SET (pg_attver=2590871480);
ALTER TABLE ONLY public.ns_invoices ALTER COLUMN user_id SET (pg_attver=2590871480);
ALTER TABLE ONLY public.ns_invoices ALTER COLUMN org_id SET (pg_attver=2590871480);
ALTER TABLE ONLY public.ns_invoices ALTER COLUMN data SET (pg_attver=2590871480);
ALTER TABLE ONLY public.ns_invoices ALTER COLUMN created_at SET (pg_attver=2590871480);
ALTER TABLE ONLY public.ns_invoices ALTER COLUMN updated_at SET (pg_attver=2590871480);


--
-- Name: ns_journal_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_journal_entries (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    entry_date date,
    note text,
    source text,
    ref text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN id SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN org_id SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN user_id SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN entry_date SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN note SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN source SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN ref SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN created_at SET (pg_attver=2590887936);
ALTER TABLE ONLY public.ns_journal_entries ALTER COLUMN updated_at SET (pg_attver=2590887936);

ALTER TABLE ONLY public.ns_journal_entries FORCE ROW LEVEL SECURITY;


--
-- Name: ns_journal_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_journal_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id text NOT NULL,
    entry_id text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    code text NOT NULL,
    debit numeric(14,2) DEFAULT 0 NOT NULL,
    credit numeric(14,2) DEFAULT 0 NOT NULL
);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN id SET (pg_attver=2590906360);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN org_id SET (pg_attver=2590906360);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN entry_id SET (pg_attver=2590906360);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN "position" SET (pg_attver=2590906360);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN code SET (pg_attver=2590906360);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN debit SET (pg_attver=2590906360);
ALTER TABLE ONLY public.ns_journal_lines ALTER COLUMN credit SET (pg_attver=2590906360);

ALTER TABLE ONLY public.ns_journal_lines FORCE ROW LEVEL SECURITY;


--
-- Name: ns_journals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_journals (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_journals ALTER COLUMN id SET (pg_attver=2590925384);
ALTER TABLE ONLY public.ns_journals ALTER COLUMN user_id SET (pg_attver=2590925384);
ALTER TABLE ONLY public.ns_journals ALTER COLUMN org_id SET (pg_attver=2590925384);
ALTER TABLE ONLY public.ns_journals ALTER COLUMN data SET (pg_attver=2590925384);
ALTER TABLE ONLY public.ns_journals ALTER COLUMN created_at SET (pg_attver=2590925384);
ALTER TABLE ONLY public.ns_journals ALTER COLUMN updated_at SET (pg_attver=2590925384);


--
-- Name: ns_leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_leads (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_leads ALTER COLUMN id SET (pg_attver=2590942560);
ALTER TABLE ONLY public.ns_leads ALTER COLUMN user_id SET (pg_attver=2590942560);
ALTER TABLE ONLY public.ns_leads ALTER COLUMN org_id SET (pg_attver=2590942560);
ALTER TABLE ONLY public.ns_leads ALTER COLUMN data SET (pg_attver=2590942560);
ALTER TABLE ONLY public.ns_leads ALTER COLUMN created_at SET (pg_attver=2590942560);
ALTER TABLE ONLY public.ns_leads ALTER COLUMN updated_at SET (pg_attver=2590942560);


--
-- Name: ns_leaves; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_leaves (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_leaves ALTER COLUMN id SET (pg_attver=2590959360);
ALTER TABLE ONLY public.ns_leaves ALTER COLUMN user_id SET (pg_attver=2590959360);
ALTER TABLE ONLY public.ns_leaves ALTER COLUMN org_id SET (pg_attver=2590959360);
ALTER TABLE ONLY public.ns_leaves ALTER COLUMN data SET (pg_attver=2590959360);
ALTER TABLE ONLY public.ns_leaves ALTER COLUMN created_at SET (pg_attver=2590959360);
ALTER TABLE ONLY public.ns_leaves ALTER COLUMN updated_at SET (pg_attver=2590959360);


--
-- Name: ns_led_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_led_accounts (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    code text,
    name text DEFAULT ''::text NOT NULL,
    acct_type text,
    parent text,
    is_group boolean DEFAULT false NOT NULL,
    opening numeric(16,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN id SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN org_id SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN user_id SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN code SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN name SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN acct_type SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN parent SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN is_group SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN opening SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN created_at SET (pg_attver=2590975512);
ALTER TABLE ONLY public.ns_led_accounts ALTER COLUMN updated_at SET (pg_attver=2590975512);

ALTER TABLE ONLY public.ns_led_accounts FORCE ROW LEVEL SECURITY;


--
-- Name: ns_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_ledger (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_ledger ALTER COLUMN id SET (pg_attver=2590996256);
ALTER TABLE ONLY public.ns_ledger ALTER COLUMN user_id SET (pg_attver=2590996256);
ALTER TABLE ONLY public.ns_ledger ALTER COLUMN org_id SET (pg_attver=2590996256);
ALTER TABLE ONLY public.ns_ledger ALTER COLUMN data SET (pg_attver=2590996256);
ALTER TABLE ONLY public.ns_ledger ALTER COLUMN created_at SET (pg_attver=2590996256);
ALTER TABLE ONLY public.ns_ledger ALTER COLUMN updated_at SET (pg_attver=2590996256);


--
-- Name: ns_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_members (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_members ALTER COLUMN id SET (pg_attver=2591012600);
ALTER TABLE ONLY public.ns_members ALTER COLUMN org_id SET (pg_attver=2591012600);
ALTER TABLE ONLY public.ns_members ALTER COLUMN user_id SET (pg_attver=2591012600);
ALTER TABLE ONLY public.ns_members ALTER COLUMN role SET (pg_attver=2591012600);
ALTER TABLE ONLY public.ns_members ALTER COLUMN created_at SET (pg_attver=2591012600);
ALTER TABLE ONLY public.ns_members ALTER COLUMN updated_at SET (pg_attver=2591012600);


--
-- Name: ns_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_notifications (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_notifications ALTER COLUMN id SET (pg_attver=2591028632);
ALTER TABLE ONLY public.ns_notifications ALTER COLUMN user_id SET (pg_attver=2591028632);
ALTER TABLE ONLY public.ns_notifications ALTER COLUMN org_id SET (pg_attver=2591028632);
ALTER TABLE ONLY public.ns_notifications ALTER COLUMN data SET (pg_attver=2591028632);
ALTER TABLE ONLY public.ns_notifications ALTER COLUMN created_at SET (pg_attver=2591028632);
ALTER TABLE ONLY public.ns_notifications ALTER COLUMN updated_at SET (pg_attver=2591028632);


--
-- Name: ns_op_branches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_op_branches (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    name text DEFAULT ''::text NOT NULL,
    address text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN id SET (pg_attver=2591044656);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN org_id SET (pg_attver=2591044656);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN user_id SET (pg_attver=2591044656);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN name SET (pg_attver=2591044656);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN address SET (pg_attver=2591044656);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN created_at SET (pg_attver=2591044656);
ALTER TABLE ONLY public.ns_op_branches ALTER COLUMN updated_at SET (pg_attver=2591044656);

ALTER TABLE ONLY public.ns_op_branches FORCE ROW LEVEL SECURITY;


--
-- Name: ns_op_shifts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_op_shifts (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    opened_at timestamp with time zone,
    closed_at timestamp with time zone,
    opening_cash numeric(14,2) DEFAULT 0 NOT NULL,
    counted_cash numeric(14,2),
    expected_cash numeric(14,2),
    cash_diff numeric(14,2),
    sales_count integer,
    sales_total numeric(14,2),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN id SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN org_id SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN user_id SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN opened_at SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN closed_at SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN opening_cash SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN counted_cash SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN expected_cash SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN cash_diff SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN sales_count SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN sales_total SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN created_at SET (pg_attver=2591061856);
ALTER TABLE ONLY public.ns_op_shifts ALTER COLUMN updated_at SET (pg_attver=2591061856);

ALTER TABLE ONLY public.ns_op_shifts FORCE ROW LEVEL SECURITY;


--
-- Name: ns_ops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_ops (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    created_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_ops ALTER COLUMN id SET (pg_attver=2591082120);
ALTER TABLE ONLY public.ns_ops ALTER COLUMN org_id SET (pg_attver=2591082120);
ALTER TABLE ONLY public.ns_ops ALTER COLUMN user_id SET (pg_attver=2591082120);
ALTER TABLE ONLY public.ns_ops ALTER COLUMN created_at SET (pg_attver=2591082120);


--
-- Name: ns_orgs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_orgs (
    id text NOT NULL,
    name text NOT NULL,
    owner_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_orgs ALTER COLUMN id SET (pg_attver=2591095712);
ALTER TABLE ONLY public.ns_orgs ALTER COLUMN name SET (pg_attver=2591095712);
ALTER TABLE ONLY public.ns_orgs ALTER COLUMN owner_id SET (pg_attver=2591095712);
ALTER TABLE ONLY public.ns_orgs ALTER COLUMN created_at SET (pg_attver=2591095712);
ALTER TABLE ONLY public.ns_orgs ALTER COLUMN updated_at SET (pg_attver=2591095712);


--
-- Name: ns_partners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_partners (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_partners ALTER COLUMN id SET (pg_attver=2591110272);
ALTER TABLE ONLY public.ns_partners ALTER COLUMN user_id SET (pg_attver=2591110272);
ALTER TABLE ONLY public.ns_partners ALTER COLUMN org_id SET (pg_attver=2591110272);
ALTER TABLE ONLY public.ns_partners ALTER COLUMN data SET (pg_attver=2591110272);
ALTER TABLE ONLY public.ns_partners ALTER COLUMN created_at SET (pg_attver=2591110272);
ALTER TABLE ONLY public.ns_partners ALTER COLUMN updated_at SET (pg_attver=2591110272);


--
-- Name: ns_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_payments (
    id text NOT NULL,
    org_id text NOT NULL,
    invoice_id text NOT NULL,
    partner_id text,
    paid_on date NOT NULL,
    amount numeric(14,2) NOT NULL,
    method text NOT NULL,
    reference text,
    note text,
    taken_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reconciled_at timestamp with time zone,
    reconciled_ref text,
    CONSTRAINT ns_payments_amount_is_money CHECK ((amount > (0)::numeric)),
    CONSTRAINT ns_payments_method_known CHECK ((method = ANY (ARRAY['cash'::text, 'bank'::text, 'cheque'::text]))),
    CONSTRAINT ns_payments_reconciled_pair CHECK (((reconciled_at IS NULL) = (reconciled_ref IS NULL))),
    CONSTRAINT ns_payments_reference_required CHECK (((method = 'cash'::text) OR ((reference IS NOT NULL) AND (length(btrim(reference)) > 0))))
);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN id SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN org_id SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN invoice_id SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN partner_id SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN paid_on SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN amount SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN method SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN reference SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN note SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN taken_by SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN created_at SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN reconciled_at SET (pg_attver=2591127400);
ALTER TABLE ONLY public.ns_payments ALTER COLUMN reconciled_ref SET (pg_attver=2591127400);


--
-- Name: ns_payroll_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_payroll_runs (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_payroll_runs ALTER COLUMN id SET (pg_attver=2591154624);
ALTER TABLE ONLY public.ns_payroll_runs ALTER COLUMN user_id SET (pg_attver=2591154624);
ALTER TABLE ONLY public.ns_payroll_runs ALTER COLUMN org_id SET (pg_attver=2591154624);
ALTER TABLE ONLY public.ns_payroll_runs ALTER COLUMN data SET (pg_attver=2591154624);
ALTER TABLE ONLY public.ns_payroll_runs ALTER COLUMN created_at SET (pg_attver=2591154624);
ALTER TABLE ONLY public.ns_payroll_runs ALTER COLUMN updated_at SET (pg_attver=2591154624);


--
-- Name: ns_platform_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_platform_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    key text NOT NULL,
    value text,
    label text
);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN id SET (pg_attver=2591171928);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN created_date SET (pg_attver=2591171928);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN updated_date SET (pg_attver=2591171928);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN created_by_user_id SET (pg_attver=2591171928);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN key SET (pg_attver=2591171928);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN value SET (pg_attver=2591171928);
ALTER TABLE ONLY public.ns_platform_settings ALTER COLUMN label SET (pg_attver=2591171928);

ALTER TABLE ONLY public.ns_platform_settings FORCE ROW LEVEL SECURITY;


--
-- Name: ns_product_stock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_product_stock (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id text NOT NULL,
    product_id text NOT NULL,
    branch_id text NOT NULL,
    qty numeric(14,3) DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_product_stock ALTER COLUMN id SET (pg_attver=2591188880);
ALTER TABLE ONLY public.ns_product_stock ALTER COLUMN org_id SET (pg_attver=2591188880);
ALTER TABLE ONLY public.ns_product_stock ALTER COLUMN product_id SET (pg_attver=2591188880);
ALTER TABLE ONLY public.ns_product_stock ALTER COLUMN branch_id SET (pg_attver=2591188880);
ALTER TABLE ONLY public.ns_product_stock ALTER COLUMN qty SET (pg_attver=2591188880);
ALTER TABLE ONLY public.ns_product_stock ALTER COLUMN updated_at SET (pg_attver=2591188880);

ALTER TABLE ONLY public.ns_product_stock FORCE ROW LEVEL SECURITY;


--
-- Name: ns_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_products (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_products ALTER COLUMN id SET (pg_attver=2591206368);
ALTER TABLE ONLY public.ns_products ALTER COLUMN user_id SET (pg_attver=2591206368);
ALTER TABLE ONLY public.ns_products ALTER COLUMN org_id SET (pg_attver=2591206368);
ALTER TABLE ONLY public.ns_products ALTER COLUMN data SET (pg_attver=2591206368);
ALTER TABLE ONLY public.ns_products ALTER COLUMN created_at SET (pg_attver=2591206368);
ALTER TABLE ONLY public.ns_products ALTER COLUMN updated_at SET (pg_attver=2591206368);


--
-- Name: ns_project_activitys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_project_activitys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid NOT NULL,
    owner_user_id uuid,
    type text,
    message text NOT NULL,
    actor text,
    actor_name text,
    meta text
);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN id SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN created_date SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN updated_date SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN created_by_user_id SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN org_id SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN project_id SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN owner_user_id SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN type SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN message SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN actor SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN actor_name SET (pg_attver=2591222808);
ALTER TABLE ONLY public.ns_project_activitys ALTER COLUMN meta SET (pg_attver=2591222808);

ALTER TABLE ONLY public.ns_project_activitys FORCE ROW LEVEL SECURITY;


--
-- Name: ns_projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    name text NOT NULL,
    code text,
    idea text,
    industry text,
    audience text,
    market text,
    objectives text,
    stage text DEFAULT 'idea'::text,
    organization_type text DEFAULT 'founder'::text,
    budget numeric,
    currency text DEFAULT 'EGP'::text,
    website text,
    brand_status text,
    social_links text,
    services_requested jsonb DEFAULT '[]'::jsonb,
    notes text,
    attachments jsonb DEFAULT '[]'::jsonb,
    status text DEFAULT 'draft'::text,
    language text DEFAULT 'ar'::text,
    progress numeric DEFAULT 0,
    submitted_date timestamp with time zone,
    analysis_started_date timestamp with time zone,
    completed_date timestamp with time zone,
    CONSTRAINT ns_projects_language_enum CHECK (((language IS NULL) OR (language = ANY (ARRAY['ar'::text, 'en'::text])))),
    CONSTRAINT ns_projects_organization_type_enum CHECK (((organization_type IS NULL) OR (organization_type = ANY (ARRAY['founder'::text, 'startup'::text, 'enterprise'::text])))),
    CONSTRAINT ns_projects_stage_enum CHECK (((stage IS NULL) OR (stage = ANY (ARRAY['idea'::text, 'research'::text, 'prototype'::text, 'operating'::text])))),
    CONSTRAINT ns_projects_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['draft'::text, 'submitted'::text, 'analyzing'::text, 'needs_input'::text, 'completed'::text, 'archived'::text]))))
);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN id SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN created_date SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN updated_date SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN created_by_user_id SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN org_id SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN name SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN code SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN idea SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN industry SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN audience SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN market SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN objectives SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN stage SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN organization_type SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN budget SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN currency SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN website SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN brand_status SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN social_links SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN services_requested SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN notes SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN attachments SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN status SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN language SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN progress SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN submitted_date SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN analysis_started_date SET (pg_attver=2591242024);
ALTER TABLE ONLY public.ns_projects ALTER COLUMN completed_date SET (pg_attver=2591242024);

ALTER TABLE ONLY public.ns_projects FORCE ROW LEVEL SECURITY;


--
-- Name: ns_purchase_order_docs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_order_docs (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    order_no text,
    supplier_id text,
    status text,
    ordered_on date,
    expected_on date,
    total numeric(14,2) DEFAULT 0 NOT NULL,
    notes text,
    approved_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN id SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN org_id SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN user_id SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN order_no SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN supplier_id SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN status SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN ordered_on SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN expected_on SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN total SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN notes SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN approved_by SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN created_at SET (pg_attver=2591286840);
ALTER TABLE ONLY public.ns_purchase_order_docs ALTER COLUMN updated_at SET (pg_attver=2591286840);

ALTER TABLE ONLY public.ns_purchase_order_docs FORCE ROW LEVEL SECURITY;


--
-- Name: ns_purchase_order_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_order_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id text NOT NULL,
    order_id text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    product_id text,
    name text DEFAULT ''::text NOT NULL,
    qty numeric(14,3) DEFAULT 0 NOT NULL,
    cost numeric(14,2) DEFAULT 0 NOT NULL,
    unit text,
    factor numeric(14,3),
    base_qty numeric(14,3),
    line_total numeric(14,2) GENERATED ALWAYS AS (round((qty * cost), 2)) STORED,
    received_qty numeric(14,3) DEFAULT 0 NOT NULL,
    CONSTRAINT ns_purchase_order_lines_received_bounds CHECK (((received_qty >= (0)::numeric) AND (received_qty <= qty)))
);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN id SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN org_id SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN order_id SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN "position" SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN product_id SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN name SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN qty SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN cost SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN unit SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN factor SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN base_qty SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN line_total SET (pg_attver=2591308384);
ALTER TABLE ONLY public.ns_purchase_order_lines ALTER COLUMN received_qty SET (pg_attver=2591308384);

ALTER TABLE ONLY public.ns_purchase_order_lines FORCE ROW LEVEL SECURITY;


--
-- Name: ns_purchase_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_orders (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_purchase_orders ALTER COLUMN id SET (pg_attver=2591337192);
ALTER TABLE ONLY public.ns_purchase_orders ALTER COLUMN user_id SET (pg_attver=2591337192);
ALTER TABLE ONLY public.ns_purchase_orders ALTER COLUMN org_id SET (pg_attver=2591337192);
ALTER TABLE ONLY public.ns_purchase_orders ALTER COLUMN data SET (pg_attver=2591337192);
ALTER TABLE ONLY public.ns_purchase_orders ALTER COLUMN created_at SET (pg_attver=2591337192);
ALTER TABLE ONLY public.ns_purchase_orders ALTER COLUMN updated_at SET (pg_attver=2591337192);


--
-- Name: ns_purchase_receipt_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_receipt_lines (
    id text NOT NULL,
    org_id text NOT NULL,
    receipt_id text NOT NULL,
    order_line_id text NOT NULL,
    qty numeric(14,3) NOT NULL,
    CONSTRAINT ns_purchase_receipt_lines_qty_positive CHECK ((qty > (0)::numeric))
);
ALTER TABLE ONLY public.ns_purchase_receipt_lines ALTER COLUMN id SET (pg_attver=2591357192);
ALTER TABLE ONLY public.ns_purchase_receipt_lines ALTER COLUMN org_id SET (pg_attver=2591357192);
ALTER TABLE ONLY public.ns_purchase_receipt_lines ALTER COLUMN receipt_id SET (pg_attver=2591357192);
ALTER TABLE ONLY public.ns_purchase_receipt_lines ALTER COLUMN order_line_id SET (pg_attver=2591357192);
ALTER TABLE ONLY public.ns_purchase_receipt_lines ALTER COLUMN qty SET (pg_attver=2591357192);


--
-- Name: ns_purchase_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_receipts (
    id text NOT NULL,
    org_id text NOT NULL,
    order_id text NOT NULL,
    received_on date NOT NULL,
    received_by uuid,
    received_by_name text,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN id SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN org_id SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN order_id SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN received_on SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN received_by SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN received_by_name SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN note SET (pg_attver=2591372680);
ALTER TABLE ONLY public.ns_purchase_receipts ALTER COLUMN created_at SET (pg_attver=2591372680);


--
-- Name: ns_purchase_return_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_return_lines (
    id text NOT NULL,
    org_id text NOT NULL,
    return_id text NOT NULL,
    order_line_id uuid NOT NULL,
    qty numeric(14,3) NOT NULL,
    CONSTRAINT ns_purchase_return_lines_qty_positive CHECK ((qty > (0)::numeric))
);
ALTER TABLE ONLY public.ns_purchase_return_lines ALTER COLUMN id SET (pg_attver=2591388184);
ALTER TABLE ONLY public.ns_purchase_return_lines ALTER COLUMN org_id SET (pg_attver=2591388184);
ALTER TABLE ONLY public.ns_purchase_return_lines ALTER COLUMN return_id SET (pg_attver=2591388184);
ALTER TABLE ONLY public.ns_purchase_return_lines ALTER COLUMN order_line_id SET (pg_attver=2591388184);
ALTER TABLE ONLY public.ns_purchase_return_lines ALTER COLUMN qty SET (pg_attver=2591388184);


--
-- Name: ns_purchase_returns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_purchase_returns (
    id text NOT NULL,
    org_id text NOT NULL,
    order_id text NOT NULL,
    returned_on date NOT NULL,
    returned_by uuid,
    returned_by_name text,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN id SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN org_id SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN order_id SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN returned_on SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN returned_by SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN returned_by_name SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN note SET (pg_attver=2591403144);
ALTER TABLE ONLY public.ns_purchase_returns ALTER COLUMN created_at SET (pg_attver=2591403144);


--
-- Name: ns_quotations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_quotations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid,
    project_name text,
    service_request_id uuid,
    owner_user_id uuid,
    owner_name text,
    reference text,
    items jsonb DEFAULT '[]'::jsonb,
    total numeric,
    monthly_total numeric,
    installment_monthly numeric,
    installment_total numeric,
    currency text DEFAULT 'EGP'::text,
    timeline_days numeric,
    notes text,
    status text DEFAULT 'draft'::text,
    revision numeric DEFAULT 1,
    decision_note text,
    decided_date timestamp with time zone,
    history jsonb DEFAULT '[]'::jsonb,
    subtotal numeric,
    tax_rate numeric,
    tax_amount numeric,
    approved_name text,
    approved_at timestamp with time zone,
    approved_revision numeric,
    CONSTRAINT ns_quotations_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['draft'::text, 'sent'::text, 'changes_requested'::text, 'accepted'::text, 'rejected'::text, 'expired'::text]))))
);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN id SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN created_date SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN updated_date SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN created_by_user_id SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN org_id SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN project_id SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN project_name SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN service_request_id SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN owner_user_id SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN owner_name SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN reference SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN items SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN total SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN monthly_total SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN installment_monthly SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN installment_total SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN currency SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN timeline_days SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN notes SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN status SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN revision SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN decision_note SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN decided_date SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN history SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN subtotal SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN tax_rate SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN tax_amount SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN approved_name SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN approved_at SET (pg_attver=2591418848);
ALTER TABLE ONLY public.ns_quotations ALTER COLUMN approved_revision SET (pg_attver=2591418848);

ALTER TABLE ONLY public.ns_quotations FORCE ROW LEVEL SECURITY;


--
-- Name: ns_reminders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_reminders (
    id text NOT NULL,
    org_id text NOT NULL,
    invoice_id text NOT NULL,
    kind text NOT NULL,
    due_date date,
    run_for date NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    snoozed_until date,
    done_at timestamp with time zone,
    CONSTRAINT ns_reminders_kind_check CHECK ((kind = ANY (ARRAY['due_soon'::text, 'overdue'::text])))
);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN id SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN org_id SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN invoice_id SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN kind SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN due_date SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN run_for SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN created_at SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN snoozed_until SET (pg_attver=2591457688);
ALTER TABLE ONLY public.ns_reminders ALTER COLUMN done_at SET (pg_attver=2591457688);


--
-- Name: ns_service_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_service_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid NOT NULL,
    project_name text,
    owner_user_id uuid,
    owner_name text,
    owner_email text,
    service_keys jsonb DEFAULT '[]'::jsonb,
    service_names jsonb DEFAULT '[]'::jsonb,
    notes text,
    status text DEFAULT 'submitted'::text,
    CONSTRAINT ns_service_requests_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['submitted'::text, 'in_review'::text, 'quoted'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text]))))
);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN id SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN created_date SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN updated_date SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN created_by_user_id SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN org_id SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN project_id SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN project_name SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN owner_user_id SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN owner_name SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN owner_email SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN service_keys SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN service_names SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN notes SET (pg_attver=2591475480);
ALTER TABLE ONLY public.ns_service_requests ALTER COLUMN status SET (pg_attver=2591475480);

ALTER TABLE ONLY public.ns_service_requests FORCE ROW LEVEL SECURITY;


--
-- Name: ns_services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_services (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    key text NOT NULL,
    name_ar text NOT NULL,
    name_en text NOT NULL,
    description_ar text,
    description_en text,
    deliverables_ar text,
    deliverables_en text,
    category text,
    billing text,
    price_from numeric,
    installment_months numeric,
    installment_amount numeric,
    active boolean DEFAULT true,
    "order" numeric,
    org_id text NOT NULL,
    unit text,
    currency text DEFAULT 'ج.م'::text,
    price numeric,
    CONSTRAINT ns_services_billing_enum CHECK (((billing IS NULL) OR (billing = ANY (ARRAY['one_time'::text, 'monthly'::text])))),
    CONSTRAINT ns_services_category_enum CHECK (((category IS NULL) OR (category = ANY (ARRAY['branding'::text, 'digital'::text, 'marketing'::text, 'technical'::text, 'support'::text])))),
    CONSTRAINT ns_services_price_check CHECK (((price IS NULL) OR (price >= (0)::numeric)))
);
ALTER TABLE ONLY public.ns_services ALTER COLUMN id SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN created_date SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN updated_date SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN created_by_user_id SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN key SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN name_ar SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN name_en SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN description_ar SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN description_en SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN deliverables_ar SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN deliverables_en SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN category SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN billing SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN price_from SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN installment_months SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN installment_amount SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN active SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN "order" SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN org_id SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN unit SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN currency SET (pg_attver=2591501032);
ALTER TABLE ONLY public.ns_services ALTER COLUMN price SET (pg_attver=2591501032);

ALTER TABLE ONLY public.ns_services FORCE ROW LEVEL SECURITY;


--
-- Name: ns_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_settings (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_settings ALTER COLUMN id SET (pg_attver=2591534760);
ALTER TABLE ONLY public.ns_settings ALTER COLUMN user_id SET (pg_attver=2591534760);
ALTER TABLE ONLY public.ns_settings ALTER COLUMN data SET (pg_attver=2591534760);
ALTER TABLE ONLY public.ns_settings ALTER COLUMN created_at SET (pg_attver=2591534760);
ALTER TABLE ONLY public.ns_settings ALTER COLUMN updated_at SET (pg_attver=2591534760);


--
-- Name: ns_share_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_share_approvals (
    id text NOT NULL,
    link_id text NOT NULL,
    org_id text NOT NULL,
    viewer_name text NOT NULL,
    revision integer NOT NULL,
    approved_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_share_approvals ALTER COLUMN id SET (pg_attver=2591551216);
ALTER TABLE ONLY public.ns_share_approvals ALTER COLUMN link_id SET (pg_attver=2591551216);
ALTER TABLE ONLY public.ns_share_approvals ALTER COLUMN org_id SET (pg_attver=2591551216);
ALTER TABLE ONLY public.ns_share_approvals ALTER COLUMN viewer_name SET (pg_attver=2591551216);
ALTER TABLE ONLY public.ns_share_approvals ALTER COLUMN revision SET (pg_attver=2591551216);
ALTER TABLE ONLY public.ns_share_approvals ALTER COLUMN approved_at SET (pg_attver=2591551216);


--
-- Name: ns_share_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_share_links (
    id text NOT NULL,
    org_id text NOT NULL,
    doc_type text NOT NULL,
    doc_id text NOT NULL,
    token_hash text NOT NULL,
    snapshot jsonb NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT ns_share_links_doc_type_check CHECK ((doc_type = ANY (ARRAY['invoice'::text, 'quotation'::text, 'project'::text])))
);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN id SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN org_id SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN doc_type SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN doc_id SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN token_hash SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN snapshot SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN revision SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN created_by SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN created_at SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN expires_at SET (pg_attver=2591573304);
ALTER TABLE ONLY public.ns_share_links ALTER COLUMN revoked_at SET (pg_attver=2591573304);


--
-- Name: ns_shifts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_shifts (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_shifts ALTER COLUMN id SET (pg_attver=2591596688);
ALTER TABLE ONLY public.ns_shifts ALTER COLUMN user_id SET (pg_attver=2591596688);
ALTER TABLE ONLY public.ns_shifts ALTER COLUMN org_id SET (pg_attver=2591596688);
ALTER TABLE ONLY public.ns_shifts ALTER COLUMN data SET (pg_attver=2591596688);
ALTER TABLE ONLY public.ns_shifts ALTER COLUMN created_at SET (pg_attver=2591596688);
ALTER TABLE ONLY public.ns_shifts ALTER COLUMN updated_at SET (pg_attver=2591596688);


--
-- Name: ns_stock_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_stock_movements (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    product_id text,
    branch_id text,
    qty numeric(14,3) DEFAULT 0 NOT NULL,
    move_type text,
    ref text,
    moved_on date,
    name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN id SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN org_id SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN user_id SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN product_id SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN branch_id SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN qty SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN move_type SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN ref SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN moved_on SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN name SET (pg_attver=2591612904);
ALTER TABLE ONLY public.ns_stock_movements ALTER COLUMN created_at SET (pg_attver=2591612904);

ALTER TABLE ONLY public.ns_stock_movements FORCE ROW LEVEL SECURITY;


--
-- Name: ns_stock_moves; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_stock_moves (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_stock_moves ALTER COLUMN id SET (pg_attver=2591632080);
ALTER TABLE ONLY public.ns_stock_moves ALTER COLUMN user_id SET (pg_attver=2591632080);
ALTER TABLE ONLY public.ns_stock_moves ALTER COLUMN org_id SET (pg_attver=2591632080);
ALTER TABLE ONLY public.ns_stock_moves ALTER COLUMN data SET (pg_attver=2591632080);
ALTER TABLE ONLY public.ns_stock_moves ALTER COLUMN created_at SET (pg_attver=2591632080);
ALTER TABLE ONLY public.ns_stock_moves ALTER COLUMN updated_at SET (pg_attver=2591632080);


--
-- Name: ns_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid NOT NULL,
    project_name text,
    quotation_id uuid,
    owner_user_id uuid,
    owner_name text,
    plan_name text NOT NULL,
    services jsonb DEFAULT '[]'::jsonb,
    monthly_amount numeric,
    payment_plan text DEFAULT 'full'::text,
    installment_months numeric,
    installment_amount numeric,
    installment_total numeric,
    currency text DEFAULT 'EGP'::text,
    status text DEFAULT 'active'::text,
    start_date timestamp with time zone,
    renewal_date timestamp with time zone,
    notes text,
    tax_rate numeric,
    tax_amount numeric,
    last_reminder_date date,
    CONSTRAINT ns_subscriptions_payment_plan_enum CHECK (((payment_plan IS NULL) OR (payment_plan = ANY (ARRAY['full'::text, 'installment'::text])))),
    CONSTRAINT ns_subscriptions_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['active'::text, 'paused'::text, 'cancelled'::text]))))
);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN id SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN created_date SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN updated_date SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN created_by_user_id SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN org_id SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN project_id SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN project_name SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN quotation_id SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN owner_user_id SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN owner_name SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN plan_name SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN services SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN monthly_amount SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN payment_plan SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN installment_months SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN installment_amount SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN installment_total SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN currency SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN status SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN start_date SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN renewal_date SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN notes SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN tax_rate SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN tax_amount SET (pg_attver=2591648016);
ALTER TABLE ONLY public.ns_subscriptions ALTER COLUMN last_reminder_date SET (pg_attver=2591648016);

ALTER TABLE ONLY public.ns_subscriptions FORCE ROW LEVEL SECURITY;


--
-- Name: ns_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_tasks (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_tasks ALTER COLUMN id SET (pg_attver=2591681664);
ALTER TABLE ONLY public.ns_tasks ALTER COLUMN user_id SET (pg_attver=2591681664);
ALTER TABLE ONLY public.ns_tasks ALTER COLUMN org_id SET (pg_attver=2591681664);
ALTER TABLE ONLY public.ns_tasks ALTER COLUMN data SET (pg_attver=2591681664);
ALTER TABLE ONLY public.ns_tasks ALTER COLUMN created_at SET (pg_attver=2591681664);
ALTER TABLE ONLY public.ns_tasks ALTER COLUMN updated_at SET (pg_attver=2591681664);


--
-- Name: ns_wo_work_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_wo_work_orders (
    id text NOT NULL,
    org_id text NOT NULL,
    user_id uuid,
    number text,
    customer_id text,
    technician text,
    description text,
    status text,
    due_date date,
    delivered_at timestamp with time zone,
    parts jsonb DEFAULT '[]'::jsonb NOT NULL,
    labor jsonb DEFAULT '[]'::jsonb NOT NULL,
    subtotal numeric(14,2) DEFAULT 0 NOT NULL,
    vat numeric(14,2) DEFAULT 0 NOT NULL,
    total numeric(14,2) DEFAULT 0 NOT NULL,
    invoice_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN id SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN org_id SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN user_id SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN number SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN customer_id SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN technician SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN description SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN status SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN due_date SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN delivered_at SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN parts SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN labor SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN subtotal SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN vat SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN total SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN invoice_id SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN created_at SET (pg_attver=2591698128);
ALTER TABLE ONLY public.ns_wo_work_orders ALTER COLUMN updated_at SET (pg_attver=2591698128);

ALTER TABLE ONLY public.ns_wo_work_orders FORCE ROW LEVEL SECURITY;


--
-- Name: ns_work_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_work_orders (
    id text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    org_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
ALTER TABLE ONLY public.ns_work_orders ALTER COLUMN id SET (pg_attver=2591726040);
ALTER TABLE ONLY public.ns_work_orders ALTER COLUMN user_id SET (pg_attver=2591726040);
ALTER TABLE ONLY public.ns_work_orders ALTER COLUMN org_id SET (pg_attver=2591726040);
ALTER TABLE ONLY public.ns_work_orders ALTER COLUMN data SET (pg_attver=2591726040);
ALTER TABLE ONLY public.ns_work_orders ALTER COLUMN created_at SET (pg_attver=2591726040);
ALTER TABLE ONLY public.ns_work_orders ALTER COLUMN updated_at SET (pg_attver=2591726040);


--
-- Name: ns_workflow_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_workflow_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    workflow_id uuid NOT NULL,
    workflow_name text,
    project_id uuid,
    workflow_version numeric DEFAULT 1,
    trigger text DEFAULT 'manual'::text,
    status text DEFAULT 'running'::text,
    idempotency_key text,
    context text,
    current_node_id text,
    error text,
    triggered_by_user_id uuid,
    triggered_by_name text,
    started_date timestamp with time zone,
    finished_date timestamp with time zone,
    CONSTRAINT ns_workflow_runs_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['running'::text, 'waiting_approval'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))),
    CONSTRAINT ns_workflow_runs_trigger_enum CHECK (((trigger IS NULL) OR (trigger = ANY (ARRAY['manual'::text, 'schedule'::text, 'webhook'::text, 'new_order'::text, 'order_updated'::text, 'new_customer'::text, 'payment_status'::text, 'inventory_threshold'::text, 'new_support_request'::text]))))
);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN created_date SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN updated_date SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN created_by_user_id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN org_id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN workflow_id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN workflow_name SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN project_id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN workflow_version SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN trigger SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN status SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN idempotency_key SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN context SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN current_node_id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN error SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN triggered_by_user_id SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN triggered_by_name SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN started_date SET (pg_attver=2591746936);
ALTER TABLE ONLY public.ns_workflow_runs ALTER COLUMN finished_date SET (pg_attver=2591746936);

ALTER TABLE ONLY public.ns_workflow_runs FORCE ROW LEVEL SECURITY;


--
-- Name: ns_workflow_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_workflow_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    run_id uuid NOT NULL,
    workflow_id uuid,
    node_id text NOT NULL,
    node_title text,
    node_type text,
    action text,
    "order" numeric,
    status text DEFAULT 'pending'::text,
    attempt numeric DEFAULT 1,
    input text,
    output text,
    error text,
    started_date timestamp with time zone,
    completed_date timestamp with time zone,
    CONSTRAINT ns_workflow_steps_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text, 'skipped'::text, 'waiting_approval'::text]))))
);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN id SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN created_date SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN updated_date SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN created_by_user_id SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN org_id SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN run_id SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN workflow_id SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN node_id SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN node_title SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN node_type SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN action SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN "order" SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN status SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN attempt SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN input SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN output SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN error SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN started_date SET (pg_attver=2591776864);
ALTER TABLE ONLY public.ns_workflow_steps ALTER COLUMN completed_date SET (pg_attver=2591776864);

ALTER TABLE ONLY public.ns_workflow_steps FORCE ROW LEVEL SECURITY;


--
-- Name: ns_workflows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ns_workflows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_date timestamp with time zone DEFAULT now() NOT NULL,
    updated_date timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id uuid,
    org_id text NOT NULL,
    project_id uuid NOT NULL,
    owner_user_id uuid,
    name text NOT NULL,
    description text,
    category text DEFAULT 'other'::text,
    trigger jsonb DEFAULT '{}'::jsonb,
    status text DEFAULT 'draft'::text,
    nodes jsonb DEFAULT '[]'::jsonb,
    edges jsonb DEFAULT '[]'::jsonb,
    version numeric DEFAULT 1,
    published_date timestamp with time zone,
    CONSTRAINT ns_workflows_category_enum CHECK (((category IS NULL) OR (category = ANY (ARRAY['order_processing'::text, 'customer'::text, 'inventory'::text, 'support'::text, 'reporting'::text, 'other'::text])))),
    CONSTRAINT ns_workflows_status_enum CHECK (((status IS NULL) OR (status = ANY (ARRAY['draft'::text, 'published'::text, 'active'::text, 'paused'::text, 'archived'::text]))))
);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN id SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN created_date SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN updated_date SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN created_by_user_id SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN org_id SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN project_id SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN owner_user_id SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN name SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN description SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN category SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN trigger SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN status SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN nodes SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN edges SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN version SET (pg_attver=2591804424);
ALTER TABLE ONLY public.ns_workflows ALTER COLUMN published_date SET (pg_attver=2591804424);

ALTER TABLE ONLY public.ns_workflows FORCE ROW LEVEL SECURITY;


--
-- Name: ns_accounts ns_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_accounts
    ADD CONSTRAINT ns_accounts_pkey PRIMARY KEY (id);


--
-- Name: ns_activity ns_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_activity
    ADD CONSTRAINT ns_activity_pkey PRIMARY KEY (id);


--
-- Name: ns_advances ns_advances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_advances
    ADD CONSTRAINT ns_advances_pkey PRIMARY KEY (id);


--
-- Name: ns_agent_runs ns_agent_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_agent_runs
    ADD CONSTRAINT ns_agent_runs_pkey PRIMARY KEY (id);


--
-- Name: ns_ai_usage ns_ai_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_ai_usage
    ADD CONSTRAINT ns_ai_usage_pkey PRIMARY KEY (org_id, day);


--
-- Name: ns_analysis_runs ns_analysis_runs_org_project_agent_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_analysis_runs
    ADD CONSTRAINT ns_analysis_runs_org_project_agent_key UNIQUE (org_id, project_id, agent_id);


--
-- Name: ns_analysis_runs ns_analysis_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_analysis_runs
    ADD CONSTRAINT ns_analysis_runs_pkey PRIMARY KEY (id);


--
-- Name: ns_approval_requests ns_approval_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_approval_requests
    ADD CONSTRAINT ns_approval_requests_pkey PRIMARY KEY (id);


--
-- Name: ns_attendance ns_attendance_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_attendance
    ADD CONSTRAINT ns_attendance_pkey PRIMARY KEY (id);


--
-- Name: ns_aud_activity ns_aud_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_aud_activity
    ADD CONSTRAINT ns_aud_activity_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_backups ns_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_backups
    ADD CONSTRAINT ns_backups_pkey PRIMARY KEY (id);


--
-- Name: ns_billing_invoices ns_biz_invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_billing_invoices
    ADD CONSTRAINT ns_biz_invoices_pkey PRIMARY KEY (id);


--
-- Name: ns_biz_notifications ns_biz_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_biz_notifications
    ADD CONSTRAINT ns_biz_notifications_pkey PRIMARY KEY (id);


--
-- Name: ns_biz_tasks ns_biz_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_biz_tasks
    ADD CONSTRAINT ns_biz_tasks_pkey PRIMARY KEY (id);


--
-- Name: ns_blueprints ns_blueprints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_blueprints
    ADD CONSTRAINT ns_blueprints_pkey PRIMARY KEY (id);


--
-- Name: ns_branches ns_branches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_branches
    ADD CONSTRAINT ns_branches_pkey PRIMARY KEY (id);


--
-- Name: ns_business_goals ns_business_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_business_goals
    ADD CONSTRAINT ns_business_goals_pkey PRIMARY KEY (id);


--
-- Name: ns_business_partners ns_business_partners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_business_partners
    ADD CONSTRAINT ns_business_partners_pkey PRIMARY KEY (id);


--
-- Name: ns_business_profiles ns_business_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_business_profiles
    ADD CONSTRAINT ns_business_profiles_pkey PRIMARY KEY (id);


--
-- Name: ns_catalog_products ns_catalog_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_catalog_products
    ADD CONSTRAINT ns_catalog_products_pkey PRIMARY KEY (id);


--
-- Name: ns_closed_periods ns_closed_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_closed_periods
    ADD CONSTRAINT ns_closed_periods_pkey PRIMARY KEY (org_id, period);


--
-- Name: ns_co_company_settings ns_co_company_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_co_company_settings
    ADD CONSTRAINT ns_co_company_settings_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_company_settings ns_company_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_company_settings
    ADD CONSTRAINT ns_company_settings_pkey PRIMARY KEY (id);


--
-- Name: ns_crm_leads ns_crm_leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_crm_leads
    ADD CONSTRAINT ns_crm_leads_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_employees ns_employees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_employees
    ADD CONSTRAINT ns_employees_pkey PRIMARY KEY (id);


--
-- Name: ns_files ns_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_files
    ADD CONSTRAINT ns_files_pkey PRIMARY KEY (id);


--
-- Name: ns_hr_advances ns_hr_advances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_advances
    ADD CONSTRAINT ns_hr_advances_pkey PRIMARY KEY (id);


--
-- Name: ns_hr_employees ns_hr_employees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_employees
    ADD CONSTRAINT ns_hr_employees_pkey PRIMARY KEY (id);


--
-- Name: ns_hr_leaves ns_hr_leaves_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_leaves
    ADD CONSTRAINT ns_hr_leaves_pkey PRIMARY KEY (id);


--
-- Name: ns_hr_payroll_lines ns_hr_payroll_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_payroll_lines
    ADD CONSTRAINT ns_hr_payroll_lines_pkey PRIMARY KEY (id);


--
-- Name: ns_hr_payroll_runs ns_hr_payroll_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_payroll_runs
    ADD CONSTRAINT ns_hr_payroll_runs_pkey PRIMARY KEY (id);


--
-- Name: ns_integrations ns_integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_integrations
    ADD CONSTRAINT ns_integrations_pkey PRIMARY KEY (id);


--
-- Name: ns_invites ns_invites_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invites
    ADD CONSTRAINT ns_invites_code_key UNIQUE (code);


--
-- Name: ns_invites ns_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invites
    ADD CONSTRAINT ns_invites_pkey PRIMARY KEY (id);


--
-- Name: ns_invoice_docs ns_invoice_docs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_docs
    ADD CONSTRAINT ns_invoice_docs_pkey PRIMARY KEY (id);


--
-- Name: ns_invoice_docs ns_invoice_docs_vat_adds_up; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.ns_invoice_docs
    ADD CONSTRAINT ns_invoice_docs_vat_adds_up CHECK ((round((subtotal + vat), 2) = round(total, 2))) NOT VALID;


--
-- Name: ns_invoice_lines ns_invoice_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_lines
    ADD CONSTRAINT ns_invoice_lines_pkey PRIMARY KEY (id);


--
-- Name: ns_invoice_reminders ns_invoice_reminders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_reminders
    ADD CONSTRAINT ns_invoice_reminders_pkey PRIMARY KEY (id);


--
-- Name: ns_invoice_series ns_invoice_series_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_series
    ADD CONSTRAINT ns_invoice_series_pkey PRIMARY KEY (org_id, kind, year);


--
-- Name: ns_invoices ns_invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoices
    ADD CONSTRAINT ns_invoices_pkey PRIMARY KEY (id);


--
-- Name: ns_journal_entries ns_journal_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_journal_entries
    ADD CONSTRAINT ns_journal_entries_pkey PRIMARY KEY (id);


--
-- Name: ns_journal_lines ns_journal_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_journal_lines
    ADD CONSTRAINT ns_journal_lines_pkey PRIMARY KEY (id);


--
-- Name: ns_journals ns_journals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_journals
    ADD CONSTRAINT ns_journals_pkey PRIMARY KEY (id);


--
-- Name: ns_leads ns_leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_leads
    ADD CONSTRAINT ns_leads_pkey PRIMARY KEY (id);


--
-- Name: ns_leaves ns_leaves_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_leaves
    ADD CONSTRAINT ns_leaves_pkey PRIMARY KEY (id);


--
-- Name: ns_led_accounts ns_led_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_led_accounts
    ADD CONSTRAINT ns_led_accounts_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_ledger ns_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_ledger
    ADD CONSTRAINT ns_ledger_pkey PRIMARY KEY (id);


--
-- Name: ns_members ns_members_org_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_members
    ADD CONSTRAINT ns_members_org_id_user_id_key UNIQUE (org_id, user_id);


--
-- Name: ns_members ns_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_members
    ADD CONSTRAINT ns_members_pkey PRIMARY KEY (id);


--
-- Name: ns_notifications ns_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_notifications
    ADD CONSTRAINT ns_notifications_pkey PRIMARY KEY (id);


--
-- Name: ns_op_branches ns_op_branches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_op_branches
    ADD CONSTRAINT ns_op_branches_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_op_shifts ns_op_shifts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_op_shifts
    ADD CONSTRAINT ns_op_shifts_pkey PRIMARY KEY (id);


--
-- Name: ns_ops ns_ops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_ops
    ADD CONSTRAINT ns_ops_pkey PRIMARY KEY (id);


--
-- Name: ns_orgs ns_orgs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_orgs
    ADD CONSTRAINT ns_orgs_pkey PRIMARY KEY (id);


--
-- Name: ns_partners ns_partners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_partners
    ADD CONSTRAINT ns_partners_pkey PRIMARY KEY (id);


--
-- Name: ns_payments ns_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_payments
    ADD CONSTRAINT ns_payments_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_payroll_runs ns_payroll_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_payroll_runs
    ADD CONSTRAINT ns_payroll_runs_pkey PRIMARY KEY (id);


--
-- Name: ns_platform_settings ns_platform_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_platform_settings
    ADD CONSTRAINT ns_platform_settings_pkey PRIMARY KEY (id);


--
-- Name: ns_product_stock ns_product_stock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_product_stock
    ADD CONSTRAINT ns_product_stock_pkey PRIMARY KEY (id);


--
-- Name: ns_product_stock ns_product_stock_product_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_product_stock
    ADD CONSTRAINT ns_product_stock_product_id_branch_id_key UNIQUE (product_id, branch_id);


--
-- Name: ns_product_stock ns_product_stock_qty_nonneg; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.ns_product_stock
    ADD CONSTRAINT ns_product_stock_qty_nonneg CHECK ((qty >= (0)::numeric)) NOT VALID;


--
-- Name: ns_products ns_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_products
    ADD CONSTRAINT ns_products_pkey PRIMARY KEY (id);


--
-- Name: ns_project_activitys ns_project_activitys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_project_activitys
    ADD CONSTRAINT ns_project_activitys_pkey PRIMARY KEY (id);


--
-- Name: ns_projects ns_projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_projects
    ADD CONSTRAINT ns_projects_pkey PRIMARY KEY (id);


--
-- Name: ns_purchase_order_docs ns_purchase_order_docs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_order_docs
    ADD CONSTRAINT ns_purchase_order_docs_pkey PRIMARY KEY (id);


--
-- Name: ns_purchase_order_lines ns_purchase_order_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_order_lines
    ADD CONSTRAINT ns_purchase_order_lines_pkey PRIMARY KEY (id);


--
-- Name: ns_purchase_orders ns_purchase_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_orders
    ADD CONSTRAINT ns_purchase_orders_pkey PRIMARY KEY (id);


--
-- Name: ns_purchase_receipt_lines ns_purchase_receipt_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_receipt_lines
    ADD CONSTRAINT ns_purchase_receipt_lines_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_purchase_receipts ns_purchase_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_receipts
    ADD CONSTRAINT ns_purchase_receipts_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_purchase_return_lines ns_purchase_return_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_return_lines
    ADD CONSTRAINT ns_purchase_return_lines_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_purchase_returns ns_purchase_returns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_returns
    ADD CONSTRAINT ns_purchase_returns_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_quotations ns_quotations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_quotations
    ADD CONSTRAINT ns_quotations_pkey PRIMARY KEY (id);


--
-- Name: ns_reminders ns_reminders_org_id_invoice_id_kind_run_for_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_reminders
    ADD CONSTRAINT ns_reminders_org_id_invoice_id_kind_run_for_key UNIQUE (org_id, invoice_id, kind, run_for);


--
-- Name: ns_reminders ns_reminders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_reminders
    ADD CONSTRAINT ns_reminders_pkey PRIMARY KEY (id);


--
-- Name: ns_service_requests ns_service_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_service_requests
    ADD CONSTRAINT ns_service_requests_pkey PRIMARY KEY (id);


--
-- Name: ns_services ns_services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_services
    ADD CONSTRAINT ns_services_pkey PRIMARY KEY (id);


--
-- Name: ns_settings ns_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_settings
    ADD CONSTRAINT ns_settings_pkey PRIMARY KEY (id);


--
-- Name: ns_share_approvals ns_share_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_share_approvals
    ADD CONSTRAINT ns_share_approvals_pkey PRIMARY KEY (id);


--
-- Name: ns_share_links ns_share_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_share_links
    ADD CONSTRAINT ns_share_links_pkey PRIMARY KEY (id);


--
-- Name: ns_share_links ns_share_links_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_share_links
    ADD CONSTRAINT ns_share_links_token_hash_key UNIQUE (token_hash);


--
-- Name: ns_shifts ns_shifts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_shifts
    ADD CONSTRAINT ns_shifts_pkey PRIMARY KEY (id);


--
-- Name: ns_stock_movements ns_stock_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_stock_movements
    ADD CONSTRAINT ns_stock_movements_pkey PRIMARY KEY (id);


--
-- Name: ns_stock_moves ns_stock_moves_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_stock_moves
    ADD CONSTRAINT ns_stock_moves_pkey PRIMARY KEY (id);


--
-- Name: ns_subscriptions ns_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_subscriptions
    ADD CONSTRAINT ns_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: ns_tasks ns_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_tasks
    ADD CONSTRAINT ns_tasks_pkey PRIMARY KEY (id);


--
-- Name: ns_wo_work_orders ns_wo_work_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_wo_work_orders
    ADD CONSTRAINT ns_wo_work_orders_pkey PRIMARY KEY (org_id, id);


--
-- Name: ns_work_orders ns_work_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_work_orders
    ADD CONSTRAINT ns_work_orders_pkey PRIMARY KEY (id);


--
-- Name: ns_workflow_runs ns_workflow_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_workflow_runs
    ADD CONSTRAINT ns_workflow_runs_pkey PRIMARY KEY (id);


--
-- Name: ns_workflow_steps ns_workflow_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_workflow_steps
    ADD CONSTRAINT ns_workflow_steps_pkey PRIMARY KEY (id);


--
-- Name: ns_workflows ns_workflows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_workflows
    ADD CONSTRAINT ns_workflows_pkey PRIMARY KEY (id);


--
-- Name: ns_agent_runs_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_agent_runs_created_by_idx ON public.ns_agent_runs USING btree (created_by_user_id);


--
-- Name: ns_agent_runs_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_agent_runs_org_id_idx ON public.ns_agent_runs USING btree (org_id);


--
-- Name: ns_agent_runs_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_agent_runs_owner_user_id_idx ON public.ns_agent_runs USING btree (owner_user_id);


--
-- Name: ns_agent_runs_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_agent_runs_project_id_idx ON public.ns_agent_runs USING btree (project_id);


--
-- Name: ns_agent_runs_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_agent_runs_status_idx ON public.ns_agent_runs USING btree (status);


--
-- Name: ns_analysis_runs_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_analysis_runs_org_idx ON public.ns_analysis_runs USING btree (org_id);


--
-- Name: ns_analysis_runs_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_analysis_runs_project_idx ON public.ns_analysis_runs USING btree (project_id, "order");


--
-- Name: ns_approval_requests_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_approval_requests_created_by_idx ON public.ns_approval_requests USING btree (created_by_user_id);


--
-- Name: ns_approval_requests_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_approval_requests_org_id_idx ON public.ns_approval_requests USING btree (org_id);


--
-- Name: ns_approval_requests_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_approval_requests_project_id_idx ON public.ns_approval_requests USING btree (project_id);


--
-- Name: ns_approval_requests_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_approval_requests_status_idx ON public.ns_approval_requests USING btree (status);


--
-- Name: ns_approval_requests_workflow_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_approval_requests_workflow_id_idx ON public.ns_approval_requests USING btree (workflow_id);


--
-- Name: ns_approval_requests_workflow_run_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_approval_requests_workflow_run_id_idx ON public.ns_approval_requests USING btree (workflow_run_id);


--
-- Name: ns_aud_activity_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_aud_activity_at_idx ON public.ns_aud_activity USING btree (org_id, at DESC);


--
-- Name: ns_aud_activity_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_aud_activity_ref_idx ON public.ns_aud_activity USING btree (org_id, ref, at DESC);


--
-- Name: ns_blueprints_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_created_by_idx ON public.ns_blueprints USING btree (created_by_user_id);


--
-- Name: ns_blueprints_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_org_id_idx ON public.ns_blueprints USING btree (org_id);


--
-- Name: ns_blueprints_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_org_idx ON public.ns_blueprints USING btree (org_id);


--
-- Name: ns_blueprints_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_owner_user_id_idx ON public.ns_blueprints USING btree (owner_user_id);


--
-- Name: ns_blueprints_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_project_id_idx ON public.ns_blueprints USING btree (project_id);


--
-- Name: ns_blueprints_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_project_idx ON public.ns_blueprints USING btree (project_id, version DESC);


--
-- Name: ns_blueprints_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_blueprints_status_idx ON public.ns_blueprints USING btree (status);


--
-- Name: ns_business_goals_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_goals_created_by_idx ON public.ns_business_goals USING btree (created_by_user_id);


--
-- Name: ns_business_goals_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_goals_org_id_idx ON public.ns_business_goals USING btree (org_id);


--
-- Name: ns_business_goals_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_goals_status_idx ON public.ns_business_goals USING btree (status);


--
-- Name: ns_business_partners_id_org_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_business_partners_id_org_key ON public.ns_business_partners USING btree (id, org_id);


--
-- Name: ns_business_partners_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_partners_org_idx ON public.ns_business_partners USING btree (org_id, name);


--
-- Name: ns_business_partners_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_partners_type_idx ON public.ns_business_partners USING btree (org_id, type);


--
-- Name: ns_business_profiles_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_profiles_created_by_idx ON public.ns_business_profiles USING btree (created_by_user_id);


--
-- Name: ns_business_profiles_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_business_profiles_org_id_idx ON public.ns_business_profiles USING btree (org_id);


--
-- Name: ns_catalog_products_id_org_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_catalog_products_id_org_key ON public.ns_catalog_products USING btree (id, org_id);


--
-- Name: ns_catalog_products_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_catalog_products_org_idx ON public.ns_catalog_products USING btree (org_id, name);


--
-- Name: ns_catalog_products_sku_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_catalog_products_sku_idx ON public.ns_catalog_products USING btree (org_id, sku);


--
-- Name: ns_crm_leads_stage_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_crm_leads_stage_idx ON public.ns_crm_leads USING btree (org_id, stage);


--
-- Name: ns_files_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_files_org ON public.ns_files USING btree (org_id, created_at DESC);


--
-- Name: ns_hr_advances_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_hr_advances_org_idx ON public.ns_hr_advances USING btree (org_id, employee_id);


--
-- Name: ns_hr_employees_id_org_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_hr_employees_id_org_key ON public.ns_hr_employees USING btree (id, org_id);


--
-- Name: ns_hr_employees_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_hr_employees_org_idx ON public.ns_hr_employees USING btree (org_id, name);


--
-- Name: ns_hr_leaves_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_hr_leaves_org_idx ON public.ns_hr_leaves USING btree (org_id, employee_id);


--
-- Name: ns_hr_payroll_lines_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_hr_payroll_lines_run_idx ON public.ns_hr_payroll_lines USING btree (run_id, "position");


--
-- Name: ns_hr_payroll_runs_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_hr_payroll_runs_org_idx ON public.ns_hr_payroll_runs USING btree (org_id, run_date);


--
-- Name: ns_integrations_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_integrations_created_by_idx ON public.ns_integrations USING btree (created_by_user_id);


--
-- Name: ns_integrations_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_integrations_org_id_idx ON public.ns_integrations USING btree (org_id);


--
-- Name: ns_integrations_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_integrations_status_idx ON public.ns_integrations USING btree (status);


--
-- Name: ns_invoice_docs_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_docs_branch_idx ON public.ns_invoice_docs USING btree (org_id, branch_id);


--
-- Name: ns_invoice_docs_no_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_invoice_docs_no_uq ON public.ns_invoice_docs USING btree (org_id, doc_no) WHERE (doc_no IS NOT NULL);


--
-- Name: ns_invoice_docs_one_invoice_per_work_order; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_invoice_docs_one_invoice_per_work_order ON public.ns_invoice_docs USING btree (org_id, note) WHERE ((kind = 'sale'::text) AND (status <> 'cancelled'::text) AND (note ~~ 'أمر تشغيل #%'::text));


--
-- Name: ns_invoice_docs_one_receive_per_order; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_invoice_docs_one_receive_per_order ON public.ns_invoice_docs USING btree (org_id, note) WHERE ((kind = 'purchase'::text) AND (status <> 'cancelled'::text) AND (note IS NOT NULL));


--
-- Name: ns_invoice_docs_org_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_docs_org_date_idx ON public.ns_invoice_docs USING btree (org_id, doc_date DESC);


--
-- Name: ns_invoice_docs_org_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_docs_org_kind_idx ON public.ns_invoice_docs USING btree (org_id, kind, status, due_date);


--
-- Name: ns_invoice_docs_partner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_docs_partner_idx ON public.ns_invoice_docs USING btree (org_id, partner_id);


--
-- Name: ns_invoice_lines_invoice_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_lines_invoice_idx ON public.ns_invoice_lines USING btree (invoice_id, "position");


--
-- Name: ns_invoice_lines_org_prod_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_lines_org_prod_idx ON public.ns_invoice_lines USING btree (org_id, product_id);


--
-- Name: ns_invoice_reminders_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_reminders_created_by_idx ON public.ns_invoice_reminders USING btree (created_by_user_id);


--
-- Name: ns_invoice_reminders_invoice_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_reminders_invoice_id_idx ON public.ns_invoice_reminders USING btree (invoice_id);


--
-- Name: ns_invoice_reminders_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_reminders_org_id_idx ON public.ns_invoice_reminders USING btree (org_id);


--
-- Name: ns_invoice_reminders_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoice_reminders_status_idx ON public.ns_invoice_reminders USING btree (status);


--
-- Name: ns_invoices_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoices_created_by_idx ON public.ns_billing_invoices USING btree (created_by_user_id);


--
-- Name: ns_invoices_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoices_org_id_idx ON public.ns_billing_invoices USING btree (org_id);


--
-- Name: ns_invoices_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoices_owner_user_id_idx ON public.ns_billing_invoices USING btree (owner_user_id);


--
-- Name: ns_invoices_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoices_project_id_idx ON public.ns_billing_invoices USING btree (project_id);


--
-- Name: ns_invoices_quotation_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoices_quotation_id_idx ON public.ns_billing_invoices USING btree (quotation_id);


--
-- Name: ns_invoices_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_invoices_status_idx ON public.ns_billing_invoices USING btree (status);


--
-- Name: ns_journal_entries_org_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_journal_entries_org_date_idx ON public.ns_journal_entries USING btree (org_id, entry_date DESC);


--
-- Name: ns_journal_entries_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_journal_entries_ref_idx ON public.ns_journal_entries USING btree (org_id, ref);


--
-- Name: ns_journal_lines_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_journal_lines_entry_idx ON public.ns_journal_lines USING btree (entry_id, "position");


--
-- Name: ns_journal_lines_org_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_journal_lines_org_code_idx ON public.ns_journal_lines USING btree (org_id, code);


--
-- Name: ns_led_accounts_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_led_accounts_code_idx ON public.ns_led_accounts USING btree (org_id, code);


--
-- Name: ns_notifications_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_notifications_created_by_idx ON public.ns_biz_notifications USING btree (created_by_user_id);


--
-- Name: ns_notifications_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_notifications_owner_user_id_idx ON public.ns_biz_notifications USING btree (owner_user_id);


--
-- Name: ns_op_branches_id_org_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_op_branches_id_org_key ON public.ns_op_branches USING btree (id, org_id);


--
-- Name: ns_op_branches_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_op_branches_org_idx ON public.ns_op_branches USING btree (org_id, name);


--
-- Name: ns_op_shifts_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_op_shifts_org_idx ON public.ns_op_shifts USING btree (org_id, opened_at DESC);


--
-- Name: ns_payments_invoice; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_payments_invoice ON public.ns_payments USING btree (org_id, invoice_id);


--
-- Name: ns_payments_reconciled_ref; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_payments_reconciled_ref ON public.ns_payments USING btree (org_id, reconciled_ref) WHERE (reconciled_ref IS NOT NULL);


--
-- Name: ns_payments_reference_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_payments_reference_unique ON public.ns_payments USING btree (org_id, lower(btrim(reference))) WHERE ((reference IS NOT NULL) AND (length(btrim(reference)) > 0));


--
-- Name: ns_platform_settings_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_platform_settings_created_by_idx ON public.ns_platform_settings USING btree (created_by_user_id);


--
-- Name: ns_product_stock_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_product_stock_branch_idx ON public.ns_product_stock USING btree (org_id, branch_id);


--
-- Name: ns_product_stock_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_product_stock_org_idx ON public.ns_product_stock USING btree (org_id, product_id);


--
-- Name: ns_project_activitys_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_project_activitys_created_by_idx ON public.ns_project_activitys USING btree (created_by_user_id);


--
-- Name: ns_project_activitys_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_project_activitys_org_id_idx ON public.ns_project_activitys USING btree (org_id);


--
-- Name: ns_project_activitys_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_project_activitys_owner_user_id_idx ON public.ns_project_activitys USING btree (owner_user_id);


--
-- Name: ns_project_activitys_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_project_activitys_project_id_idx ON public.ns_project_activitys USING btree (project_id);


--
-- Name: ns_projects_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_projects_created_by_idx ON public.ns_projects USING btree (created_by_user_id);


--
-- Name: ns_projects_id_org_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_projects_id_org_uidx ON public.ns_projects USING btree (id, org_id);


--
-- Name: ns_projects_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_projects_org_id_idx ON public.ns_projects USING btree (org_id);


--
-- Name: ns_projects_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_projects_status_idx ON public.ns_projects USING btree (status);


--
-- Name: ns_purchase_order_docs_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_order_docs_org_idx ON public.ns_purchase_order_docs USING btree (org_id, ordered_on DESC);


--
-- Name: ns_purchase_order_docs_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_order_docs_status_idx ON public.ns_purchase_order_docs USING btree (org_id, status);


--
-- Name: ns_purchase_order_lines_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_order_lines_order_idx ON public.ns_purchase_order_lines USING btree (order_id, "position");


--
-- Name: ns_purchase_receipt_lines_receipt; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_receipt_lines_receipt ON public.ns_purchase_receipt_lines USING btree (org_id, receipt_id);


--
-- Name: ns_purchase_receipts_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_receipts_order ON public.ns_purchase_receipts USING btree (org_id, order_id);


--
-- Name: ns_purchase_return_lines_return; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_return_lines_return ON public.ns_purchase_return_lines USING btree (org_id, return_id);


--
-- Name: ns_purchase_returns_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_purchase_returns_order ON public.ns_purchase_returns USING btree (org_id, order_id);


--
-- Name: ns_quotations_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_quotations_created_by_idx ON public.ns_quotations USING btree (created_by_user_id);


--
-- Name: ns_quotations_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_quotations_org_id_idx ON public.ns_quotations USING btree (org_id);


--
-- Name: ns_quotations_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_quotations_owner_user_id_idx ON public.ns_quotations USING btree (owner_user_id);


--
-- Name: ns_quotations_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_quotations_project_id_idx ON public.ns_quotations USING btree (project_id);


--
-- Name: ns_quotations_service_request_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_quotations_service_request_id_idx ON public.ns_quotations USING btree (service_request_id);


--
-- Name: ns_quotations_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_quotations_status_idx ON public.ns_quotations USING btree (status);


--
-- Name: ns_service_requests_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_service_requests_created_by_idx ON public.ns_service_requests USING btree (created_by_user_id);


--
-- Name: ns_service_requests_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_service_requests_org_id_idx ON public.ns_service_requests USING btree (org_id);


--
-- Name: ns_service_requests_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_service_requests_owner_user_id_idx ON public.ns_service_requests USING btree (owner_user_id);


--
-- Name: ns_service_requests_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_service_requests_project_id_idx ON public.ns_service_requests USING btree (project_id);


--
-- Name: ns_service_requests_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_service_requests_status_idx ON public.ns_service_requests USING btree (status);


--
-- Name: ns_services_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_services_created_by_idx ON public.ns_services USING btree (created_by_user_id);


--
-- Name: ns_services_global_key_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_services_global_key_uidx ON public.ns_services USING btree (key) WHERE (org_id IS NULL);


--
-- Name: ns_services_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_services_org_id_idx ON public.ns_services USING btree (org_id);


--
-- Name: ns_services_org_key_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ns_services_org_key_uidx ON public.ns_services USING btree (org_id, key) WHERE (org_id IS NOT NULL);


--
-- Name: ns_stock_movements_org_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_stock_movements_org_date_idx ON public.ns_stock_movements USING btree (org_id, moved_on DESC);


--
-- Name: ns_stock_movements_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_stock_movements_product_idx ON public.ns_stock_movements USING btree (org_id, product_id);


--
-- Name: ns_subscriptions_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_subscriptions_created_by_idx ON public.ns_subscriptions USING btree (created_by_user_id);


--
-- Name: ns_subscriptions_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_subscriptions_org_id_idx ON public.ns_subscriptions USING btree (org_id);


--
-- Name: ns_subscriptions_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_subscriptions_owner_user_id_idx ON public.ns_subscriptions USING btree (owner_user_id);


--
-- Name: ns_subscriptions_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_subscriptions_project_id_idx ON public.ns_subscriptions USING btree (project_id);


--
-- Name: ns_subscriptions_quotation_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_subscriptions_quotation_id_idx ON public.ns_subscriptions USING btree (quotation_id);


--
-- Name: ns_subscriptions_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_subscriptions_status_idx ON public.ns_subscriptions USING btree (status);


--
-- Name: ns_tasks_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_tasks_created_by_idx ON public.ns_biz_tasks USING btree (created_by_user_id);


--
-- Name: ns_tasks_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_tasks_org_id_idx ON public.ns_biz_tasks USING btree (org_id);


--
-- Name: ns_tasks_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_tasks_project_id_idx ON public.ns_biz_tasks USING btree (project_id);


--
-- Name: ns_tasks_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_tasks_status_idx ON public.ns_biz_tasks USING btree (status);


--
-- Name: ns_tasks_workflow_run_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_tasks_workflow_run_id_idx ON public.ns_biz_tasks USING btree (workflow_run_id);


--
-- Name: ns_wo_work_orders_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_wo_work_orders_status_idx ON public.ns_wo_work_orders USING btree (org_id, status);


--
-- Name: ns_workflow_runs_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_runs_created_by_idx ON public.ns_workflow_runs USING btree (created_by_user_id);


--
-- Name: ns_workflow_runs_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_runs_org_id_idx ON public.ns_workflow_runs USING btree (org_id);


--
-- Name: ns_workflow_runs_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_runs_project_id_idx ON public.ns_workflow_runs USING btree (project_id);


--
-- Name: ns_workflow_runs_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_runs_status_idx ON public.ns_workflow_runs USING btree (status);


--
-- Name: ns_workflow_runs_workflow_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_runs_workflow_id_idx ON public.ns_workflow_runs USING btree (workflow_id);


--
-- Name: ns_workflow_steps_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_steps_created_by_idx ON public.ns_workflow_steps USING btree (created_by_user_id);


--
-- Name: ns_workflow_steps_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_steps_org_id_idx ON public.ns_workflow_steps USING btree (org_id);


--
-- Name: ns_workflow_steps_run_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_steps_run_id_idx ON public.ns_workflow_steps USING btree (run_id);


--
-- Name: ns_workflow_steps_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_steps_status_idx ON public.ns_workflow_steps USING btree (status);


--
-- Name: ns_workflow_steps_workflow_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflow_steps_workflow_id_idx ON public.ns_workflow_steps USING btree (workflow_id);


--
-- Name: ns_workflows_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflows_created_by_idx ON public.ns_workflows USING btree (created_by_user_id);


--
-- Name: ns_workflows_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflows_org_id_idx ON public.ns_workflows USING btree (org_id);


--
-- Name: ns_workflows_owner_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflows_owner_user_id_idx ON public.ns_workflows USING btree (owner_user_id);


--
-- Name: ns_workflows_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflows_project_id_idx ON public.ns_workflows USING btree (project_id);


--
-- Name: ns_workflows_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ns_workflows_status_idx ON public.ns_workflows USING btree (status);


--
-- Name: ns_accounts ns_accounts_led_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_accounts_led_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_accounts FOR EACH ROW EXECUTE FUNCTION public.ns_accounts_led_sync();


--
-- Name: ns_accounts ns_accounts_led_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_accounts_led_unsync_trg AFTER DELETE ON public.ns_accounts FOR EACH ROW EXECUTE FUNCTION public.ns_accounts_led_unsync();


--
-- Name: ns_activity ns_activity_misc_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_activity_misc_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_activity FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_sync('activity');


--
-- Name: ns_activity ns_activity_misc_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_activity_misc_unsync_trg AFTER DELETE ON public.ns_activity FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_unsync('activity');


--
-- Name: ns_advances ns_advances_employee_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_advances_employee_guard BEFORE INSERT OR UPDATE ON public.ns_advances FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_employee_guard();


--
-- Name: ns_advances ns_advances_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_advances_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_advances FOR EACH ROW EXECUTE FUNCTION public.ns_advances_sync();


--
-- Name: ns_analysis_runs ns_analysis_runs_project_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_analysis_runs_project_guard BEFORE INSERT OR UPDATE ON public.ns_analysis_runs FOR EACH ROW EXECUTE FUNCTION public.ns_analysis_project_guard();


--
-- Name: ns_attendance ns_attendance_employee_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_attendance_employee_guard BEFORE INSERT OR UPDATE ON public.ns_attendance FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_employee_guard();


--
-- Name: ns_blueprints ns_blueprints_project_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_blueprints_project_guard BEFORE INSERT OR UPDATE ON public.ns_blueprints FOR EACH ROW EXECUTE FUNCTION public.ns_analysis_project_guard();


--
-- Name: ns_branches ns_branches_op_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_branches_op_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_branches FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_sync('branches');


--
-- Name: ns_branches ns_branches_op_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_branches_op_unsync_trg AFTER DELETE ON public.ns_branches FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_unsync('branches');


--
-- Name: ns_company_settings ns_company_settings_misc_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_company_settings_misc_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_company_settings FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_sync('companySettings');


--
-- Name: ns_company_settings ns_company_settings_misc_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_company_settings_misc_unsync_trg AFTER DELETE ON public.ns_company_settings FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_unsync('companySettings');


--
-- Name: ns_employees ns_employees_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_employees_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_employees FOR EACH ROW EXECUTE FUNCTION public.ns_employees_sync();


--
-- Name: ns_hr_advances ns_hr_advances_typed_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_hr_advances_typed_ref_guard BEFORE INSERT OR UPDATE ON public.ns_hr_advances FOR EACH ROW EXECUTE FUNCTION public.ns_typed_ref_guard('employee_id:ns_hr_employees');


--
-- Name: ns_hr_employees ns_hr_employees_delete_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_hr_employees_delete_guard BEFORE DELETE ON public.ns_hr_employees FOR EACH ROW EXECUTE FUNCTION public.ns_ref_delete_guard('ns_hr_leaves:employee_id', 'ns_hr_advances:employee_id', 'ns_hr_payroll_lines:employee_id');


--
-- Name: ns_hr_leaves ns_hr_leaves_typed_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_hr_leaves_typed_ref_guard BEFORE INSERT OR UPDATE ON public.ns_hr_leaves FOR EACH ROW EXECUTE FUNCTION public.ns_typed_ref_guard('employee_id:ns_hr_employees');


--
-- Name: ns_invoice_docs ns_invoice_docs_no_delete_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_invoice_docs_no_delete_trg BEFORE DELETE ON public.ns_invoice_docs FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_docs_no_delete();


--
-- Name: ns_invoice_docs ns_invoice_docs_number_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_invoice_docs_number_trg BEFORE INSERT ON public.ns_invoice_docs FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_docs_number();


--
-- Name: ns_invoice_docs ns_invoice_docs_return_cap; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_invoice_docs_return_cap AFTER INSERT OR UPDATE ON public.ns_invoice_docs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_return_cap_guard();


--
-- Name: ns_invoice_docs ns_invoice_docs_shift_open_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_invoice_docs_shift_open_trg BEFORE INSERT OR UPDATE OF shift_id ON public.ns_invoice_docs FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_docs_shift_open();


--
-- Name: ns_invoice_reminders ns_invoice_reminders_invoice_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_invoice_reminders_invoice_guard BEFORE INSERT OR UPDATE OF invoice_id, org_id ON public.ns_invoice_reminders FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_reminder_invoice_guard();


--
-- Name: ns_invoices ns_invoices_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_invoices_ref_guard AFTER INSERT OR UPDATE ON public.ns_invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('partnerId:ns_business_partners,branchId:ns_op_branches,shiftId:ns_shifts');


--
-- Name: ns_journal_entries ns_journal_period_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_journal_period_guard BEFORE INSERT OR UPDATE OF entry_date ON public.ns_journal_entries FOR EACH ROW EXECUTE FUNCTION public.ns_journal_period_guard();


--
-- Name: ns_leads ns_leads_crm_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_leads_crm_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_leads FOR EACH ROW EXECUTE FUNCTION public.ns_leads_crm_sync();


--
-- Name: ns_leads ns_leads_crm_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_leads_crm_unsync_trg AFTER DELETE ON public.ns_leads FOR EACH ROW EXECUTE FUNCTION public.ns_leads_crm_unsync();


--
-- Name: ns_leads ns_leads_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_leads_ref_guard AFTER INSERT OR UPDATE ON public.ns_leads DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('partnerId:ns_business_partners');


--
-- Name: ns_leaves ns_leaves_employee_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_leaves_employee_guard BEFORE INSERT OR UPDATE ON public.ns_leaves FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_employee_guard();


--
-- Name: ns_leaves ns_leaves_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_leaves_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_leaves FOR EACH ROW EXECUTE FUNCTION public.ns_leaves_sync();


--
-- Name: ns_op_branches ns_op_branches_delete_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_op_branches_delete_guard BEFORE DELETE ON public.ns_op_branches FOR EACH ROW EXECUTE FUNCTION public.ns_ref_delete_guard('ns_stock_movements:branch_id');


--
-- Name: ns_partners ns_partners_delete_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_partners_delete_guard BEFORE DELETE ON public.ns_partners FOR EACH ROW EXECUTE FUNCTION public.ns_ref_delete_guard('ns_wo_work_orders:customer_id');


--
-- Name: ns_partners ns_partners_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_partners_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_partners FOR EACH ROW EXECUTE FUNCTION public.ns_partners_sync();


--
-- Name: ns_payments ns_payment_activity_t; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_payment_activity_t AFTER INSERT ON public.ns_payments FOR EACH ROW EXECUTE FUNCTION public.ns_payment_activity();


--
-- Name: ns_payments ns_payment_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_payment_guard BEFORE INSERT OR UPDATE OF amount ON public.ns_payments FOR EACH ROW EXECUTE FUNCTION public.ns_payment_guard();


--
-- Name: ns_payments ns_payment_reconcile_once; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_payment_reconcile_once BEFORE UPDATE ON public.ns_payments FOR EACH ROW EXECUTE FUNCTION public.ns_payment_reconcile_once();


--
-- Name: ns_payroll_runs ns_payroll_runs_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_payroll_runs_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.ns_payroll_runs_sync();


--
-- Name: ns_payroll_runs ns_payroll_runs_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_payroll_runs_unsync_trg AFTER DELETE ON public.ns_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.ns_payroll_runs_unsync();


--
-- Name: ns_hr_payroll_runs ns_payroll_status_activity_t; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_payroll_status_activity_t AFTER UPDATE OF status ON public.ns_hr_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('payroll');


--
-- Name: ns_purchase_order_docs ns_po_status_activity_t; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_po_status_activity_t AFTER UPDATE OF status ON public.ns_purchase_order_docs FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('purchase_order');


--
-- Name: ns_products ns_products_delete_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_products_delete_guard BEFORE DELETE ON public.ns_products FOR EACH ROW EXECUTE FUNCTION public.ns_ref_delete_guard('ns_stock_movements:product_id');


--
-- Name: ns_products ns_products_sync_catalog_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_products_sync_catalog_trg AFTER INSERT OR UPDATE OF data ON public.ns_products FOR EACH ROW EXECUTE FUNCTION public.ns_products_sync_catalog();


--
-- Name: ns_products ns_products_sync_stock_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_products_sync_stock_trg AFTER INSERT OR UPDATE OF data ON public.ns_products FOR EACH ROW EXECUTE FUNCTION public.ns_products_sync_stock();


--
-- Name: ns_projects ns_project_status_activity_t; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_project_status_activity_t AFTER UPDATE OF status ON public.ns_projects FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('project');


--
-- Name: ns_purchase_order_lines ns_purchase_order_line_lock; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_purchase_order_line_lock BEFORE INSERT OR DELETE OR UPDATE ON public.ns_purchase_order_lines FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_order_line_lock();


--
-- Name: ns_purchase_order_docs ns_purchase_order_total_lock; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_purchase_order_total_lock BEFORE UPDATE ON public.ns_purchase_order_docs FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_order_total_lock();


--
-- Name: ns_purchase_orders ns_purchase_orders_delete_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_purchase_orders_delete_trg AFTER DELETE ON public.ns_purchase_orders FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_orders_delete_sync();


--
-- Name: ns_purchase_orders ns_purchase_orders_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_purchase_orders_ref_guard AFTER INSERT OR UPDATE ON public.ns_purchase_orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('partnerId:ns_business_partners,branchId:ns_op_branches');


--
-- Name: ns_purchase_orders ns_purchase_orders_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_purchase_orders_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_purchase_orders FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_orders_sync();


--
-- Name: ns_quotations ns_quotation_status_activity_t; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_quotation_status_activity_t AFTER UPDATE OF status ON public.ns_quotations FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('quotation');


--
-- Name: ns_reminders ns_reminders_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_reminders_ref_guard AFTER INSERT OR UPDATE ON public.ns_reminders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('invoiceId:ns_invoice_docs');


--
-- Name: ns_shifts ns_shifts_op_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_shifts_op_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_shifts FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_sync('shifts');


--
-- Name: ns_shifts ns_shifts_op_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_shifts_op_unsync_trg AFTER DELETE ON public.ns_shifts FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_unsync('shifts');


--
-- Name: ns_shifts ns_shifts_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_shifts_ref_guard AFTER INSERT OR UPDATE ON public.ns_shifts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('branchId:ns_op_branches');


--
-- Name: ns_stock_movements ns_stock_movements_typed_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_stock_movements_typed_ref_guard BEFORE INSERT OR UPDATE ON public.ns_stock_movements FOR EACH ROW EXECUTE FUNCTION public.ns_typed_ref_guard('product_id:ns_catalog_products');


--
-- Name: ns_stock_moves ns_stock_moves_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_stock_moves_ref_guard AFTER INSERT OR UPDATE ON public.ns_stock_moves DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('productId:ns_catalog_products,branchId:ns_op_branches');


--
-- Name: ns_stock_moves ns_stock_moves_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_stock_moves_sync_trg AFTER INSERT ON public.ns_stock_moves FOR EACH ROW EXECUTE FUNCTION public.ns_stock_moves_sync();


--
-- Name: ns_accounts ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_accounts FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_activity ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_activity FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_advances ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_advances FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_attendance ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_attendance FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_backups ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_backups FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_branches ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_branches FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_company_settings ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_company_settings FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_employees ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_employees FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_invites ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_invites FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_invoices ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_invoices FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_journals ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_journals FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_leads ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_leads FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_leaves ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_leaves FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_ledger ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_ledger FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_members ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_members FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_notifications ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_notifications FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_orgs ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_orgs FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_partners ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_partners FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_payroll_runs ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_products ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_products FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_purchase_orders ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_purchase_orders FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_settings ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_settings FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_shifts ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_shifts FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_stock_moves ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_stock_moves FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_tasks ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_tasks FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_work_orders ns_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_touch BEFORE UPDATE ON public.ns_work_orders FOR EACH ROW EXECUTE FUNCTION public.ns_touch();


--
-- Name: ns_wo_work_orders ns_wo_work_orders_typed_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_wo_work_orders_typed_ref_guard BEFORE INSERT OR UPDATE ON public.ns_wo_work_orders FOR EACH ROW EXECUTE FUNCTION public.ns_typed_ref_guard('customer_id:ns_business_partners');


--
-- Name: ns_work_orders ns_work_orders_misc_sync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_work_orders_misc_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_work_orders FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_sync('workOrders');


--
-- Name: ns_work_orders ns_work_orders_misc_unsync_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ns_work_orders_misc_unsync_trg AFTER DELETE ON public.ns_work_orders FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_unsync('workOrders');


--
-- Name: ns_work_orders ns_work_orders_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER ns_work_orders_ref_guard AFTER INSERT OR UPDATE ON public.ns_work_orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard('partnerId:ns_business_partners,invoiceId:ns_invoice_docs');


--
-- Name: ns_hr_advances ns_hr_advances_employee_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_advances
    ADD CONSTRAINT ns_hr_advances_employee_fk FOREIGN KEY (employee_id, org_id) REFERENCES public.ns_hr_employees(id, org_id) ON DELETE RESTRICT;


--
-- Name: ns_hr_leaves ns_hr_leaves_employee_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_leaves
    ADD CONSTRAINT ns_hr_leaves_employee_fk FOREIGN KEY (employee_id, org_id) REFERENCES public.ns_hr_employees(id, org_id) ON DELETE RESTRICT;


--
-- Name: ns_hr_payroll_lines ns_hr_payroll_lines_employee_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_payroll_lines
    ADD CONSTRAINT ns_hr_payroll_lines_employee_fk FOREIGN KEY (employee_id, org_id) REFERENCES public.ns_hr_employees(id, org_id) ON DELETE RESTRICT;


--
-- Name: ns_hr_payroll_lines ns_hr_payroll_lines_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_hr_payroll_lines
    ADD CONSTRAINT ns_hr_payroll_lines_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.ns_hr_payroll_runs(id) ON DELETE CASCADE;


--
-- Name: ns_invoice_docs ns_invoice_docs_branch_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_docs
    ADD CONSTRAINT ns_invoice_docs_branch_fk FOREIGN KEY (branch_id, org_id) REFERENCES public.ns_op_branches(id, org_id) ON DELETE RESTRICT NOT VALID;


--
-- Name: ns_invoice_docs ns_invoice_docs_partner_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_docs
    ADD CONSTRAINT ns_invoice_docs_partner_fk FOREIGN KEY (partner_id, org_id) REFERENCES public.ns_business_partners(id, org_id) ON DELETE RESTRICT NOT VALID;


--
-- Name: ns_invoice_lines ns_invoice_lines_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_invoice_lines
    ADD CONSTRAINT ns_invoice_lines_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.ns_invoice_docs(id) ON DELETE CASCADE;


--
-- Name: ns_journal_lines ns_journal_lines_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_journal_lines
    ADD CONSTRAINT ns_journal_lines_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.ns_journal_entries(id) ON DELETE CASCADE;


--
-- Name: ns_members ns_members_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_members
    ADD CONSTRAINT ns_members_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.ns_orgs(id) ON DELETE CASCADE;


--
-- Name: ns_purchase_order_docs ns_purchase_order_docs_supplier_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_order_docs
    ADD CONSTRAINT ns_purchase_order_docs_supplier_fk FOREIGN KEY (supplier_id, org_id) REFERENCES public.ns_business_partners(id, org_id) ON DELETE RESTRICT;


--
-- Name: ns_purchase_order_lines ns_purchase_order_lines_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_purchase_order_lines
    ADD CONSTRAINT ns_purchase_order_lines_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.ns_purchase_order_docs(id) ON DELETE CASCADE;


--
-- Name: ns_quotations ns_quotations_project_in_org; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_quotations
    ADD CONSTRAINT ns_quotations_project_in_org FOREIGN KEY (project_id, org_id) REFERENCES public.ns_projects(id, org_id) ON UPDATE CASCADE;


--
-- Name: ns_share_approvals ns_share_approvals_link_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_share_approvals
    ADD CONSTRAINT ns_share_approvals_link_id_fkey FOREIGN KEY (link_id) REFERENCES public.ns_share_links(id) ON DELETE CASCADE;


--
-- Name: ns_stock_movements ns_stock_movements_product_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_stock_movements
    ADD CONSTRAINT ns_stock_movements_product_fk FOREIGN KEY (product_id, org_id) REFERENCES public.ns_catalog_products(id, org_id) ON DELETE RESTRICT;


--
-- Name: ns_wo_work_orders ns_wo_work_orders_customer_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ns_wo_work_orders
    ADD CONSTRAINT ns_wo_work_orders_customer_fk FOREIGN KEY (customer_id, org_id) REFERENCES public.ns_business_partners(id, org_id) ON DELETE RESTRICT;


--
-- Name: ns_invites inv_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inv_delete ON public.ns_invites FOR DELETE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invites inv_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inv_insert ON public.ns_invites FOR INSERT WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invites inv_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inv_select ON public.ns_invites FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invites inv_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inv_update ON public.ns_invites FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_members mem_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mem_delete ON public.ns_members FOR DELETE USING ((org_id IN ( SELECT ns_orgs.id
   FROM public.ns_orgs
  WHERE (ns_orgs.owner_id = auth.uid()))));


--
-- Name: ns_members mem_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mem_insert_owner ON public.ns_members FOR INSERT WITH CHECK (((role = 'owner'::text) AND (org_id IN ( SELECT ns_orgs.id
   FROM public.ns_orgs
  WHERE (ns_orgs.owner_id = auth.uid())))));


--
-- Name: ns_members mem_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mem_select ON public.ns_members FOR SELECT USING (((user_id = auth.uid()) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_members mem_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mem_update ON public.ns_members FOR UPDATE USING ((org_id IN ( SELECT ns_orgs.id
   FROM public.ns_orgs
  WHERE (ns_orgs.owner_id = auth.uid()))));


--
-- Name: ns_accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_activity; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_activity ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_advances; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_advances ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_agent_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_agent_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_agent_runs ns_agent_runs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_agent_runs_read ON public.ns_agent_runs FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_agent_runs ns_agent_runs_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_agent_runs_write ON public.ns_agent_runs USING (false) WITH CHECK (false);


--
-- Name: ns_ai_usage; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_ai_usage ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_analysis_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_analysis_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_analysis_runs ns_analysis_runs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_analysis_runs_read ON public.ns_analysis_runs FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_analysis_runs ns_analysis_runs_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_analysis_runs_write ON public.ns_analysis_runs USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_approval_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_approval_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_approval_requests ns_approval_requests_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_approval_requests_read ON public.ns_approval_requests FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_approval_requests ns_approval_requests_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_approval_requests_write ON public.ns_approval_requests FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_attendance; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_attendance ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_aud_activity; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_aud_activity ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_aud_activity ns_aud_activity_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_aud_activity_read ON public.ns_aud_activity FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_aud_activity ns_aud_activity_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_aud_activity_write ON public.ns_aud_activity USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_backups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_backups ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_billing_invoices; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_billing_invoices ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_biz_notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_biz_notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_biz_tasks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_biz_tasks ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_blueprints; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_blueprints ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_blueprints ns_blueprints_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_blueprints_read ON public.ns_blueprints FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_blueprints ns_blueprints_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_blueprints_write ON public.ns_blueprints USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_branches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_branches ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_business_goals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_business_goals ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_business_goals ns_business_goals_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_business_goals_read ON public.ns_business_goals FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_business_goals ns_business_goals_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_business_goals_write ON public.ns_business_goals USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_business_partners; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_business_partners ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_business_partners ns_business_partners_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_business_partners_read ON public.ns_business_partners FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_business_partners ns_business_partners_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_business_partners_write ON public.ns_business_partners USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_business_profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_business_profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_business_profiles ns_business_profiles_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_business_profiles_read ON public.ns_business_profiles FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_business_profiles ns_business_profiles_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_business_profiles_write ON public.ns_business_profiles USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_catalog_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_catalog_products ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_catalog_products ns_catalog_products_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_catalog_products_read ON public.ns_catalog_products FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_catalog_products ns_catalog_products_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_catalog_products_write ON public.ns_catalog_products USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_closed_periods; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_closed_periods ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_closed_periods ns_closed_periods_org; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_closed_periods_org ON public.ns_closed_periods USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_co_company_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_co_company_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_co_company_settings ns_co_company_settings_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_co_company_settings_read ON public.ns_co_company_settings FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_co_company_settings ns_co_company_settings_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_co_company_settings_write ON public.ns_co_company_settings USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_company_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_company_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_crm_leads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_crm_leads ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_crm_leads ns_crm_leads_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_crm_leads_read ON public.ns_crm_leads FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_crm_leads ns_crm_leads_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_crm_leads_write ON public.ns_crm_leads USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_accounts ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_accounts FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_advances ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_advances FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_attendance ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_attendance FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_backups ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_backups FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_branches ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_branches FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_company_settings ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_company_settings FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_employees ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_employees FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_files ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_files FOR DELETE USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_invoices ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_invoices FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_journals ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_journals FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_leads ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_leads FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_leaves ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_leaves FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_ledger ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_ledger FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_notifications ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_notifications FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_partners ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_partners FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_payroll_runs ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_payroll_runs FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_products ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_products FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_purchase_orders ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_purchase_orders FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_share_links ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_share_links FOR DELETE USING ((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)));


--
-- Name: ns_shifts ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_shifts FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_stock_moves ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_stock_moves FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_tasks ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_tasks FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_work_orders ns_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_delete ON public.ns_work_orders FOR DELETE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_employees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_employees ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_files; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_files ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_hr_advances; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_hr_advances ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_hr_advances ns_hr_advances_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_advances_read ON public.ns_hr_advances FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_advances ns_hr_advances_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_advances_write ON public.ns_hr_advances USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_employees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_hr_employees ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_hr_employees ns_hr_employees_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_employees_read ON public.ns_hr_employees FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_employees ns_hr_employees_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_employees_write ON public.ns_hr_employees USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_leaves; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_hr_leaves ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_hr_leaves ns_hr_leaves_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_leaves_read ON public.ns_hr_leaves FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_leaves ns_hr_leaves_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_leaves_write ON public.ns_hr_leaves USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_payroll_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_hr_payroll_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_hr_payroll_lines ns_hr_payroll_lines_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_payroll_lines_read ON public.ns_hr_payroll_lines FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_payroll_lines ns_hr_payroll_lines_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_payroll_lines_write ON public.ns_hr_payroll_lines USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_payroll_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_hr_payroll_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_hr_payroll_runs ns_hr_payroll_runs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_payroll_runs_read ON public.ns_hr_payroll_runs FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_hr_payroll_runs ns_hr_payroll_runs_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_hr_payroll_runs_write ON public.ns_hr_payroll_runs USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_accounts ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_accounts FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_activity ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_activity FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_advances ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_advances FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_attendance ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_attendance FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_backups ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_backups FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_branches ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_branches FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_company_settings ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_company_settings FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_employees ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_employees FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_files ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_files FOR INSERT WITH CHECK ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_invoices ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_invoices FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant,cashier,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_journals ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_journals FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_leads ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_leads FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_leaves ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_leaves FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_ledger ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_ledger FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_notifications ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_notifications FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,cashier,warehouse,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_partners ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_partners FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant,cashier,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_payroll_runs ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_payroll_runs FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_products ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_products FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_purchase_orders ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_purchase_orders FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_share_links ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_share_links FOR INSERT WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,sales,accountant}'::text[]) AS ns_orgs_with_roles)));


--
-- Name: ns_shifts ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_shifts FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,cashier}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_stock_moves ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_stock_moves FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,cashier,warehouse,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_tasks ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_tasks FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_work_orders ns_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_insert ON public.ns_work_orders FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,sales,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_integrations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_integrations ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_integrations ns_integrations_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_integrations_read ON public.ns_integrations FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_integrations ns_integrations_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_integrations_write ON public.ns_integrations USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invites; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_invites ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_invoice_docs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_invoice_docs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_invoice_docs ns_invoice_docs_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_docs_delete ON public.ns_invoice_docs FOR DELETE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invoice_docs ns_invoice_docs_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_docs_insert ON public.ns_invoice_docs FOR INSERT WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invoice_docs ns_invoice_docs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_docs_read ON public.ns_invoice_docs FOR SELECT USING (((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)) AND (((COALESCE(kind, ''::text) = 'sale'::text) AND (org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles))) OR ((COALESCE(kind, ''::text) <> 'sale'::text) AND (org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'warehouse'::text]) AS ns_orgs_with_roles))))));


--
-- Name: ns_invoice_docs ns_invoice_docs_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_docs_update ON public.ns_invoice_docs FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invoice_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_invoice_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_invoice_lines ns_invoice_lines_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_lines_delete ON public.ns_invoice_lines FOR DELETE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invoice_lines ns_invoice_lines_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_lines_insert ON public.ns_invoice_lines FOR INSERT WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invoice_lines ns_invoice_lines_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_lines_read ON public.ns_invoice_lines FOR SELECT USING (((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)) AND (EXISTS ( SELECT 1
   FROM public.ns_invoice_docs d
  WHERE ((d.id = ns_invoice_lines.invoice_id) AND (d.org_id = ns_invoice_lines.org_id))))));


--
-- Name: ns_invoice_lines ns_invoice_lines_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_lines_update ON public.ns_invoice_lines FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_invoice_reminders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_invoice_reminders ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_invoice_reminders ns_invoice_reminders_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_reminders_read ON public.ns_invoice_reminders FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_invoice_reminders ns_invoice_reminders_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_reminders_write ON public.ns_invoice_reminders USING (false) WITH CHECK (false);


--
-- Name: ns_invoice_series; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_invoice_series ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_invoice_series ns_invoice_series_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_series_read ON public.ns_invoice_series FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_invoice_series ns_invoice_series_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoice_series_write ON public.ns_invoice_series USING (false) WITH CHECK (false);


--
-- Name: ns_invoices; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_invoices ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_billing_invoices ns_invoices_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoices_read ON public.ns_billing_invoices FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_billing_invoices ns_invoices_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_invoices_write ON public.ns_billing_invoices USING (false) WITH CHECK (false);


--
-- Name: ns_journal_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_journal_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_journal_entries ns_journal_entries_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_journal_entries_read ON public.ns_journal_entries FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_journal_entries ns_journal_entries_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_journal_entries_write ON public.ns_journal_entries USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_journal_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_journal_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_journal_lines ns_journal_lines_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_journal_lines_read ON public.ns_journal_lines FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_journal_lines ns_journal_lines_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_journal_lines_write ON public.ns_journal_lines USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_journals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_journals ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_leads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_leads ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_leaves; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_leaves ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_led_accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_led_accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_led_accounts ns_led_accounts_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_led_accounts_read ON public.ns_led_accounts FOR SELECT USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_led_accounts ns_led_accounts_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_led_accounts_write ON public.ns_led_accounts USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_ledger; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_ledger ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_members ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_biz_notifications ns_notifications_member_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_notifications_member_insert ON public.ns_biz_notifications FOR INSERT WITH CHECK (((owner_user_id = auth.uid()) AND ((org_id IS NULL) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)))));


--
-- Name: ns_biz_notifications ns_notifications_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_notifications_read ON public.ns_biz_notifications FOR SELECT USING ((owner_user_id = auth.uid()));


--
-- Name: ns_biz_notifications ns_notifications_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_notifications_write ON public.ns_biz_notifications FOR UPDATE USING ((owner_user_id = auth.uid())) WITH CHECK ((owner_user_id = auth.uid()));


--
-- Name: ns_op_branches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_op_branches ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_op_branches ns_op_branches_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_op_branches_read ON public.ns_op_branches FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_op_branches ns_op_branches_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_op_branches_write ON public.ns_op_branches USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_op_shifts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_op_shifts ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_op_shifts ns_op_shifts_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_op_shifts_read ON public.ns_op_shifts FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_op_shifts ns_op_shifts_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_op_shifts_write ON public.ns_op_shifts USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_ops; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_ops ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_orgs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_orgs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_settings ns_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_own ON public.ns_settings USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));


--
-- Name: ns_partners; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_partners ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_payments ns_payments_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_payments_read ON public.ns_payments FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_payments ns_payments_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_payments_write ON public.ns_payments USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_payroll_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_payroll_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_platform_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_platform_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_platform_settings ns_platform_settings_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_platform_settings_read ON public.ns_platform_settings FOR SELECT USING (false);


--
-- Name: ns_platform_settings ns_platform_settings_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_platform_settings_write ON public.ns_platform_settings USING (false) WITH CHECK (false);


--
-- Name: ns_product_stock; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_product_stock ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_product_stock ns_product_stock_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_product_stock_read ON public.ns_product_stock FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_product_stock ns_product_stock_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_product_stock_write ON public.ns_product_stock USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'cashier'::text, 'warehouse'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'cashier'::text, 'warehouse'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_products ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_project_activitys; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_project_activitys ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_project_activitys ns_project_activitys_append; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_project_activitys_append ON public.ns_project_activitys FOR INSERT WITH CHECK ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_project_activitys ns_project_activitys_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_project_activitys_read ON public.ns_project_activitys FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_projects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_projects ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_projects ns_projects_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_projects_read ON public.ns_projects FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_projects ns_projects_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_projects_write ON public.ns_projects USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))) WITH CHECK (((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)) AND (created_by_user_id = auth.uid())));


--
-- Name: ns_purchase_order_docs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_order_docs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_order_docs ns_purchase_order_docs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_order_docs_read ON public.ns_purchase_order_docs FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_purchase_order_docs ns_purchase_order_docs_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_order_docs_write ON public.ns_purchase_order_docs USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_purchase_order_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_order_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_order_lines ns_purchase_order_lines_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_order_lines_read ON public.ns_purchase_order_lines FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_purchase_order_lines ns_purchase_order_lines_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_order_lines_write ON public.ns_purchase_order_lines USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_purchase_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_receipt_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_receipt_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_receipt_lines ns_purchase_receipt_lines_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_receipt_lines_read ON public.ns_purchase_receipt_lines FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_purchase_receipt_lines ns_purchase_receipt_lines_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_receipt_lines_write ON public.ns_purchase_receipt_lines USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_purchase_receipts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_receipts ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_receipts ns_purchase_receipts_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_receipts_read ON public.ns_purchase_receipts FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_purchase_receipts ns_purchase_receipts_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_receipts_write ON public.ns_purchase_receipts USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_purchase_return_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_return_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_return_lines ns_purchase_return_lines_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_return_lines_read ON public.ns_purchase_return_lines FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_purchase_return_lines ns_purchase_return_lines_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_return_lines_write ON public.ns_purchase_return_lines USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_purchase_returns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_purchase_returns ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_purchase_returns ns_purchase_returns_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_returns_read ON public.ns_purchase_returns FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_purchase_returns ns_purchase_returns_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_purchase_returns_write ON public.ns_purchase_returns USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'warehouse'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_quotations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_quotations ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_quotations ns_quotations_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_quotations_read ON public.ns_quotations FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_quotations ns_quotations_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_quotations_write ON public.ns_quotations USING (false) WITH CHECK (false);


--
-- Name: ns_reminders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_reminders ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_accounts ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_accounts FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_activity ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_activity FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_advances ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_advances FOR SELECT USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_attendance ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_attendance FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_backups ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_backups FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_biz_notifications ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_biz_notifications FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_branches ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_branches FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_company_settings ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_company_settings FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_employees ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_employees FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_files ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_files FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_invoices ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_invoices FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_journals ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_journals FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_leads ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_leads FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_leaves ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_leaves FOR SELECT USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_ledger ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_ledger FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_notifications ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_notifications FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_partners ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_partners FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_payroll_runs ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_payroll_runs FOR SELECT USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_products ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_products FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_purchase_orders ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_purchase_orders FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_reminders ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_reminders FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_share_approvals ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_share_approvals FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_share_links ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_share_links FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_shifts ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_shifts FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_stock_moves ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_stock_moves FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_tasks ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_tasks FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_work_orders ns_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_select ON public.ns_work_orders FOR SELECT USING ((((org_id IS NULL) AND (user_id = auth.uid())) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_service_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_service_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_service_requests ns_service_requests_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_service_requests_read ON public.ns_service_requests FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_service_requests ns_service_requests_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_service_requests_write ON public.ns_service_requests FOR INSERT WITH CHECK (((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)) AND (created_by_user_id = auth.uid())));


--
-- Name: ns_services; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_services ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_services ns_services_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_services_read ON public.ns_services FOR SELECT USING (((org_id IS NULL) OR (org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_services ns_services_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_services_write ON public.ns_services USING (((org_id IS NOT NULL) AND (org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text]) AS ns_orgs_with_roles)))) WITH CHECK (((org_id IS NOT NULL) AND (org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text]) AS ns_orgs_with_roles))));


--
-- Name: ns_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_share_approvals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_share_approvals ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_share_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_share_links ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_shifts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_shifts ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_stock_movements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_stock_movements ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_stock_movements ns_stock_movements_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_stock_movements_read ON public.ns_stock_movements FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_stock_movements ns_stock_movements_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_stock_movements_write ON public.ns_stock_movements USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'cashier'::text, 'warehouse'::text, 'sales'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'cashier'::text, 'warehouse'::text, 'sales'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_stock_moves; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_stock_moves ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_subscriptions ns_subscriptions_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_subscriptions_read ON public.ns_subscriptions FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_subscriptions ns_subscriptions_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_subscriptions_write ON public.ns_subscriptions FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_tasks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_tasks ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_biz_tasks ns_tasks_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_tasks_read ON public.ns_biz_tasks FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_biz_tasks ns_tasks_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_tasks_write ON public.ns_biz_tasks USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))) WITH CHECK ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_accounts ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_accounts FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_advances ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_advances FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_attendance ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_attendance FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_branches ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_branches FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_company_settings ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_company_settings FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_employees ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_employees FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_invoices ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_invoices FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant,cashier,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_journals ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_journals FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_leads ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_leads FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_leaves ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_leaves FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_ledger ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_ledger FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_notifications ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_notifications FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,cashier,warehouse,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_partners ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_partners FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,accountant,cashier,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_payroll_runs ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_payroll_runs FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_products ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_products FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_purchase_orders ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_purchase_orders FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,warehouse,accountant}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_reminders ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_reminders FOR UPDATE USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))) WITH CHECK ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_share_links ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_share_links FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,sales,accountant}'::text[]) AS ns_orgs_with_roles)));


--
-- Name: ns_shifts ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_shifts FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,cashier}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_stock_moves ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_stock_moves FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,cashier,warehouse,sales}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_tasks ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_tasks FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_work_orders ns_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_update ON public.ns_work_orders FOR UPDATE USING (((org_id IN ( SELECT public.ns_orgs_with_roles('{owner,manager,sales,warehouse}'::text[]) AS ns_orgs_with_roles)) OR ((org_id IS NULL) AND (user_id = auth.uid()))));


--
-- Name: ns_wo_work_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_wo_work_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_wo_work_orders ns_wo_work_orders_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_wo_work_orders_read ON public.ns_wo_work_orders FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_wo_work_orders ns_wo_work_orders_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_wo_work_orders_write ON public.ns_wo_work_orders USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_work_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_work_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_workflow_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_workflow_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_workflow_runs ns_workflow_runs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_workflow_runs_read ON public.ns_workflow_runs FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_workflow_runs ns_workflow_runs_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_workflow_runs_write ON public.ns_workflow_runs FOR UPDATE USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_workflow_steps; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_workflow_steps ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_workflow_steps ns_workflow_steps_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_workflow_steps_read ON public.ns_workflow_steps FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_workflow_steps ns_workflow_steps_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_workflow_steps_write ON public.ns_workflow_steps USING (false) WITH CHECK (false);


--
-- Name: ns_workflows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ns_workflows ENABLE ROW LEVEL SECURITY;

--
-- Name: ns_workflows ns_workflows_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_workflows_read ON public.ns_workflows FOR SELECT USING ((org_id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs)));


--
-- Name: ns_workflows ns_workflows_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ns_workflows_write ON public.ns_workflows USING ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles))) WITH CHECK ((org_id IN ( SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'admin'::text, 'manager'::text]) AS ns_orgs_with_roles)));


--
-- Name: ns_orgs org_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_insert ON public.ns_orgs FOR INSERT WITH CHECK ((owner_id = auth.uid()));


--
-- Name: ns_orgs org_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_select ON public.ns_orgs FOR SELECT USING (((owner_id = auth.uid()) OR (id IN ( SELECT public.ns_my_orgs() AS ns_my_orgs))));


--
-- Name: ns_orgs org_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_update ON public.ns_orgs FOR UPDATE USING ((owner_id = auth.uid()));


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;


--
-- Name: FUNCTION ns_aging_report(p_as_of date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_aging_report(p_as_of date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_aging_report(p_as_of date) TO authenticated;


--
-- Name: FUNCTION ns_ai_budget_take(p_org text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_ai_budget_take(p_org text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_ai_budget_take(p_org text, p_limit integer) TO authenticated;


--
-- Name: FUNCTION ns_ai_budget_used(p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_ai_budget_used(p_org text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_ai_budget_used(p_org text) TO authenticated;


--
-- Name: FUNCTION ns_apply_op(p_op jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_apply_op(p_op jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_apply_op(p_op jsonb) TO authenticated;


--
-- Name: FUNCTION ns_catalog(p_search text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_catalog(p_search text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_catalog(p_search text, p_limit integer) TO authenticated;


--
-- Name: FUNCTION ns_crm_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_crm_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION ns_dashboard_figures(p_months integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_dashboard_figures(p_months integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_dashboard_figures(p_months integer) TO authenticated;


--
-- Name: FUNCTION ns_hr_payroll_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_hr_payroll_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION ns_hr_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone, p_updated timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_hr_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone, p_updated timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION ns_invoice_cancel(p_id text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_invoice_cancel(p_id text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_invoice_cancel(p_id text, p_reason text) TO authenticated;


--
-- Name: FUNCTION ns_invoice_next_no(p_org text, p_kind text, p_year integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_invoice_next_no(p_org text, p_kind text, p_year integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_invoice_next_no(p_org text, p_kind text, p_year integer) TO authenticated;


--
-- Name: FUNCTION ns_invoice_outstanding(p_org text, p_invoice text, p_total numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_invoice_outstanding(p_org text, p_invoice text, p_total numeric) FROM PUBLIC;


--
-- Name: FUNCTION ns_invoice_save(p_e jsonb, p_user uuid, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_invoice_save(p_e jsonb, p_user uuid, p_org text) FROM PUBLIC;


--
-- Name: FUNCTION ns_invoice_upsert(p_e jsonb, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_invoice_upsert(p_e jsonb, p_org text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_invoice_upsert(p_e jsonb, p_org text) TO authenticated;


--
-- Name: FUNCTION ns_join_org(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_join_org(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_join_org(p_code text) TO authenticated;


--
-- Name: FUNCTION ns_journal_page(p_offset integer, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_journal_page(p_offset integer, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_journal_page(p_offset integer, p_limit integer) TO authenticated;


--
-- Name: FUNCTION ns_journal_save(p_e jsonb, p_user uuid, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_journal_save(p_e jsonb, p_user uuid, p_org text) FROM PUBLIC;


--
-- Name: FUNCTION ns_journal_upsert(p_e jsonb, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_journal_upsert(p_e jsonb, p_org text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_journal_upsert(p_e jsonb, p_org text) TO authenticated;


--
-- Name: FUNCTION ns_led_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_led_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION ns_misc_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_misc_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION ns_my_orgs(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_my_orgs() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_my_orgs() TO authenticated;


--
-- Name: FUNCTION ns_net_profit_monthly(p_months integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_net_profit_monthly(p_months integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_net_profit_monthly(p_months integer) TO authenticated;


--
-- Name: FUNCTION ns_notifications_unread(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_notifications_unread() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_notifications_unread() TO authenticated;


--
-- Name: FUNCTION ns_op_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_op_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION ns_orgs_with_roles(p_roles text[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_orgs_with_roles(p_roles text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_orgs_with_roles(p_roles text[]) TO authenticated;


--
-- Name: FUNCTION ns_partner_list(p_search text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_partner_list(p_search text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_partner_list(p_search text) TO authenticated;


--
-- Name: FUNCTION ns_partner_totals(p_partner_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_partner_totals(p_partner_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_partner_totals(p_partner_id text) TO authenticated;


--
-- Name: FUNCTION ns_payment_save(p_payment jsonb, p_org text, p_lines jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_payment_save(p_payment jsonb, p_org text, p_lines jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_payment_save(p_payment jsonb, p_org text, p_lines jsonb) TO authenticated;


--
-- Name: FUNCTION ns_payroll_run_upsert(p_run jsonb, p_org text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.ns_payroll_run_upsert(p_run jsonb, p_org text) TO authenticated;


--
-- Name: FUNCTION ns_period_close(p_period text, p_user uuid, p_org text, p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_period_close(p_period text, p_user uuid, p_org text, p_name text) FROM PUBLIC;


--
-- Name: FUNCTION ns_period_is_closed(p_org text, p_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_period_is_closed(p_org text, p_date date) FROM PUBLIC;


--
-- Name: FUNCTION ns_period_reopen(p_period text, p_user uuid, p_org text, p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_period_reopen(p_period text, p_user uuid, p_org text, p_name text) FROM PUBLIC;


--
-- Name: FUNCTION ns_pre_request(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.ns_pre_request() TO anon;
GRANT ALL ON FUNCTION public.ns_pre_request() TO authenticated;


--
-- Name: FUNCTION ns_product_stock_apply(p_org text, p_product text, p_branch text, p_qty numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_product_stock_apply(p_org text, p_product text, p_branch text, p_qty numeric) FROM PUBLIC;


--
-- Name: FUNCTION ns_product_upsert(p_e jsonb, p_org text, p_branch text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.ns_product_upsert(p_e jsonb, p_org text, p_branch text) TO authenticated;


--
-- Name: FUNCTION ns_purchase_order_upsert(p_order jsonb, p_org text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.ns_purchase_order_upsert(p_order jsonb, p_org text) TO authenticated;


--
-- Name: FUNCTION ns_purchase_receipt_save(p_receipt jsonb, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_purchase_receipt_save(p_receipt jsonb, p_org text) FROM PUBLIC;


--
-- Name: FUNCTION ns_purchase_return_save(p_return jsonb, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_purchase_return_save(p_return jsonb, p_org text) FROM PUBLIC;


--
-- Name: FUNCTION ns_quotation_create(p_org text, p_customer text, p_items jsonb, p_service_request text, p_vat numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_quotation_create(p_org text, p_customer text, p_items jsonb, p_service_request text, p_vat numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_quotation_create(p_org text, p_customer text, p_items jsonb, p_service_request text, p_vat numeric) TO authenticated;


--
-- Name: FUNCTION ns_run_reminders(p_today date, p_org text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_run_reminders(p_today date, p_org text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_run_reminders(p_today date, p_org text) TO authenticated;


--
-- Name: FUNCTION ns_schema_version(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_schema_version() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_schema_version() TO anon;
GRANT ALL ON FUNCTION public.ns_schema_version() TO authenticated;


--
-- Name: FUNCTION ns_share_approve(p_token text, p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_share_approve(p_token text, p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_share_approve(p_token text, p_name text) TO anon;
GRANT ALL ON FUNCTION public.ns_share_approve(p_token text, p_name text) TO authenticated;


--
-- Name: FUNCTION ns_share_create(p_doc_type text, p_doc_id text, p_days integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_share_create(p_doc_type text, p_doc_id text, p_days integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_share_create(p_doc_type text, p_doc_id text, p_days integer) TO authenticated;


--
-- Name: FUNCTION ns_share_get(p_token text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_share_get(p_token text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_share_get(p_token text) TO anon;
GRANT ALL ON FUNCTION public.ns_share_get(p_token text) TO authenticated;


--
-- Name: FUNCTION ns_share_peek(p_token text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_share_peek(p_token text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_share_peek(p_token text) TO anon;
GRANT ALL ON FUNCTION public.ns_share_peek(p_token text) TO authenticated;


--
-- Name: FUNCTION ns_share_revoke(p_link_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_share_revoke(p_link_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_share_revoke(p_link_id text) TO authenticated;


--
-- Name: FUNCTION ns_shift_close(p_shift_id text, p_counted_cash numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_shift_close(p_shift_id text, p_counted_cash numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_shift_close(p_shift_id text, p_counted_cash numeric) TO authenticated;


--
-- Name: FUNCTION ns_shift_totals(p_shift_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_shift_totals(p_shift_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_shift_totals(p_shift_id text) TO authenticated;


--
-- Name: FUNCTION ns_stock_history(p_product_id text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_stock_history(p_product_id text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_stock_history(p_product_id text, p_limit integer) TO authenticated;


--
-- Name: FUNCTION ns_stock_totals(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_stock_totals() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_stock_totals() TO authenticated;


--
-- Name: FUNCTION ns_trial_balance(p_from date, p_to date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ns_trial_balance(p_from date, p_to date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_trial_balance(p_from date, p_to date) TO authenticated;


--
-- Name: FUNCTION ns_whoami(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.ns_whoami() TO authenticated;


--
-- Name: TABLE ns_accounts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_accounts TO authenticated;
GRANT SELECT ON TABLE public.ns_accounts TO anon;


--
-- Name: TABLE ns_activity; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_activity TO authenticated;
GRANT SELECT ON TABLE public.ns_activity TO anon;


--
-- Name: TABLE ns_advances; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_advances TO authenticated;
GRANT SELECT ON TABLE public.ns_advances TO anon;


--
-- Name: TABLE ns_agent_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_agent_runs TO authenticated;


--
-- Name: TABLE ns_ai_usage; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_ai_usage TO authenticated;


--
-- Name: TABLE ns_analysis_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_analysis_runs TO authenticated;


--
-- Name: TABLE ns_approval_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_approval_requests TO authenticated;


--
-- Name: TABLE ns_attendance; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_attendance TO authenticated;
GRANT SELECT ON TABLE public.ns_attendance TO anon;


--
-- Name: TABLE ns_aud_activity; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_aud_activity TO authenticated;


--
-- Name: TABLE ns_backups; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_backups TO authenticated;
GRANT SELECT ON TABLE public.ns_backups TO anon;


--
-- Name: TABLE ns_billing_invoices; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_billing_invoices TO authenticated;


--
-- Name: TABLE ns_biz_notifications; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_biz_notifications TO authenticated;


--
-- Name: TABLE ns_biz_tasks; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_biz_tasks TO authenticated;


--
-- Name: TABLE ns_blueprints; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_blueprints TO authenticated;


--
-- Name: TABLE ns_branches; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_branches TO authenticated;
GRANT SELECT ON TABLE public.ns_branches TO anon;


--
-- Name: TABLE ns_business_goals; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_business_goals TO authenticated;


--
-- Name: TABLE ns_business_partners; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_business_partners TO authenticated;
GRANT SELECT ON TABLE public.ns_business_partners TO anon;


--
-- Name: TABLE ns_business_profiles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_business_profiles TO authenticated;


--
-- Name: TABLE ns_catalog_products; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_catalog_products TO authenticated;
GRANT SELECT ON TABLE public.ns_catalog_products TO anon;


--
-- Name: TABLE ns_closed_periods; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_closed_periods TO authenticated;


--
-- Name: TABLE ns_co_company_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_co_company_settings TO authenticated;


--
-- Name: TABLE ns_company_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_company_settings TO authenticated;
GRANT SELECT ON TABLE public.ns_company_settings TO anon;


--
-- Name: TABLE ns_crm_leads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_crm_leads TO authenticated;


--
-- Name: TABLE ns_employees; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_employees TO authenticated;
GRANT SELECT ON TABLE public.ns_employees TO anon;


--
-- Name: TABLE ns_files; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_files TO authenticated;
GRANT SELECT ON TABLE public.ns_files TO anon;


--
-- Name: TABLE ns_hr_advances; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_hr_advances TO authenticated;


--
-- Name: TABLE ns_hr_employees; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_hr_employees TO authenticated;


--
-- Name: TABLE ns_hr_leaves; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_hr_leaves TO authenticated;


--
-- Name: TABLE ns_hr_payroll_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_hr_payroll_lines TO authenticated;


--
-- Name: TABLE ns_hr_payroll_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_hr_payroll_runs TO authenticated;


--
-- Name: TABLE ns_integrations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_integrations TO authenticated;


--
-- Name: TABLE ns_invites; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_invites TO authenticated;
GRANT SELECT ON TABLE public.ns_invites TO anon;


--
-- Name: TABLE ns_invoice_docs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_invoice_docs TO authenticated;
GRANT SELECT ON TABLE public.ns_invoice_docs TO anon;


--
-- Name: TABLE ns_invoice_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_invoice_lines TO authenticated;
GRANT SELECT ON TABLE public.ns_invoice_lines TO anon;


--
-- Name: TABLE ns_invoice_reminders; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_invoice_reminders TO authenticated;


--
-- Name: TABLE ns_invoice_series; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_invoice_series TO authenticated;
GRANT SELECT ON TABLE public.ns_invoice_series TO anon;


--
-- Name: TABLE ns_invoices; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_invoices TO authenticated;
GRANT SELECT ON TABLE public.ns_invoices TO anon;


--
-- Name: TABLE ns_journal_entries; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_journal_entries TO authenticated;
GRANT SELECT ON TABLE public.ns_journal_entries TO anon;


--
-- Name: TABLE ns_journal_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_journal_lines TO authenticated;
GRANT SELECT ON TABLE public.ns_journal_lines TO anon;


--
-- Name: TABLE ns_journals; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_journals TO authenticated;
GRANT SELECT ON TABLE public.ns_journals TO anon;


--
-- Name: TABLE ns_leads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_leads TO authenticated;
GRANT SELECT ON TABLE public.ns_leads TO anon;


--
-- Name: TABLE ns_leaves; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_leaves TO authenticated;
GRANT SELECT ON TABLE public.ns_leaves TO anon;


--
-- Name: TABLE ns_led_accounts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_led_accounts TO authenticated;


--
-- Name: TABLE ns_ledger; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_ledger TO authenticated;
GRANT SELECT ON TABLE public.ns_ledger TO anon;


--
-- Name: TABLE ns_members; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_members TO authenticated;
GRANT SELECT ON TABLE public.ns_members TO anon;


--
-- Name: TABLE ns_notifications; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_notifications TO authenticated;
GRANT SELECT ON TABLE public.ns_notifications TO anon;


--
-- Name: TABLE ns_op_branches; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_op_branches TO authenticated;


--
-- Name: TABLE ns_op_shifts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_op_shifts TO authenticated;


--
-- Name: TABLE ns_ops; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_ops TO authenticated;
GRANT SELECT ON TABLE public.ns_ops TO anon;


--
-- Name: TABLE ns_orgs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_orgs TO authenticated;
GRANT SELECT ON TABLE public.ns_orgs TO anon;


--
-- Name: TABLE ns_partners; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_partners TO authenticated;
GRANT SELECT ON TABLE public.ns_partners TO anon;


--
-- Name: TABLE ns_payments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_payments TO authenticated;


--
-- Name: TABLE ns_payroll_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_payroll_runs TO authenticated;
GRANT SELECT ON TABLE public.ns_payroll_runs TO anon;


--
-- Name: TABLE ns_platform_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_platform_settings TO authenticated;


--
-- Name: TABLE ns_product_stock; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_product_stock TO authenticated;
GRANT SELECT ON TABLE public.ns_product_stock TO anon;


--
-- Name: TABLE ns_products; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_products TO authenticated;
GRANT SELECT ON TABLE public.ns_products TO anon;


--
-- Name: TABLE ns_project_activitys; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_project_activitys TO authenticated;


--
-- Name: TABLE ns_projects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_projects TO authenticated;


--
-- Name: TABLE ns_purchase_order_docs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_order_docs TO authenticated;


--
-- Name: TABLE ns_purchase_order_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_order_lines TO authenticated;


--
-- Name: TABLE ns_purchase_orders; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_orders TO authenticated;
GRANT SELECT ON TABLE public.ns_purchase_orders TO anon;


--
-- Name: TABLE ns_purchase_receipt_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_receipt_lines TO authenticated;


--
-- Name: TABLE ns_purchase_receipts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_receipts TO authenticated;


--
-- Name: TABLE ns_purchase_return_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_return_lines TO authenticated;


--
-- Name: TABLE ns_purchase_returns; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_purchase_returns TO authenticated;


--
-- Name: TABLE ns_quotations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_quotations TO authenticated;


--
-- Name: TABLE ns_reminders; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_reminders TO authenticated;
GRANT SELECT ON TABLE public.ns_reminders TO anon;


--
-- Name: TABLE ns_service_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_service_requests TO authenticated;


--
-- Name: TABLE ns_services; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_services TO authenticated;


--
-- Name: TABLE ns_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_settings TO authenticated;
GRANT SELECT ON TABLE public.ns_settings TO anon;


--
-- Name: TABLE ns_share_approvals; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_share_approvals TO authenticated;
GRANT SELECT ON TABLE public.ns_share_approvals TO anon;


--
-- Name: TABLE ns_share_links; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_share_links TO authenticated;
GRANT SELECT ON TABLE public.ns_share_links TO anon;


--
-- Name: TABLE ns_shifts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_shifts TO authenticated;
GRANT SELECT ON TABLE public.ns_shifts TO anon;


--
-- Name: TABLE ns_stock_movements; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_stock_movements TO authenticated;


--
-- Name: TABLE ns_stock_moves; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_stock_moves TO authenticated;
GRANT SELECT ON TABLE public.ns_stock_moves TO anon;


--
-- Name: TABLE ns_subscriptions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_subscriptions TO authenticated;


--
-- Name: TABLE ns_tasks; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_tasks TO authenticated;
GRANT SELECT ON TABLE public.ns_tasks TO anon;


--
-- Name: TABLE ns_wo_work_orders; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_wo_work_orders TO authenticated;


--
-- Name: TABLE ns_work_orders; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_work_orders TO authenticated;
GRANT SELECT ON TABLE public.ns_work_orders TO anon;


--
-- Name: TABLE ns_workflow_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_workflow_runs TO authenticated;


--
-- Name: TABLE ns_workflow_steps; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_workflow_steps TO authenticated;


--
-- Name: TABLE ns_workflows; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ns_workflows TO authenticated;


--
-- PostgreSQL database dump complete
--


