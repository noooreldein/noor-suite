-- A document's three figures have to add up, and the database is what says so.
--
-- ns_invoice_docs has carried subtotal, vat and total as separate columns all along, and
-- nothing ever checked that they agreed: the client sent a total and the other two
-- defaulted to zero. From now on a document carries its net and its VAT, its total is
-- net + VAT and nothing else, and a row that disagrees is refused at the point of writing.
--
-- NOT VALID on purpose: the constraint refuses every new and updated row, and history
-- written before the three figures existed is left alone rather than deleted or silently
-- rewritten. Old rows stay readable; nothing new can be wrong.

ALTER TABLE public.ns_invoice_docs DROP CONSTRAINT IF EXISTS ns_invoice_docs_vat_adds_up;
ALTER TABLE public.ns_invoice_docs ADD CONSTRAINT ns_invoice_docs_vat_adds_up
  CHECK (round(subtotal + vat, 2) = round(total, 2)) NOT VALID;

COMMENT ON CONSTRAINT ns_invoice_docs_vat_adds_up ON public.ns_invoice_docs IS
  'net + VAT = total, to the piastre. Enforced on every new row; historical rows are exempt (NOT VALID) rather than rewritten.';
