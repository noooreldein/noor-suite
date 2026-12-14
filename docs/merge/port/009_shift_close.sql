-- ---------------------------------------------------------------------------
-- 009 — closing a POS shift is a server decision, not a screen's arithmetic
--
-- The screen counted the shift's sales from what it held, then wrote the number
-- into the shift record. Two things followed from that:
--   * a sale that landed between the count and the commit was not in the record
--     at all — money in the drawer that the reconciliation never saw;
--   * nothing stopped a sale being attached to a shift that was already closed,
--     so that sale counted in no shift and its cash was reconciled nowhere.
-- The close is one transaction here: the shift row is locked, the totals are
-- counted from the documents, and a second close is refused.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ns_shift_close(p_shift_id text, p_counted_cash numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
REVOKE ALL ON FUNCTION public.ns_shift_close(text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_shift_close(text, numeric) TO authenticated;

-- a sale cannot be attached to a shift that is already closed
CREATE OR REPLACE FUNCTION public.ns_invoice_docs_shift_open() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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

DROP TRIGGER IF EXISTS ns_invoice_docs_shift_open_trg ON public.ns_invoice_docs;
CREATE TRIGGER ns_invoice_docs_shift_open_trg BEFORE INSERT OR UPDATE OF shift_id ON public.ns_invoice_docs
  FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_docs_shift_open();
