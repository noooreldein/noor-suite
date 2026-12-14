-- 077: a shift's sales total is its sales, not its sales plus the refunds.
--
-- The shift close prints «إجمالي مبيعات الوردية» beside the drawer. The drawer was right,
-- because it sums what was actually collected and a refund collects a negative amount. The
-- total was wrong: it summed every document in the shift, and a return is a document with a
-- positive total, so the shift reported selling the thing it had just refunded. A cashier
-- closing a day with one refund saw a total 850 higher than the sales rung.
--
-- The demo seed found it: eight documents, 11,360.00 in the shift against 10,510.00 of sales
-- on the same screen, the difference being exactly the refunded item. Two numbers about the
-- same eight documents, side by side, disagreeing.
--
-- A return is its own kind ('return' or 'sale_return'), so the total nets it out. The count
-- stays the number of documents the shift holds, because that is what it says it is.
CREATE OR REPLACE FUNCTION public.ns_shift_totals(p_shift_id text) RETURNS jsonb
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
    'total', COALESCE((SELECT SUM(CASE WHEN kind IN ('return', 'sale_return') THEN -total ELSE total END) FROM d), 0),
    'cash', COALESCE((SELECT SUM(collected) FROM d WHERE COALESCE(payment_method, 'cash') = 'cash'), 0)
  );
$$;

-- The close writes that same total into the permanent shift record, so it has to agree with
-- the screen that opened it: a closed shift whose salesTotal is the gross of its documents is
-- a number the owner will compare against the day's takings and find wrong.
CREATE OR REPLACE FUNCTION public.ns_shift_close(p_shift_id text, p_counted_cash numeric DEFAULT NULL::numeric) RETURNS jsonb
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
         COALESCE(SUM(CASE WHEN kind IN ('return', 'sale_return') THEN -total ELSE total END), 0),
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
