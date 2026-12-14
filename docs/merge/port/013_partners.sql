-- ---------------------------------------------------------------------------
-- 013 — partners as rows
--
-- Customers and suppliers lived in JSONB, so the statement, the ageing report
-- and the invoice list could not join to a name. The row carries the contact
-- facts; `terms` and `paymentTerms` were two names for the same idea and are
-- one column here (the app reads whichever it finds).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_business_partners (
  id           text PRIMARY KEY,
  org_id       text NOT NULL,
  user_id      uuid,
  name         text NOT NULL DEFAULT '',
  type         text,
  phone        text,
  email        text,
  address      text,
  payment_terms integer,
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_business_partners_org_idx ON public.ns_business_partners (org_id, name);
CREATE INDEX IF NOT EXISTS ns_business_partners_type_idx ON public.ns_business_partners (org_id, type);

ALTER TABLE public.ns_business_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_business_partners FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_business_partners_read ON public.ns_business_partners;
CREATE POLICY ns_business_partners_read ON public.ns_business_partners FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_business_partners_write ON public.ns_business_partners;
CREATE POLICY ns_business_partners_write ON public.ns_business_partners FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_business_partners TO authenticated;

INSERT INTO public.ns_business_partners (id, org_id, user_id, name, type, phone, email, address, payment_terms, notes, created_at, updated_at)
SELECT COALESCE(p.data->>'id', p.id), p.org_id, p.user_id, COALESCE(p.data->>'name', ''),
       NULLIF(p.data->>'type', ''), NULLIF(p.data->>'phone', ''), NULLIF(p.data->>'email', ''),
       NULLIF(p.data->>'address', ''),
       COALESCE(NULLIF(p.data->>'paymentTerms', '')::int, NULLIF(p.data->>'terms', '')::int),
       NULLIF(p.data->>'notes', ''),
       COALESCE(NULLIF(p.data->>'createdAt', '')::timestamptz, p.created_at, now()),
       COALESCE(p.updated_at, p.created_at, now())
FROM public.ns_partners p
WHERE p.data ? 'id'
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ns_partners_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_business_partners (id, org_id, user_id, name, type, phone, email, address, payment_terms, notes, created_at, updated_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id, COALESCE(NEW.data->>'name', ''),
          NULLIF(NEW.data->>'type', ''), NULLIF(NEW.data->>'phone', ''), NULLIF(NEW.data->>'email', ''),
          NULLIF(NEW.data->>'address', ''),
          COALESCE(NULLIF(NEW.data->>'paymentTerms', '')::int, NULLIF(NEW.data->>'terms', '')::int),
          NULLIF(NEW.data->>'notes', ''),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, type = EXCLUDED.type, phone = EXCLUDED.phone, email = EXCLUDED.email,
    address = EXCLUDED.address, payment_terms = EXCLUDED.payment_terms, notes = EXCLUDED.notes,
    updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_partners_sync_trg ON public.ns_partners;
CREATE TRIGGER ns_partners_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_partners
  FOR EACH ROW EXECUTE FUNCTION public.ns_partners_sync();

-- the partner list with the numbers that belong to it, from the documents
CREATE OR REPLACE FUNCTION public.ns_partner_list(p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'type', p.type, 'phone', p.phone, 'email', p.email,
      'address', p.address, 'paymentTerms', p.payment_terms, 'notes', p.notes,
      'salesTotal', COALESCE((SELECT SUM(d.total) FROM public.ns_invoice_docs d
                              WHERE d.partner_id = p.id AND d.kind = 'sale' AND COALESCE(d.status,'') <> 'cancelled'), 0),
      'outstanding', COALESCE((SELECT SUM(d.total - d.collected) FROM public.ns_invoice_docs d
                              WHERE d.partner_id = p.id AND d.kind = 'sale' AND COALESCE(d.status,'') <> 'cancelled'
                                AND d.total - d.collected > 0), 0)
    ) ORDER BY p.name), '[]'::jsonb)
  FROM public.ns_business_partners p
  WHERE p.org_id IN (SELECT public.ns_my_orgs())
    AND (p_search IS NULL OR p_search = '' OR p.name ILIKE '%' || p_search || '%' OR p.phone ILIKE '%' || p_search || '%');
$$;
REVOKE ALL ON FUNCTION public.ns_partner_list(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_partner_list(text) TO authenticated;
