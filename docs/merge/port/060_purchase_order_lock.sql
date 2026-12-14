-- A received order's money and quantities do not move after they posted.
--
-- Receiving writes an invoice, stock moves and a journal entry from the order's lines. Editing
-- the order afterwards changes the numbers those rows were written from, so the paper and the
-- books disagree and nothing says which is true.
--
-- Two triggers, because the numbers live in two tables. A first attempt watched only the
-- document: it froze the total while the line table stayed open, so a line's quantity could
-- still be edited after receipt. The gate caught it — the test asserting a line edit was
-- refused failed — and that is why the rule is split.
--
-- What is frozen is money and quantity: the order's total, and each line's qty, cost and
-- base_qty (and lines cannot be added or removed). Status may still move, because a
-- cancellation or a return is a new document with its own entry, not an edit to this one. A
-- trigger that blocked the whole row would be worked around within a week.

CREATE OR REPLACE FUNCTION public.ns_purchase_order_total_lock()
RETURNS trigger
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

DROP TRIGGER IF EXISTS ns_purchase_order_total_lock ON public.ns_purchase_order_docs;
CREATE TRIGGER ns_purchase_order_total_lock
  BEFORE UPDATE ON public.ns_purchase_order_docs
  FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_order_total_lock();

CREATE OR REPLACE FUNCTION public.ns_purchase_order_line_lock()
RETURNS trigger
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

DROP TRIGGER IF EXISTS ns_purchase_order_line_lock ON public.ns_purchase_order_lines;
CREATE TRIGGER ns_purchase_order_line_lock
  BEFORE INSERT OR UPDATE OR DELETE ON public.ns_purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_order_line_lock();
