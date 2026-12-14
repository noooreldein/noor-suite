-- 073: the reminder runner checked nothing.
--
-- ns_run_reminders is SECURITY DEFINER, granted to authenticated, and it walks every company's
-- open invoices and writes ns_reminders and ns_biz_notifications for each. Any signed-in user
-- from any company could call it, and a caller-supplied run_for defeated the idempotency. The
-- guard that exists for exactly this class — tests/sql/function-guards.sh — only looked at
-- functions that take a company id as an argument, so a function that takes a *date* and
-- reaches into every company walked straight past it.
--
-- The fix is the check inside the body, and the check is by caller: a signed-in user runs it
-- for their own companies only and may name one of them; the scheduler runs it as the owner
-- with no auth.uid() and covers every company.
-- Both signatures: a database built from the dump already carries the new one, and a
-- migration has to be re-appliable on top of the dump it produced (the drift gate applies
-- every migration to exactly that), so dropping only the old signature failed there.
DROP FUNCTION IF EXISTS public.ns_run_reminders(date, text);
DROP FUNCTION IF EXISTS public.ns_run_reminders(date);

CREATE FUNCTION public.ns_run_reminders(p_today date DEFAULT CURRENT_DATE, p_org text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r record;
  v_n int := 0;
  v_days int;
  v_kind text;
  v_title text;
  v_body text;
  v_caller uuid := auth.uid();
  v_scopes text[];
BEGIN
  IF v_caller IS NOT NULL THEN
    -- a person may only run the reminders for a company they belong to, and naming a company
    -- they do not belong to is refused rather than quietly ignored
    v_scopes := public.ns_my_orgs();
    IF v_scopes IS NULL OR array_length(v_scopes, 1) IS NULL THEN
      RAISE EXCEPTION 'not a member of any company' USING ERRCODE = '42501';
    END IF;
    IF p_org IS NOT NULL AND NOT (p_org = ANY(v_scopes)) THEN
      RAISE EXCEPTION 'not a member of company %', p_org USING ERRCODE = '42501';
    END IF;
  END IF;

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
      -- the scheduler sees every company; a person sees their own, and only the one they named
      AND (v_caller IS NULL OR i.org_id = ANY(v_scopes))
      AND (p_org IS NULL OR i.org_id = p_org)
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
    v_body := COALESCE('«' || r.customer || '» ', '')
              || 'فاتورة ' || COALESCE(r.doc_no || ' ', '') || 'بمبلغ ' || to_char(r.total, 'FM999G999G999G999')
              || CASE WHEN v_kind = 'due_soon'
                      THEN ' مستحقة في ' || r.due::text
                      ELSE ' متأخرة ' || abs(v_days)::text || ' يوم' END;

    INSERT INTO public.ns_biz_notifications (org_id, owner_user_id, created_by_user_id, title, message, type, read)
    SELECT r.org_id, m.user_id, m.user_id, v_title, v_body, 'invoice_reminder', false
    FROM public.ns_members m
    WHERE m.org_id = r.org_id AND m.role IN ('owner','manager');
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'created', v_n, 'run_for', p_today, 'org', p_org);
END $$;

REVOKE ALL ON FUNCTION public.ns_run_reminders(date, text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_run_reminders(date, text) TO authenticated;
