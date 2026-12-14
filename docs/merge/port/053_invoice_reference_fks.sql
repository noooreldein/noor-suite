-- An invoice written by the app could name a partner or a branch that does not
-- exist, and nothing refused it.
--
-- The reference guards on invoices live on ns_invoices, the JSONB table, and the
-- app stopped writing that: the newest row there is a day old while ns_invoice_docs
-- gets today's. So the guard on the archive protected nothing the app writes, and
-- the app's own invoice table had no reference check at all — the only foreign key
-- on any invoice-shaped table was the one on ns_stock_movements.product_id.
--
-- Two composite foreign keys now tie the app's invoices to the rows they name, in
-- the company that owns them: (partner_id, org_id) to ns_business_partners and
-- (branch_id, org_id) to ns_op_branches, both ON DELETE RESTRICT. They are added
-- NOT VALID so the rows that already name a dead branch still load: 17 invoices
-- whose branch was deleted after the document was written are accounting records,
-- and they are not remapped. Every new or updated row is checked.
--
-- One mechanism, not two: the keys are the rule. ns_invoice_save catches their
-- violation and rewords it, so the form shows a sentence rather than a constraint
-- name.

BEGIN;

-- the composite key the branch reference points at
CREATE UNIQUE INDEX IF NOT EXISTS ns_op_branches_id_org_key ON public.ns_op_branches (id, org_id);

ALTER TABLE public.ns_invoice_docs DROP CONSTRAINT IF EXISTS ns_invoice_docs_partner_fk;
ALTER TABLE public.ns_invoice_docs ADD CONSTRAINT ns_invoice_docs_partner_fk
  FOREIGN KEY (partner_id, org_id) REFERENCES public.ns_business_partners (id, org_id)
  ON DELETE RESTRICT NOT VALID;

ALTER TABLE public.ns_invoice_docs DROP CONSTRAINT IF EXISTS ns_invoice_docs_branch_fk;
ALTER TABLE public.ns_invoice_docs ADD CONSTRAINT ns_invoice_docs_branch_fk
  FOREIGN KEY (branch_id, org_id) REFERENCES public.ns_op_branches (id, org_id)
  ON DELETE RESTRICT NOT VALID;

CREATE OR REPLACE FUNCTION public.ns_invoice_save(p_e jsonb, p_user uuid, p_org text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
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
$function$;

COMMIT;
