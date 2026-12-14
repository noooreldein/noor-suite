-- ---------------------------------------------------------------------------
-- 007 — writing an invoice: one transaction, document and lines together
--
-- The app creates an invoice through the atomic operation (invoice + stock
-- movement + journal in one transaction), so the operation itself has to know
-- how to write the new shape. ns_invoice_save does the document and its lines;
-- ns_apply_op calls it when the client sends an 'ns_invoices' upsert.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ns_invoice_save(p_e jsonb, p_user uuid, p_org text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- the id is global, so an invoice id that belongs to another company must be
  -- refused here: the ON CONFLICT below would otherwise rewrite that row
  IF EXISTS (SELECT 1 FROM public.ns_invoice_docs WHERE id = p_e->>'id' AND org_id <> p_org) THEN
    RAISE EXCEPTION 'invoice % belongs to another company', p_e->>'id' USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.ns_invoice_docs (
    id, org_id, user_id, kind, partner_id, branch_id, doc_date, due_date, subtotal, vat,
    total, collected, status, note, payment_method, shift_id, work_order_id, secret, etax,
    created_at, updated_at)
  VALUES (
    p_e->>'id', p_org, p_user, COALESCE(NULLIF(p_e->>'kind', ''), 'sale'),
    NULLIF(p_e->>'partnerId', ''), NULLIF(p_e->>'branchId', ''),
    NULLIF(p_e->>'date', '')::date, NULLIF(p_e->>'dueDate', '')::date,
    COALESCE((p_e->>'subtotal')::numeric, 0), COALESCE((p_e->>'vat')::numeric, 0),
    COALESCE((p_e->>'total')::numeric, 0), COALESCE((p_e->>'collected')::numeric, 0),
    NULLIF(p_e->>'status', ''), p_e->>'note', p_e->>'paymentMethod',
    p_e->>'shiftId', p_e->>'workOrderId', p_e->>'secret', p_e->'etax',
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
    updated_at = now();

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

REVOKE ALL ON FUNCTION public.ns_invoice_save(jsonb, uuid, text) FROM PUBLIC, anon;

-- the single-write path (a plain upsert outside a composite operation)
CREATE OR REPLACE FUNCTION public.ns_invoice_upsert(p_e jsonb, p_org text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
REVOKE ALL ON FUNCTION public.ns_invoice_upsert(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_invoice_upsert(jsonb, text) TO authenticated;
