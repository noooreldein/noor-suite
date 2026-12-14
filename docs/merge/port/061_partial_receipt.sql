-- A receipt is its own record, and an order is received by its lines.
--
-- Receiving used to be one act: press استلام and the whole order enters stock and raises the
-- whole invoice. A supplier shipping 8 of 10 had no path, so the 2 that never arrived sat in
-- inventory and in the payable.
--
-- The shape here, and the reason for it:
--   * `qty` on a line is what was ordered and never changes after posting (060 freezes it);
--   * `received_qty` is what has actually arrived and moves with each receipt, never past qty;
--   * a receipt is a row of its own — date, who received it, and how much of each line — so
--     two deliveries against one order are two facts, not one number that grew;
--   * the order's status is derived from its lines (open / partially received / received),
--     never typed by whoever pressed the button. An order that says «تم الاستلام» while a
--     line is short is the same lie as a till printing «مطابق» for a drawer nobody counted.

ALTER TABLE public.ns_purchase_order_lines
  ADD COLUMN IF NOT EXISTS received_qty numeric(14,3) NOT NULL DEFAULT 0;

ALTER TABLE public.ns_purchase_order_lines
  DROP CONSTRAINT IF EXISTS ns_purchase_order_lines_received_bounds;
ALTER TABLE public.ns_purchase_order_lines
  ADD CONSTRAINT ns_purchase_order_lines_received_bounds
  CHECK (received_qty >= 0 AND received_qty <= qty);

CREATE TABLE IF NOT EXISTS public.ns_purchase_receipts (
  id text NOT NULL,
  org_id text NOT NULL,
  order_id text NOT NULL,
  received_on date NOT NULL,
  received_by uuid,
  received_by_name text,
  note text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT ns_purchase_receipts_pkey PRIMARY KEY (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.ns_purchase_receipt_lines (
  id text NOT NULL,
  org_id text NOT NULL,
  receipt_id text NOT NULL,
  order_line_id text NOT NULL,
  qty numeric(14,3) NOT NULL,
  CONSTRAINT ns_purchase_receipt_lines_pkey PRIMARY KEY (org_id, id),
  CONSTRAINT ns_purchase_receipt_lines_qty_positive CHECK (qty > 0)
);

CREATE INDEX IF NOT EXISTS ns_purchase_receipts_order ON public.ns_purchase_receipts (org_id, order_id);
CREATE INDEX IF NOT EXISTS ns_purchase_receipt_lines_receipt ON public.ns_purchase_receipt_lines (org_id, receipt_id);

ALTER TABLE public.ns_purchase_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_purchase_receipt_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ns_purchase_receipts_read ON public.ns_purchase_receipts;
CREATE POLICY ns_purchase_receipts_read ON public.ns_purchase_receipts
  FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_purchase_receipts_write ON public.ns_purchase_receipts;
CREATE POLICY ns_purchase_receipts_write ON public.ns_purchase_receipts
  FOR ALL USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])));

DROP POLICY IF EXISTS ns_purchase_receipt_lines_read ON public.ns_purchase_receipt_lines;
CREATE POLICY ns_purchase_receipt_lines_read ON public.ns_purchase_receipt_lines
  FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_purchase_receipt_lines_write ON public.ns_purchase_receipt_lines;
CREATE POLICY ns_purchase_receipt_lines_write ON public.ns_purchase_receipt_lines
  FOR ALL USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])));

-- The status of an order, from its lines. Never typed.
CREATE OR REPLACE FUNCTION public.ns_purchase_order_receipt_status(p_org text, p_order text)
RETURNS text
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

-- One call writes one receipt: its header, its lines, the received quantities, and the
-- order's status. Nothing here can receive more than a line still owes, and nothing can mark
-- an order received while a line is short — because the status is computed, not supplied.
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
  -- a definer function that takes a company id must prove the caller belongs to it, or it is
  -- a door into every company's orders
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text]) o
     WHERE o = p_org
  ) THEN
    RAISE EXCEPTION 'not a member of company % with rights to receive', p_org
      USING ERRCODE = 'insufficient_privilege';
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
  UPDATE public.ns_purchase_order_docs
     SET status = v_status
   WHERE org_id = p_org AND id = v_order AND status <> 'cancelled';

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'status', v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.ns_purchase_receipt_save(jsonb, text) FROM PUBLIC;
