-- A returned quantity could exceed what was sold.
--
-- The return form clamps each line to what the invoice still allows, but that
-- number is computed when the form opens. Two sessions on the same invoice both
-- returned all 35 units: RET-2026-000008 and RET-2026-000009, 264,757.15 each,
-- both applied. The company refunded twice and the stock came back twice.
--
-- The link to the original invoice was stored nowhere the database could see: the
-- typed document table had no column for it. This adds original_id, has the
-- invoice writer fill it, and caps a return at what the original invoice sold. The
-- check is deferred, so every line of the transaction is in place when it runs.

BEGIN;

ALTER TABLE public.ns_invoice_docs ADD COLUMN IF NOT EXISTS original_id text;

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

CREATE OR REPLACE FUNCTION public.ns_return_cap_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

DROP TRIGGER IF EXISTS ns_invoice_docs_return_cap ON public.ns_invoice_docs;
CREATE CONSTRAINT TRIGGER ns_invoice_docs_return_cap
  AFTER INSERT OR UPDATE ON public.ns_invoice_docs
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ns_return_cap_guard();

COMMIT;
