-- 075: every definer function that takes a company id carries the policy's own question.
--
-- Eleven functions take a company id, run as their owner — which bypasses the row policies —
-- and never check that the caller belongs to that company. They are safe today only because
-- nobody granted them to `authenticated`, and that is not a property of the function: the next
-- migration that grants one, or a `GRANT ... ON ALL FUNCTIONS`, opens the door and nothing in
-- the function notices.
--
-- So each one asks the question the policy would have asked: a signed-in caller may act only
-- on a company they belong to, and naming someone else's raises. The scheduler and the owner
-- have no `auth.uid()` and are not restricted — they are the ones allowed to act across
-- companies, and they act as themselves.
--
-- Two more turned up when the guard was extended to functions that are not granted today:
-- ns_hr_payroll_sync and ns_period_is_closed take a company id and never check it either.
--
-- One of them was a SQL function and could not hold a guard statement; it is plpgsql now, and
-- it refuses rather than returning a number computed for a company the caller cannot see.

CREATE OR REPLACE FUNCTION public.ns_period_close(p_period text, p_user uuid, p_org text, p_name text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.ns_closed_periods (org_id, period, closed_at, closed_by, closed_by_name)
  VALUES (p_org, p_period, now(), p_user, p_name)
  ON CONFLICT (org_id, period) DO UPDATE
    SET closed_at = now(), closed_by = p_user, closed_by_name = p_name, reopened_at = NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ns_period_reopen(p_period text, p_user uuid, p_org text, p_name text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  UPDATE public.ns_closed_periods
     SET reopened_at = now(), reopened_by = p_user, reopened_by_name = p_name
   WHERE org_id = p_org AND period = p_period AND reopened_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'period % is not closed for company %', p_period, p_org USING ERRCODE = 'check_violation';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ns_product_stock_apply(p_org text, p_product text, p_branch text, p_qty numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  -- p_qty is the quantity the branch should hold after this write, not a movement.
  -- A caller that holds a movement adds it to the current quantity first, which is
  -- what ns_apply_op does before it calls this; passing the movement itself would
  -- set the shelf to the size of the sale.
  IF p_qty IS NOT NULL AND p_qty < 0 THEN
    RAISE EXCEPTION 'stock cannot be set below zero: product % in branch % would become %', p_product, COALESCE(p_branch, 'main'), p_qty
      USING ERRCODE = '23514',
            HINT = 'Pass the resulting quantity (current + movement), not the movement.';
  END IF;
  INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
  VALUES (p_org, p_product, COALESCE(p_branch, 'main'), p_qty)
  ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
END;
$function$;

CREATE OR REPLACE FUNCTION public.ns_invoice_save(p_e jsonb, p_user uuid, p_org text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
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

CREATE OR REPLACE FUNCTION public.ns_journal_save(p_e jsonb, p_user uuid, p_org text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ns_journal_entries WHERE id = p_e->>'id' AND org_id <> p_org) THEN
    RAISE EXCEPTION 'journal entry % belongs to another company', p_e->>'id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- a journal that does not balance is not a journal, it is a wrong number in
  -- the books: refuse it here, in the same transaction, rather than let the trial
  -- balance carry the difference until someone notices a quarter later
  DECLARE
    v_debit numeric := 0;
    v_credit numeric := 0;
    v_lines integer := 0;
  BEGIN
    SELECT COALESCE(sum(COALESCE((l.line->>'debit')::numeric, (l.line->>'d')::numeric, 0)), 0),
           COALESCE(sum(COALESCE((l.line->>'credit')::numeric, (l.line->>'c')::numeric, 0)), 0),
           count(*)
      INTO v_debit, v_credit, v_lines
      FROM jsonb_array_elements(COALESCE(p_e->'lines', '[]'::jsonb)) AS l(line);

    IF v_lines < 2 THEN
      RAISE EXCEPTION 'journal % needs at least two lines', p_e->>'id' USING ERRCODE = 'check_violation';
    END IF;
    IF abs(v_debit - v_credit) > 0.005 THEN
      RAISE EXCEPTION 'journal % does not balance: debit % credit %', p_e->>'id', v_debit, v_credit
        USING ERRCODE = 'check_violation';
    END IF;
  END;

  INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref, created_at, updated_at)
  VALUES (p_e->>'id', p_org, p_user, NULLIF(p_e->>'date', '')::date, p_e->>'note', p_e->>'source',
          NULLIF(p_e->>'ref', ''), COALESCE(NULLIF(p_e->>'createdAt', '')::timestamptz, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    entry_date = EXCLUDED.entry_date, note = EXCLUDED.note, source = EXCLUDED.source,
    ref = EXCLUDED.ref, updated_at = now();

  DELETE FROM public.ns_journal_lines WHERE entry_id = p_e->>'id';
  -- the same two shapes the backfill accepts: {code, debit, credit} and the
  -- older {a, d, c} that names its account by an alias
  INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit)
  SELECT p_org, p_e->>'id', (l.ord - 1),
         COALESCE(NULLIF(l.line->>'code', ''),
                  CASE l.line->>'a'
                    WHEN 'cash' THEN '1101'
                    WHEN 'bank' THEN '1102'
                    WHEN 'inventory' THEN '1103'
                    WHEN 'receivable' THEN '1104'
                    WHEN 'payable' THEN '2101'
                    WHEN 'vat' THEN '2102'
                    WHEN 'capital' THEN '3101'
                    WHEN 'revenue' THEN '4101'
                    WHEN 'sales' THEN '4101'
                    WHEN 'cogs' THEN '5101'
                    WHEN 'purchases' THEN '1103'
                    WHEN 'salaries' THEN '5201'
                    WHEN 'rent' THEN '5202'
                    WHEN 'utilities' THEN '5203'
                    ELSE '5204' END),
         COALESCE((l.line->>'debit')::numeric, (l.line->>'d')::numeric, 0),
         COALESCE((l.line->>'credit')::numeric, (l.line->>'c')::numeric, 0)
  FROM jsonb_array_elements(COALESCE(p_e->'lines', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ns_misc_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'companySettings' THEN
    INSERT INTO public.ns_co_company_settings (id, org_id, user_id, po_approval_limit, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'poApprovalLimit','')::numeric, COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET po_approval_limit = EXCLUDED.po_approval_limit, updated_at = now();
  ELSIF p_which = 'activity' THEN
    INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, month, total, doc, doc_type,
        revision, client_ip, user_agent, created_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'at','')::timestamptz, NULLIF(p_data->>'by',''), NULLIF(p_data->>'kind',''),
        NULLIF(p_data->>'ref',''), NULLIF(p_data->>'text',''), NULLIF(p_data->>'month',''),
        NULLIF(p_data->>'total','')::numeric, NULLIF(p_data->>'doc',''), NULLIF(p_data->>'doc_type',''),
        NULLIF(p_data->>'revision','')::int, NULLIF(p_data->>'client_ip',''), NULLIF(p_data->>'user_agent',''),
        COALESCE(p_created, now()))
    ON CONFLICT (org_id, id) DO UPDATE SET at = EXCLUDED.at, actor = EXCLUDED.actor, kind = EXCLUDED.kind,
      ref = EXCLUDED.ref, text = EXCLUDED.text, month = EXCLUDED.month, total = EXCLUDED.total, doc = EXCLUDED.doc,
      doc_type = EXCLUDED.doc_type, revision = EXCLUDED.revision, client_ip = EXCLUDED.client_ip,
      user_agent = EXCLUDED.user_agent;
  ELSIF p_which = 'workOrders' THEN
    INSERT INTO public.ns_wo_work_orders (id, org_id, user_id, number, customer_id, technician, description, status,
        due_date, delivered_at, parts, labor, subtotal, vat, total, invoice_id, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'number',''), NULLIF(p_data->>'customerId',''),
        NULLIF(p_data->>'technician',''), NULLIF(p_data->>'description',''), NULLIF(p_data->>'status',''),
        NULLIF(p_data->>'dueDate','')::date, NULLIF(p_data->>'deliveredAt','')::timestamptz,
        COALESCE(p_data->'parts','[]'::jsonb), COALESCE(p_data->'labor','[]'::jsonb),
        COALESCE(NULLIF(p_data->>'subtotal','')::numeric,0), COALESCE(NULLIF(p_data->>'vat','')::numeric,0),
        COALESCE(NULLIF(p_data->>'total','')::numeric,0), NULLIF(p_data->>'invoiceId',''),
        COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET number = EXCLUDED.number, customer_id = EXCLUDED.customer_id,
      technician = EXCLUDED.technician, description = EXCLUDED.description, status = EXCLUDED.status,
      due_date = EXCLUDED.due_date, delivered_at = EXCLUDED.delivered_at, parts = EXCLUDED.parts, labor = EXCLUDED.labor,
      subtotal = EXCLUDED.subtotal, vat = EXCLUDED.vat, total = EXCLUDED.total, invoice_id = EXCLUDED.invoice_id,
      updated_at = now();
  END IF;
END; $function$;

CREATE OR REPLACE FUNCTION public.ns_hr_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone, p_updated timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id text := COALESCE(p_data->>'id', '');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'employees' THEN
    INSERT INTO public.ns_hr_employees (id, org_id, user_id, name, role, department, phone, salary, allowances, deductions, leave_balance, hired_at, salary_history, created_at, updated_at)
    VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'role',''), NULLIF(p_data->>'department',''),
            NULLIF(p_data->>'phone',''), COALESCE(NULLIF(p_data->>'salary','')::numeric,0),
            COALESCE(NULLIF(p_data->>'allowances','')::numeric,0), COALESCE(NULLIF(p_data->>'deductions','')::numeric,0),
            NULLIF(p_data->>'leaveBalance','')::numeric, NULLIF(p_data->>'hiredAt','')::date, p_data->'salaryHistory',
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, department = EXCLUDED.department,
      phone = EXCLUDED.phone, salary = EXCLUDED.salary, allowances = EXCLUDED.allowances, deductions = EXCLUDED.deductions,
      leave_balance = EXCLUDED.leave_balance, hired_at = EXCLUDED.hired_at, salary_history = EXCLUDED.salary_history, updated_at = now();
  ELSIF p_which = 'advances' THEN
    INSERT INTO public.ns_hr_advances (id, org_id, user_id, employee_id, amount, remaining, issued_on, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'employeeId',''), COALESCE(NULLIF(p_data->>'amount','')::numeric,0),
            COALESCE(NULLIF(p_data->>'remaining','')::numeric,0), NULLIF(p_data->>'date','')::date,
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET employee_id = EXCLUDED.employee_id, amount = EXCLUDED.amount,
      remaining = EXCLUDED.remaining, issued_on = EXCLUDED.issued_on, updated_at = now();
  ELSIF p_which = 'leaves' THEN
    INSERT INTO public.ns_hr_leaves (id, org_id, user_id, employee_id, leave_type, from_date, to_date, days, status, requested_at, approved_at, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'employeeId',''), NULLIF(p_data->>'type',''),
            NULLIF(p_data->>'from','')::date, NULLIF(p_data->>'to','')::date,
            COALESCE(NULLIF(p_data->>'days','')::numeric,0), NULLIF(p_data->>'status',''),
            NULLIF(p_data->>'requestedAt','')::timestamptz, NULLIF(p_data->>'approvedAt','')::timestamptz,
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET employee_id = EXCLUDED.employee_id, leave_type = EXCLUDED.leave_type,
      from_date = EXCLUDED.from_date, to_date = EXCLUDED.to_date, days = EXCLUDED.days, status = EXCLUDED.status,
      requested_at = EXCLUDED.requested_at, approved_at = EXCLUDED.approved_at, updated_at = now();
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ns_op_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'branches' THEN
    INSERT INTO public.ns_op_branches (id, org_id, user_id, name, address, created_at, updated_at)
    VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'address',''), COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, updated_at = now();
  ELSIF p_which = 'shifts' THEN
    INSERT INTO public.ns_op_shifts (id, org_id, user_id, opened_at, closed_at, opening_cash, counted_cash,
        expected_cash, cash_diff, sales_count, sales_total, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'openedAt','')::timestamptz, NULLIF(p_data->>'closedAt','')::timestamptz,
        COALESCE(NULLIF(p_data->>'openingCash','')::numeric,0), NULLIF(p_data->>'countedCash','')::numeric,
        NULLIF(p_data->>'expectedCash','')::numeric, NULLIF(p_data->>'diff','')::numeric,
        NULLIF(p_data->>'salesCount','')::int, NULLIF(p_data->>'salesTotal','')::numeric,
        COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET opened_at = EXCLUDED.opened_at, closed_at = EXCLUDED.closed_at,
      opening_cash = EXCLUDED.opening_cash, counted_cash = EXCLUDED.counted_cash, expected_cash = EXCLUDED.expected_cash,
      cash_diff = EXCLUDED.cash_diff, sales_count = EXCLUDED.sales_count, sales_total = EXCLUDED.sales_total, updated_at = now();
  END IF;
END; $function$;

CREATE OR REPLACE FUNCTION public.ns_crm_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_crm_leads (id, org_id, user_id, name, company, phone, stage, value, notes, created_at, updated_at)
  VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'company',''), NULLIF(p_data->>'phone',''),
          NULLIF(p_data->>'stage',''), COALESCE(NULLIF(p_data->>'value','')::numeric,0), NULLIF(p_data->>'notes',''),
          COALESCE(p_created, now()), now())
  ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, company = EXCLUDED.company, phone = EXCLUDED.phone,
    stage = EXCLUDED.stage, value = EXCLUDED.value, notes = EXCLUDED.notes, updated_at = now();
