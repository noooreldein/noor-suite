-- The operation engine has to read the product the app actually writes.
--
-- ns_apply_op looked the product up in ns_products and kept its branch
-- quantities in that table's JSONB. Products have written to ns_catalog_products
-- and ns_product_stock since ns_product_upsert, so a product made in the app did
-- not exist as far as any stock delta or sale was concerned: the screen said
-- "تمت إضافة 4 للمخزون" and the function answered
-- {"ok": false, "code": "product_not_found"}. Nothing read that answer, so the
-- person saw a success message and a product whose quantity never moved.
--
-- This reads the catalogue for the product and the stock table for the
-- quantities, and writes the result back through ns_product_stock_apply, which
-- is the one place a branch quantity is written.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_apply_op(p_op jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
END $function$;

GRANT EXECUTE ON FUNCTION public.ns_apply_op(jsonb) TO authenticated;

COMMIT;
