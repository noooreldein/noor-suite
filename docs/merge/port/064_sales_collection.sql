-- Collecting money is one call the server owns, and it can be retried.
--
-- The screen used to write three things itself: the payment row, its entry, and a new
-- `collected` on the invoice computed from what the tab was showing. Two devices each
-- collecting the balance both succeed there, and the invoice ends up collected twice while
-- both screens look right. A retry after a lost answer doubles it too.
--
-- What this function owns:
--   * the invoice is read FOR UPDATE and its collected amount comes from the server's copy;
--   * a collection larger than the outstanding is refused, and the sentence names the balance;
--   * the payment id is the idempotency key: the same collection sent twice writes one row,
--     one entry, and moves `collected` once;
--   * the status is derived here — paid when nothing is left, partial when something is —
--     never typed by the caller;
--   * the entry is written in the same transaction as the payment, with its id derived from
--     the payment's, so a replay cannot post a second entry.

CREATE OR REPLACE FUNCTION public.ns_payment_save(p_payment jsonb, p_org text, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_id text := p_payment->>'id';
  v_invoice text := p_payment->>'invoiceId';
  v_amount numeric := COALESCE((p_payment->>'amount')::numeric, 0);
  v_method text := COALESCE(p_payment->>'method', 'cash');
  v_total numeric;
  v_collected numeric;
  v_left numeric;
  v_status text;
  v_entry text := 'jp_' || COALESCE(p_payment->>'id', '');
  v_line jsonb;
  v_pos integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_orgs_with_roles(ARRAY['owner'::text,'manager'::text,'accountant'::text,'cashier'::text,'sales'::text]) o
     WHERE o = p_org
  ) THEN
    RAISE EXCEPTION 'not a member of company % with rights to collect', p_org
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- the invoice, locked: the balance this call checks against is the server's own collected
  -- column, not the caller's view, and the lock is what serialises two devices collecting
  -- the same balance — the second one waits, then sees the first one's payment
  SELECT total, collected INTO v_total, v_collected
    FROM public.ns_invoice_docs
   WHERE org_id = p_org AND id = v_invoice
   FOR UPDATE;

  IF v_total IS NULL THEN
    RAISE EXCEPTION 'invoice % does not exist in company %', v_invoice, p_org
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- already written: this is a retry, and it must not collect anything a second time
  IF EXISTS (SELECT 1 FROM public.ns_payments WHERE org_id = p_org AND id = v_id) THEN
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'duplicate', true,
                              'collected', v_collected, 'total', v_total,
                              'outstanding', v_total - v_collected,
                              'status', (SELECT status FROM public.ns_invoice_docs WHERE org_id = p_org AND id = v_invoice));
  END IF;

  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'a collection of % is not money', v_amount
      USING ERRCODE = 'check_violation';
  END IF;

  v_left := v_total - v_collected;
  IF v_amount > v_left + 0.005 THEN
    RAISE EXCEPTION 'collection of % exceeds the % outstanding on invoice %', v_amount, round(v_left, 2), v_invoice
      USING ERRCODE = 'check_violation', HINT = 'collect the balance, not more';
  END IF;


  INSERT INTO public.ns_payments (id, org_id, invoice_id, partner_id, paid_on, amount, method, reference, note, taken_by)
  VALUES (v_id, p_org, v_invoice, NULLIF(p_payment->>'partnerId', ''), COALESCE((p_payment->>'date')::date, current_date),
          v_amount, v_method, NULLIF(p_payment->>'reference', ''), p_payment->>'note',
          NULLIF(p_payment->>'takenBy', '')::uuid);

  v_collected := v_collected + v_amount;
  v_status := CASE WHEN v_collected >= v_total - 0.005 THEN 'paid'
                   WHEN v_collected > 0 THEN 'partial'
                   ELSE 'unpaid' END;

  -- the typed table is the one the guard and the reports read, so it is written first
  UPDATE public.ns_invoice_docs
     SET collected = v_collected, status = v_status, updated_at = now()
   WHERE org_id = p_org AND id = v_invoice;

  -- the entry, in the same transaction: a payment whose entry is missing is a till that took
  -- money the ledger never heard about
  IF NOT EXISTS (SELECT 1 FROM public.ns_journal_entries WHERE id = v_entry) THEN
    INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref)
    VALUES (v_entry, p_org, NULLIF(p_payment->>'takenBy', '')::uuid,
            COALESCE((p_payment->>'date')::date, current_date),
            p_payment->>'note', 'payment', v_invoice);
    FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
    LOOP
      INSERT INTO public.ns_journal_lines (org_id, entry_id, "position", code, debit, credit)
      VALUES (p_org, v_entry, v_pos, v_line->>'code',
              COALESCE((v_line->>'debit')::numeric, 0), COALESCE((v_line->>'credit')::numeric, 0));
      v_pos := v_pos + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'collected', v_collected, 'total', v_total,
                            'outstanding', v_total - v_collected, 'status', v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.ns_payment_save(jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ns_payment_save(jsonb, text, jsonb) TO authenticated;
