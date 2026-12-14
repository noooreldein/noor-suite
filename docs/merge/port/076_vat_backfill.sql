-- 076: the journals that posted a document's gross are corrected, once, in the open.
--
-- Before the split landed, every document writer posted the gross total: a sale credited
-- revenue with what the customer paid, a purchase debited inventory with what the supplier
-- charged, and neither VAT account ever moved. New documents post the split now
-- (lib/vat.ts), so an install holds two kinds of entry: correct ones, and old ones whose
-- revenue is overstated by the VAT inside it. The old ones are the dangerous kind, because
-- the ledger still balances and the trial balance still ties — nothing on screen says a
-- figure is wrong.
--
-- What this migration does, and the four rules it obeys:
--
--   1. The document's own columns decide. ns_invoice_docs carries subtotal, vat and total,
--      so where those three agree the split is read from them and nothing is recomputed.
--      A document that says vat = 0 and subtotal = total says it carried no VAT, and that
--      is a statement, not a gap: it is left alone.
--   2. Where the document does not settle the split, the rate at the time of the document
--      decides — and where that rate is unknown the migration REFUSES, changes nothing,
--      and names the documents. There is no rate history in this database (the company
--      settings hold one current rate, not a series), so the only record of the rate a
--      document was issued at is the document's own e-invoice record, `etax`. Where that
--      is absent or its lines disagree, the answer is unknown, and a migration that
--      applied today's rate to an old document would be inventing a tax figure.
--   3. The original entry is never edited. A correcting entry is posted beside it, dated
--      the same day, so the period that was wrong carries the correction and the printed,
--      filed entry stays exactly as it was printed. If that period is closed the migration
--      refuses rather than moving the correction into a period nobody reported on.
--   4. A second run adds nothing. Every correcting entry has an id derived from the entry
--      it corrects (`vatfix_<entry id>`), so re-running finds it and stops.
--
-- The boundary, stated so it is not mistaken for coverage: this corrects journals that
-- name an invoice document (sale, purchase, return, POS — any source, matched on the
-- entry's `ref`), because that is where a document's own figures exist to read. Payroll,
-- shift-close, opening, closing and manual entries are not documents with VAT columns and
-- are outside this migration. Work orders and purchase orders are outside it too: they
-- post through the same helpers today but keep no net/VAT columns of their own, so there
-- is nothing to read a split from. Their history needs its own decision, not this default.
--
-- Nothing here runs unless every document in scope is settled. A half-corrected ledger
-- would carry a VAT balance that is neither zero nor right, and look as authoritative as a
-- correct one.

CREATE TEMP TABLE _vat_fix (
  entry_id   text PRIMARY KEY,
  org_id     text NOT NULL,
  doc_id     text NOT NULL,
  doc_label  text NOT NULL,
  entry_date date,
  vat        numeric(14,2),
  debit_code text,
  credit_code text,
  problem    text
);

DO $$
DECLARE
  r record;
  v_vat numeric;
  v_rate numeric;
  v_rates integer;
  v_debit text;
  v_credit text;
  v_problem text;
  v_gross numeric;
  v_problems text[];
  v_count integer;
BEGIN
  FOR r IN
    SELECT e.id, e.org_id, e.entry_date, e.ref, d.kind, d.doc_no,
           d.subtotal, d.vat, d.total, d.etax
      FROM public.ns_journal_entries e
      JOIN public.ns_invoice_docs d ON d.id = e.ref AND d.org_id = e.org_id
     WHERE NOT EXISTS (
             -- already split, or already corrected: an entry that touches either VAT
             -- account is not a gross posting any more
             SELECT 1 FROM public.ns_journal_lines l
              WHERE l.entry_id = e.id AND l.code IN ('1106', '2102'))
       AND NOT EXISTS (
             SELECT 1 FROM public.ns_journal_entries x WHERE x.id = 'vatfix_' || e.id)
     ORDER BY e.org_id, e.entry_date, e.id
  LOOP
    v_vat := NULL; v_problem := NULL; v_rate := NULL;

    -- which way the correction runs, from the document's kind, not from the entry's
    -- source string: the same sale can arrive as 'sale' or as 'pos'
    IF r.kind = 'sale' THEN
      v_debit := '4101'; v_credit := '2102';        -- revenue down, VAT owed up
      v_gross := COALESCE((SELECT l.credit FROM public.ns_journal_lines l
                            WHERE l.entry_id = r.id AND l.code = '4101'
                            ORDER BY l.credit DESC LIMIT 1), 0);
    ELSIF r.kind IN ('return', 'sale_return') THEN
      v_debit := '2102'; v_credit := '4101';        -- VAT owed down, revenue back up
      v_gross := COALESCE((SELECT l.debit FROM public.ns_journal_lines l
                            WHERE l.entry_id = r.id AND l.code = '4101'
                            ORDER BY l.debit DESC LIMIT 1), 0);
    ELSIF r.kind = 'purchase' THEN
      v_debit := '1106'; v_credit := '1103';        -- VAT claimable, inventory down
      v_gross := COALESCE((SELECT l.debit FROM public.ns_journal_lines l
                            WHERE l.entry_id = r.id AND l.code = '1103'
                            ORDER BY l.debit DESC LIMIT 1), 0);
    ELSE
      v_problem := format('kind %s is not a document this migration knows how to correct', r.kind);
    END IF;

    IF v_problem IS NULL THEN
      -- rule 1: the document's own three figures, when they agree with each other
      IF round(r.subtotal + r.vat, 2) = round(r.total, 2) THEN
        v_vat := r.vat;
      ELSE
        -- rule 2: the rate the document itself was issued at, if it recorded one and
        -- every line agrees on it. Anything else is unknown, and unknown is a refusal.
        SELECT count(DISTINCT (t->>'rate')::numeric), min((t->>'rate')::numeric)
          INTO v_rates, v_rate
          FROM jsonb_array_elements(COALESCE(r.etax->'taxableItems', '[]'::jsonb)) AS t;
        IF v_rates = 1 AND v_rate > 0 THEN
          v_vat := round(r.total - round(r.total / (1 + v_rate / 100), 2), 2);
        ELSE
          v_problem := format(
            'subtotal %s + vat %s is not total %s, and the document records no single VAT rate to read the split from',
            r.subtotal, r.vat, r.total);
        END IF;
      END IF;
    END IF;

    -- the correction has to land on money the entry actually holds: a gross posting
    -- carries the whole total on one account, so the VAT it contains has to be there
    IF v_problem IS NULL AND v_vat > 0 AND v_gross < v_vat THEN
      v_problem := format(
        'the entry carries %s on the account this correction would take VAT from, less than the %s of VAT it should hold',
        v_gross, v_vat);
    END IF;

    -- rule 3: the correction is dated with the entry it corrects, so it lands in the
    -- period that was wrong. A closed period is a decision for a person, not a migration.
    IF v_problem IS NULL AND v_vat > 0
       AND public.ns_period_is_closed(r.org_id, r.entry_date) THEN
      v_problem := format('its period (%s) is closed; reopen it, or decide where the correction belongs',
                          to_char(r.entry_date, 'YYYY-MM'));
    END IF;

    INSERT INTO _vat_fix (entry_id, org_id, doc_id, doc_label, entry_date, vat,
                          debit_code, credit_code, problem)
    VALUES (r.id, r.org_id, r.ref,
            format('%s %s', CASE r.kind WHEN 'purchase' THEN 'فاتورة مشتريات'
                                        WHEN 'sale' THEN 'فاتورة مبيعات'
                                        ELSE 'مرتجع' END,
                   COALESCE(r.doc_no, r.ref)),
            r.entry_date, v_vat, v_debit, v_credit, v_problem);
  END LOOP;

  SELECT count(*), array_agg(format('%s (%s): %s', doc_label, doc_id, problem) ORDER BY doc_id)
    INTO v_count, v_problems
    FROM _vat_fix WHERE problem IS NOT NULL;

  IF v_count > 0 THEN
    RAISE EXCEPTION '076: % document(s) cannot be corrected without guessing at their VAT — nothing was changed. First %: %',
      v_count, least(v_count, 10), array_to_string(v_problems[1:10], ' | ');
  END IF;
END $$;

-- rule 3: a new entry beside the old one, never an edit of it
INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref, created_at, updated_at)
SELECT 'vatfix_' || f.entry_id, f.org_id, NULL, f.entry_date,
       format('تصحيح ض.ق.م — %s', f.doc_label), 'vat_backfill', f.doc_id, now(), now()
  FROM _vat_fix f
 WHERE f.problem IS NULL AND f.vat > 0
ON CONFLICT (id) DO NOTHING;

-- rule 4: the lines follow the entry, and only for an entry that is not already written
INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit)
SELECT f.org_id, 'vatfix_' || f.entry_id, 0, f.debit_code, f.vat, 0
  FROM _vat_fix f
 WHERE f.problem IS NULL AND f.vat > 0
   AND NOT EXISTS (SELECT 1 FROM public.ns_journal_lines l WHERE l.entry_id = 'vatfix_' || f.entry_id)
UNION ALL
SELECT f.org_id, 'vatfix_' || f.entry_id, 1, f.credit_code, 0, f.vat
  FROM _vat_fix f
 WHERE f.problem IS NULL AND f.vat > 0
   AND NOT EXISTS (SELECT 1 FROM public.ns_journal_lines l WHERE l.entry_id = 'vatfix_' || f.entry_id);

DROP TABLE _vat_fix;
