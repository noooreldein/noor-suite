-- A retry is safe, because a call that timed out is not a call that failed.
--
-- A receipt or a return that fails has to be retryable, and the retry has to be safe: if the
-- first call reached the server and only the answer was lost, sending it again must not take
-- the stock out twice. Both functions therefore key on the document id the client minted once:
-- a second call with the same id returns the first call's answer and writes nothing.
--
-- The id is generated when the person acts, not when the retry happens, so the same document
-- is what gets sent again. That is the whole contract — the server is idempotent on the id,
-- and the client is responsible for keeping it.

CREATE OR REPLACE FUNCTION public.ns_purchase_receipt_save(p_receipt jsonb, p_org text)
RETURNS jsonb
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

CREATE OR REPLACE FUNCTION public.ns_purchase_return_save(p_return jsonb, p_org text)
RETURNS jsonb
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
