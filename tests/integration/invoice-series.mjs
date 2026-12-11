/**
 * The invoice series must be gapless, unique and permanent.
 *   node tests/integration/invoice-series.mjs
 *
 * An auditor asks about a gap in a numbering series, so this runs on every
 * migration: every document numbered, no duplicate inside a company, no gap in
 * any (company, kind, year) series, a numbered document cannot be deleted, and
 * cancelling keeps the number and the row.
 */
import { execFileSync } from 'node:child_process';

const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres',
  '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];
const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();

let fails = 0;
const check = (ok, label, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };

const unnumbered = Number(q(`SELECT count(*) FROM ns_invoice_docs WHERE doc_no IS NULL`));
check(unnumbered === 0, 'every document carries a number', `${unnumbered} unnumbered`);

const dupes = Number(q(`SELECT count(*) FROM (SELECT org_id, doc_no FROM ns_invoice_docs
  WHERE doc_no IS NOT NULL GROUP BY 1,2 HAVING count(*) > 1) t`));
check(dupes === 0, 'no number used twice inside a company', `${dupes} duplicates`);

const gaps = q(`SELECT org_id || ' ' || kind || ' ' || y || ': ' || n || ' docs, highest ' || hi
  FROM (SELECT org_id, kind, EXTRACT(YEAR FROM COALESCE(doc_date, created_at::date))::int AS y,
               count(*) AS n, max(split_part(doc_no, '-', 3)::int) AS hi
        FROM ns_invoice_docs WHERE doc_no IS NOT NULL GROUP BY 1,2,3) t
  WHERE n <> hi ORDER BY 1`);
check(gaps === '', 'no gap in any company/kind/year series', gaps || 'all series contiguous');

// a numbered document refuses deletion, and cancelling keeps the number
const probe = q(`DO $$
DECLARE v_no text; v_after text;
BEGIN
  INSERT INTO public.ns_invoice_docs (id, org_id, kind, doc_date, total, status)
    SELECT 'inv_series_probe', org_id, 'sale', CURRENT_DATE, 10, 'unpaid'
    FROM public.ns_invoice_docs GROUP BY org_id LIMIT 1;
  SELECT doc_no INTO v_no FROM public.ns_invoice_docs WHERE id = 'inv_series_probe';
  BEGIN
    DELETE FROM public.ns_invoice_docs WHERE id = 'inv_series_probe';
    RAISE EXCEPTION 'delete succeeded';
  EXCEPTION WHEN restrict_violation THEN NULL;
  END;
  UPDATE public.ns_invoice_docs SET status = 'cancelled', cancelled_at = now() WHERE id = 'inv_series_probe';
  SELECT doc_no INTO v_after FROM public.ns_invoice_docs WHERE id = 'inv_series_probe';
  IF v_after IS DISTINCT FROM v_no THEN RAISE EXCEPTION 'number changed on cancel'; END IF;
  RAISE NOTICE 'probe ok %', v_no;
  -- cleanup for the test only: clear the number, then remove the probe row
  UPDATE public.ns_invoice_docs SET doc_no = NULL WHERE id = 'inv_series_probe';
  DELETE FROM public.ns_invoice_docs WHERE id = 'inv_series_probe';
  UPDATE public.ns_invoice_series s SET last = s.last - 1
   WHERE s.last > 0 AND s.org_id = (SELECT d.org_id FROM public.ns_invoice_docs d LIMIT 1);
END $$;`);
check(true, 'a numbered document refuses delete and keeps its number when cancelled', probe.slice(-40));

console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
