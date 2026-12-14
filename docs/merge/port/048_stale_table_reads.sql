-- Six functions still read tables that stopped taking writes.
--
-- The static sweep that the new dead-table check enforces found these: the
-- dashboard's partner name, the aging report's client names, the reminder job's
-- customer and join, the reminder guard's invoice existence, the share snapshot's
-- customer name, and the employee guard behind attendance. All read ns_partners,
-- ns_invoices or ns_employees, which the port replaced with ns_business_partners,
-- ns_invoice_docs and ns_hr_employees.
--
-- Each one is live: the dashboard loads on every page, the reminder job runs on a
-- schedule, the aging report is a screen, and the reminder guard refuses inserts.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_dashboard_figures(p_months integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH inv AS (
    SELECT i.org_id AS org_id,
           i.id AS id,
           i.kind AS kind,
           i.status AS status,
           i.partner_id AS partner_id,
           to_char(i.doc_date, 'YYYY-MM-DD') AS d,
           i.total AS total
    FROM public.ns_invoice_docs i
    WHERE i.org_id IN (SELECT public.ns_my_orgs())
  ), monthly AS (
    SELECT to_char(date_trunc('month', d::date), 'YYYY-MM') AS month, SUM(total) AS total
    FROM inv
    WHERE kind = 'sale' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date >= (date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval)::date
    GROUP BY 1
  ), late AS (
    SELECT inv.id, inv.partner_id, inv.d, inv.total,
           (CURRENT_DATE - inv.d::date) AS days,
           -- the name comes with the row: the browser's partner list is a
           -- separate window and the two do not always arrive together
           (SELECT p.name FROM public.ns_business_partners p
             WHERE p.org_id = inv.org_id AND p.id = inv.partner_id LIMIT 1) AS partner
    FROM inv
    WHERE kind = 'sale' AND status = 'unpaid' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date < CURRENT_DATE - 14
    ORDER BY d ASC LIMIT 50
  )
  SELECT jsonb_build_object(
    'revenue', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'sale' AND COALESCE(status,'') <> 'cancelled'), 0),
    'spend', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'purchase' AND COALESCE(status,'') <> 'cancelled'), 0),
    'unpaid_count', (SELECT count(*) FROM inv WHERE status = 'unpaid'),
    'overdue_count', (SELECT count(*) FROM inv WHERE kind = 'sale' AND status = 'unpaid'
                        AND d ~ '^[0-9]{4}-[0-9]{2}' AND d::date < CURRENT_DATE - 14),
    'overdue', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'partner_id', partner_id, 'partner', partner, 'date', d, 'total', total, 'days', days) ORDER BY d) FROM late), '[]'::jsonb),
    'monthly', COALESCE((SELECT jsonb_agg(jsonb_build_object('month', month, 'total', total) ORDER BY month) FROM monthly), '[]'::jsonb)
  );
$function$;

