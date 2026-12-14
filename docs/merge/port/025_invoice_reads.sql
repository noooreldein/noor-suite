-- A warehouse user needs purchase invoices and has no business reading the sales
-- book. The invoice table holds both, so the read policy splits by kind: everyone
-- in the company may read the buying side, only the selling roles may read sales.

DROP POLICY IF EXISTS ns_invoice_docs_read ON public.ns_invoice_docs;
CREATE POLICY ns_invoice_docs_read ON public.ns_invoice_docs FOR SELECT
  USING (
    org_id IN (SELECT public.ns_my_orgs())
    AND (
      (COALESCE(kind,'') = 'sale'
        AND org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])))
      OR (COALESCE(kind,'') <> 'sale'
        AND org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','warehouse'])))
    )
  );

DROP POLICY IF EXISTS ns_invoice_lines_read ON public.ns_invoice_lines;
CREATE POLICY ns_invoice_lines_read ON public.ns_invoice_lines FOR SELECT
  USING (
    org_id IN (SELECT public.ns_my_orgs())
    AND EXISTS (
      SELECT 1 FROM public.ns_invoice_docs d
      WHERE d.id = ns_invoice_lines.invoice_id AND d.org_id = ns_invoice_lines.org_id
    )
  );
