-- A return is its own document, and the server is the one that decides how much can go back.
--
-- The return existed on the screen before this: it moved stock, posted the entry and reduced
-- the received quantity on the device it happened on. On a second device the order still said
-- what it said before, and two people returning seven of a line of ten would both have been
-- allowed to. A return that exists on one device and not another is the same defect as a
-- screen printing a number the record does not hold.
--
-- So the return gets a table, its lines, and a function that re-reads the order's lines under
-- a lock and decides against the server's received quantity — never against what the client
-- believed when it drew the screen.

CREATE TABLE IF NOT EXISTS public.ns_purchase_returns (
  id text NOT NULL,
  org_id text NOT NULL,
  order_id text NOT NULL,
  returned_on date NOT NULL,
  returned_by uuid,
  returned_by_name text,
  note text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT ns_purchase_returns_pkey PRIMARY KEY (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.ns_purchase_return_lines (
  id text NOT NULL,
  org_id text NOT NULL,
  return_id text NOT NULL,
  order_line_id uuid NOT NULL,
  qty numeric(14,3) NOT NULL,
  CONSTRAINT ns_purchase_return_lines_pkey PRIMARY KEY (org_id, id),
  CONSTRAINT ns_purchase_return_lines_qty_positive CHECK (qty > 0)
);

CREATE INDEX IF NOT EXISTS ns_purchase_returns_order ON public.ns_purchase_returns (org_id, order_id);
CREATE INDEX IF NOT EXISTS ns_purchase_return_lines_return ON public.ns_purchase_return_lines (org_id, return_id);

ALTER TABLE public.ns_purchase_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_purchase_return_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ns_purchase_returns_read ON public.ns_purchase_returns;
CREATE POLICY ns_purchase_returns_read ON public.ns_purchase_returns
  FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_purchase_returns_write ON public.ns_purchase_returns;
CREATE POLICY ns_purchase_returns_write ON public.ns_purchase_returns
  FOR ALL USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])));
DROP POLICY IF EXISTS ns_purchase_return_lines_read ON public.ns_purchase_return_lines;
CREATE POLICY ns_purchase_return_lines_read ON public.ns_purchase_return_lines
  FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_purchase_return_lines_write ON public.ns_purchase_return_lines;
CREATE POLICY ns_purchase_return_lines_write ON public.ns_purchase_return_lines
  FOR ALL USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'warehouse'::text])));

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
      RAISE EXCEPTION 'a return line has to be a quantity above zero'
        USING ERRCODE = 'check_violation';
    END IF;

    -- the lock is the point: what can go back is decided here, from the row, not from the
    -- quantity the screen was drawn with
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
        USING ERRCODE = 'check_violation',
              HINT = 'a return gives back what arrived, not what was ordered';
    END IF;

    INSERT INTO public.ns_purchase_return_lines (id, org_id, return_id, order_line_id, qty)
    VALUES (v_id || ':' || (v_line->>'orderLineId'), p_org, v_id, (v_line->>'orderLineId')::uuid, v_qty);

    UPDATE public.ns_purchase_order_lines
       SET received_qty = received_qty - v_qty
     WHERE org_id = p_org AND order_id = v_order AND id = (v_line->>'orderLineId')::uuid;
  END LOOP;

  v_status := public.ns_purchase_order_receipt_status(p_org, v_order);
  UPDATE public.ns_purchase_order_docs
     SET status = v_status
   WHERE org_id = p_org AND id = v_order AND status <> 'cancelled';

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'status', v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.ns_purchase_return_save(jsonb, text) FROM PUBLIC;