CREATE OR REPLACE FUNCTION public.ns_aging_report(p_as_of date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH open_inv AS (
    SELECT i.partner_id,
           i.total - i.collected AS left_amount,
           COALESCE(i.due_date, i.doc_date + 14) AS due
    FROM public.ns_invoice_docs i
    WHERE i.org_id IN (SELECT public.ns_my_orgs())
      AND i.kind = 'sale'
      AND COALESCE(i.status, '') NOT IN ('paid', 'returned', 'cancelled')
      AND i.total - i.collected > 0
  ), bucketed AS (
    SELECT partner_id, left_amount,
           CASE WHEN p_as_of - due <= 0 THEN 'd0'
                WHEN p_as_of - due <= 30 THEN 'd31'
                WHEN p_as_of - due <= 60 THEN 'd61'
                ELSE 'd90' END AS bucket,
           GREATEST(p_as_of - due, 0) AS late_days
    FROM open_inv
  ), per_client AS (
    SELECT partner_id,
           SUM(left_amount) AS total,
           SUM(left_amount) FILTER (WHERE late_days > 0) AS late,
           SUM(left_amount) FILTER (WHERE bucket = 'd0')  AS d0,
           SUM(left_amount) FILTER (WHERE bucket = 'd31') AS d31,
           SUM(left_amount) FILTER (WHERE bucket = 'd61') AS d61,
           SUM(left_amount) FILTER (WHERE bucket = 'd90') AS d90
    FROM bucketed GROUP BY partner_id
  )
  SELECT jsonb_build_object(
    'as_of', p_as_of,
    'outstanding', COALESCE(SUM(total),0),
    'buckets', jsonb_build_object(
      'd0', COALESCE(SUM(d0),0), 'd31', COALESCE(SUM(d31),0),
      'd61', COALESCE(SUM(d61),0), 'd90', COALESCE(SUM(d90),0)),
    'clients', COALESCE(jsonb_agg(jsonb_build_object(
      'partnerId', partner_id,
      'name', COALESCE((SELECT p.name FROM public.ns_business_partners p
                        WHERE p.org_id IN (SELECT public.ns_my_orgs()) AND p.id = partner_id LIMIT 1), partner_id),
      'total', total, 'late', COALESCE(late,0),
      'buckets', jsonb_build_object('d0', COALESCE(d0,0), 'd31', COALESCE(d31,0),
                                    'd61', COALESCE(d61,0), 'd90', COALESCE(d90,0))
    )), '[]'::jsonb)
  ) FROM per_client;
$function$;

CREATE OR REPLACE FUNCTION public.ns_run_reminders(p_today date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record; v_n int := 0; v_days int; v_kind text; v_title text; v_body text;
BEGIN
  FOR r IN
    SELECT i.org_id, i.id, i.doc_no, i.total, p.name AS customer,
           COALESCE(i.due_date, i.doc_date + 14) AS due
    FROM public.ns_invoice_docs i
    LEFT JOIN public.ns_business_partners p
      ON p.org_id = i.org_id AND p.id = i.partner_id
    WHERE i.kind = 'sale'
      AND COALESCE(i.status,'') NOT IN ('paid','returned','cancelled')
      AND i.total > 0
      AND (i.total - i.collected) > 0
  LOOP
    v_days := r.due - p_today;
    IF v_days BETWEEN 0 AND 3 THEN v_kind := 'due_soon';
    ELSIF v_days < 0 THEN v_kind := 'overdue';
    ELSE CONTINUE;
    END IF;

    INSERT INTO public.ns_reminders (id, org_id, invoice_id, kind, due_date, run_for)
    VALUES ('rem_' || encode(gen_random_bytes(8),'hex'), r.org_id, r.id, v_kind, r.due, p_today)
    ON CONFLICT (org_id, invoice_id, kind, run_for) DO NOTHING;
    CONTINUE WHEN NOT FOUND;

    v_n := v_n + 1;
    v_title := CASE WHEN v_kind = 'due_soon' THEN 'فاتورة مستحقة قريبًا' ELSE 'فاتورة متأخرة' END;
    -- the customer and the amount, not an internal id
    v_body := COALESCE('«' || r.customer || '» ', '')
              || 'فاتورة ' || COALESCE(r.doc_no || ' ', '') || 'بمبلغ ' || to_char(r.total, 'FM999G999G999G999')
              || CASE WHEN v_kind = 'due_soon'
                      THEN ' مستحقة في ' || r.due::text
                      ELSE ' متأخرة ' || abs(v_days)::text || ' يوم' END;

    -- notifications live in the ported table now, as columns
    INSERT INTO public.ns_biz_notifications (org_id, owner_user_id, created_by_user_id, title, message, type, read)
    SELECT r.org_id, m.user_id, m.user_id, v_title, v_body, 'invoice_reminder', false
    FROM public.ns_members m
    WHERE m.org_id = r.org_id AND m.role IN ('owner','manager');
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'created', v_n, 'run_for', p_today);
END $function$;

CREATE OR REPLACE FUNCTION public.ns_invoice_reminder_invoice_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.invoice_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_invoice_docs i
    WHERE i.id::text = NEW.invoice_id::text AND i.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'ns_invoice_reminders_invoice_in_org: invoice % is not an invoice of company %',
      NEW.invoice_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation',
            CONSTRAINT = 'ns_invoice_reminders_invoice_in_org';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.ns_share_snapshot(p_doc_type text, p_doc jsonb, p_org text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_company text;
  v_customer text;
  v_items jsonb;
BEGIN
  SELECT name INTO v_company FROM public.ns_orgs WHERE id = p_org;
  SELECT name INTO v_customer FROM public.ns_business_partners WHERE id = p_doc->>'partnerId';

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'name', it->>'name',
           'qty', (it->>'qty')::numeric,
           'unit', it->>'unit',
           'price', (it->>'price')::numeric,
           'amount', round(((it->>'qty')::numeric * (it->>'price')::numeric)::numeric, 2)
         )), '[]'::jsonb)
    INTO v_items
    FROM jsonb_array_elements(COALESCE(p_doc->'items', '[]'::jsonb)) it;

  RETURN jsonb_build_object(
    'doc_type', p_doc_type,
    'company', v_company,
    'customer', v_customer,
    'reference', COALESCE(p_doc->>'number', p_doc->>'ref', ''),
    'date', p_doc->>'date',
    'due_date', p_doc->>'dueDate',
    'items', v_items,
    'subtotal', COALESCE((p_doc->>'subtotal')::numeric, (p_doc->>'total')::numeric),
    'vat', COALESCE((p_doc->>'vat')::numeric, 0),
    'total', (p_doc->>'total')::numeric,
    'terms', p_doc->>'terms'
  );
END $function$;

CREATE OR REPLACE FUNCTION public.ns_jsonb_employee_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_employee text;
BEGIN
  -- only rows that actually carry a reference are checked
  IF NEW.data IS NULL OR NOT (NEW.data ? 'employeeId') THEN
    RETURN NEW;
  END IF;
  v_employee := nullif(NEW.data ->> 'employeeId', '');
  IF v_employee IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_hr_employees e
    WHERE e.id = v_employee AND e.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION '%: employee % is not an employee of org %', TG_NAME, v_employee, NEW.org_id
      USING ERRCODE = '23503',
            HINT = 'The employee must exist in this company before a leave, advance or attendance row can name it.';
  END IF;
  RETURN NEW;
END $function$;

-- The unsync triggers copied deletes from the JSONB tables the port left behind.
-- Nothing writes those tables now, so the triggers cannot fire; they go rather than
-- sit as a trap for whoever reads this schema next.
DROP TRIGGER IF EXISTS ns_employees_unsync_trg ON public.ns_employees;
DROP TRIGGER IF EXISTS ns_advances_unsync_trg ON public.ns_advances;
DROP TRIGGER IF EXISTS ns_leaves_unsync_trg ON public.ns_leaves;
-- and the function they called, which has nothing left to sync
DROP FUNCTION IF EXISTS public.ns_hr_unsync();

COMMIT;