END; $function$;

CREATE OR REPLACE FUNCTION public.ns_led_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  -- A definer function bypasses the row policies, so it carries the policy's own question:
  -- a signed-in caller may only act on a company they belong to. The scheduler and the owner
  -- have no auth.uid() and are not restricted by this. Without this line the only thing
  -- protecting the function is that nobody granted it yet — which the next migration can undo.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_led_accounts (id, org_id, user_id, code, name, acct_type, parent, is_group, opening, created_at, updated_at)
  VALUES (v_id, p_org, p_user, NULLIF(p_data->>'code',''), COALESCE(p_data->>'name',''), NULLIF(p_data->>'type',''),
          NULLIF(p_data->>'parent',''), COALESCE((p_data->>'isGroup')::boolean, false),
          COALESCE(NULLIF(p_data->>'opening','')::numeric, 0), COALESCE(p_created, now()), now())
  ON CONFLICT (org_id, id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, acct_type = EXCLUDED.acct_type,
    parent = EXCLUDED.parent, is_group = EXCLUDED.is_group, opening = EXCLUDED.opening, updated_at = now();
END; $function$;

CREATE OR REPLACE FUNCTION public.ns_invoice_outstanding(p_org text, p_invoice text, p_total numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- It was a SQL function, so it could not carry a guard statement; as plpgsql it can, and a
  -- caller outside the company gets a refusal rather than a silently wrong number.
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  RETURN GREATEST(0, round(p_total - COALESCE((
    SELECT sum(amount) FROM public.ns_payments
     WHERE org_id = p_org AND invoice_id = p_invoice
  ), 0), 2));
END
$function$;

CREATE OR REPLACE FUNCTION public.ns_hr_payroll_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id text := COALESCE(p_data->>'id',''); v_pos int := 0; l jsonb;
BEGIN
  -- the same guard as the eleven above: the policy's question, asked by the function
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_hr_payroll_runs (id, org_id, user_id, run_month, run_date, gross, total, advances, status,
      journal_account, paid_from, cancelled_at, cancelled_by, reversal_ref, created_at, updated_at)
  VALUES (v_id, p_org, p_user, NULLIF(p_data->>'month',''), NULLIF(p_data->>'date','')::date,
      NULLIF(p_data->>'gross','')::numeric, COALESCE(NULLIF(p_data->>'total','')::numeric,0),
      NULLIF(p_data->>'advances','')::numeric, NULLIF(p_data->>'status',''),
      NULLIF(p_data->>'journalAccount',''), NULLIF(p_data->>'paidFrom',''),
      NULLIF(p_data->>'cancelledAt','')::timestamptz, NULLIF(p_data->>'cancelledBy',''), NULLIF(p_data->>'reversalRef',''),
      COALESCE(p_created, now()), now())
  ON CONFLICT (id) DO UPDATE SET run_month = EXCLUDED.run_month, run_date = EXCLUDED.run_date, gross = EXCLUDED.gross,
    total = EXCLUDED.total, advances = EXCLUDED.advances, status = EXCLUDED.status,
    journal_account = EXCLUDED.journal_account, paid_from = EXCLUDED.paid_from, cancelled_at = EXCLUDED.cancelled_at,
    cancelled_by = EXCLUDED.cancelled_by, reversal_ref = EXCLUDED.reversal_ref, updated_at = now();

  DELETE FROM public.ns_hr_payroll_lines WHERE run_id = v_id;
  FOR l IN SELECT * FROM jsonb_array_elements(COALESCE(p_data->'lines','[]'::jsonb)) LOOP
    INSERT INTO public.ns_hr_payroll_lines (id, run_id, org_id, employee_id, name, salary, allowances, deductions,
        gross, net, advance, unpaid, position)
    VALUES (v_id || ':' || v_pos, v_id, p_org, NULLIF(l->>'employeeId',''), NULLIF(l->>'name',''),
        NULLIF(l->>'salary','')::numeric, NULLIF(l->>'allowances','')::numeric, NULLIF(l->>'deductions','')::numeric,
        NULLIF(l->>'gross','')::numeric, COALESCE(NULLIF(l->>'net','')::numeric,0),
        NULLIF(l->>'advance','')::numeric, NULLIF(l->>'unpaid','')::numeric, v_pos);
    v_pos := v_pos + 1;
  END LOOP;
END; $function$;

-- ns_period_is_closed is a SQL function like ns_invoice_outstanding was: plpgsql so it can
-- refuse rather than answer a question about a company the caller cannot see.
CREATE OR REPLACE FUNCTION public.ns_period_is_closed(p_org text, p_date date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.ns_closed_periods
     WHERE org_id = p_org
       AND period = to_char(p_date, 'YYYY-MM')
       AND reopened_at IS NULL
  );
END
$function$;
