-- A payroll run is a header plus its lines, and the two must land together.
--
-- The app used to write the run into the JSONB blob and let a trigger copy it
-- across; the lines were rebuilt from the blob on every change. That works until
-- two writes race, and a run whose header says 12,000 and whose lines add up to
-- 9,000 is a wrong number nobody notices. The journal already goes through one
-- function for the same reason (ns_journal_upsert). This is the payroll's.
--
-- The function is the only way to write a run: it upserts the header, replaces
-- the lines in the same transaction, and refuses a caller who is not an owner,
-- manager or accountant of the company.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_payroll_run_upsert(p_run jsonb, p_org text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_id      text;
  v_line    jsonb;
  v_pos     integer := 0;
  v_sum     numeric := 0;
  v_lines   jsonb;
BEGIN
  -- the caller must belong to the company, in a role that runs payroll
  IF NOT EXISTS (
    SELECT 1 FROM ns_orgs_with_roles(ARRAY['owner', 'manager', 'accountant']) o
    WHERE o = p_org
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;

  v_id := COALESCE(NULLIF(p_run->>'id', ''), 'pay_' || replace(gen_random_uuid()::text, '-', ''));
  v_lines := COALESCE(p_run->'lines', '[]'::jsonb);

  -- the run table is keyed by id alone, so an upsert could otherwise land on a
  -- row that belongs to another company. Refuse rather than overwrite.
  IF EXISTS (SELECT 1 FROM ns_hr_payroll_runs r WHERE r.id = v_id AND r.org_id <> p_org) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'id_belongs_to_another_company');
  END IF;

  -- the total the header carries must be the total of its lines: a run that
  -- says one thing and pays another is the defect this function exists to stop
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_sum := v_sum + COALESCE((v_line->>'net')::numeric, 0);
  END LOOP;

  IF p_run ? 'total' AND (p_run->>'total') IS NOT NULL
     AND abs(COALESCE((p_run->>'total')::numeric, 0) - v_sum) > 0.01 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'total_mismatch',
                              'total', (p_run->>'total')::numeric, 'lines_total', v_sum);
  END IF;

  INSERT INTO ns_hr_payroll_runs
    (id, org_id, run_month, run_date, gross, total, advances, status,
     journal_account, paid_from, cancelled_at, cancelled_by, reversal_ref)
  VALUES
    (v_id, p_org, p_run->>'month', (p_run->>'date')::date,
     COALESCE((p_run->>'gross')::numeric, 0), v_sum,
     COALESCE((p_run->>'advances')::numeric, 0), COALESCE(p_run->>'status', 'paid'),
     p_run->>'journalAccount', p_run->>'paidFrom',
     NULLIF(p_run->>'cancelledAt', '')::timestamptz, p_run->>'cancelledBy', p_run->>'reversalRef')
  ON CONFLICT (id) DO UPDATE SET
    run_month = EXCLUDED.run_month,
    run_date = EXCLUDED.run_date,
    gross = EXCLUDED.gross,
    total = EXCLUDED.total,
    advances = EXCLUDED.advances,
    status = EXCLUDED.status,
    journal_account = EXCLUDED.journal_account,
    paid_from = EXCLUDED.paid_from,
    cancelled_at = EXCLUDED.cancelled_at,
    cancelled_by = EXCLUDED.cancelled_by,
    reversal_ref = EXCLUDED.reversal_ref,
    updated_at = now();

  -- the lines are replaced, not merged: a run's lines are what the run says now
  DELETE FROM ns_hr_payroll_lines WHERE org_id = p_org AND run_id = v_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_pos := v_pos + 1;
    INSERT INTO ns_hr_payroll_lines
      (id, org_id, run_id, employee_id, name, salary, allowances, deductions,
       gross, net, advance, unpaid, position)
    VALUES
      (v_id || '_' || v_pos, p_org, v_id, v_line->>'employeeId', COALESCE(v_line->>'name', ''),
       COALESCE((v_line->>'salary')::numeric, 0), COALESCE((v_line->>'allowances')::numeric, 0),
       COALESCE((v_line->>'deductions')::numeric, 0), COALESCE((v_line->>'gross')::numeric, 0),
       COALESCE((v_line->>'net')::numeric, 0), COALESCE((v_line->>'advance')::numeric, 0),
       COALESCE((v_line->>'unpaid')::numeric, 0), v_pos);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'lines', v_pos, 'total', v_sum);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.ns_payroll_run_upsert(jsonb, text) TO authenticated;

COMMIT;
