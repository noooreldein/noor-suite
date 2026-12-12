-- Leads move to columns. Ids are unique across companies here (26 rows, 26 ids),
-- but the table is still keyed on (org_id, id): the key costs nothing and the
-- branch and account ports both lost rows to a global id.
-- no DROP: this file runs on every deploy, and dropping the table would
-- throw away rows that are not in the JSONB. If a key change is ever needed,
-- write it as an ALTER in its own migration.
CREATE TABLE IF NOT EXISTS public.ns_crm_leads (
  id         text NOT NULL,
  org_id     text NOT NULL,
  user_id    uuid,
  name       text NOT NULL DEFAULT '',
  company    text,
  phone      text,
  stage      text,
  value      numeric(14,2) NOT NULL DEFAULT 0,
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
CREATE INDEX IF NOT EXISTS ns_crm_leads_stage_idx ON public.ns_crm_leads (org_id, stage);

ALTER TABLE public.ns_crm_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_crm_leads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_crm_leads_read ON public.ns_crm_leads;
CREATE POLICY ns_crm_leads_read ON public.ns_crm_leads FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_crm_leads_write ON public.ns_crm_leads;
CREATE POLICY ns_crm_leads_write ON public.ns_crm_leads FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','sales'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','sales'])));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_crm_leads TO authenticated;

CREATE OR REPLACE FUNCTION public.ns_crm_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_crm_leads (id, org_id, user_id, name, company, phone, stage, value, notes, created_at, updated_at)
  VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'company',''), NULLIF(p_data->>'phone',''),
          NULLIF(p_data->>'stage',''), COALESCE(NULLIF(p_data->>'value','')::numeric,0), NULLIF(p_data->>'notes',''),
          COALESCE(p_created, now()), now())
  ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, company = EXCLUDED.company, phone = EXCLUDED.phone,
    stage = EXCLUDED.stage, value = EXCLUDED.value, notes = EXCLUDED.notes, updated_at = now();
END; $$;

CREATE OR REPLACE FUNCTION public.ns_leads_crm_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_crm_sync(NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_leads_crm_unsync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN DELETE FROM public.ns_crm_leads WHERE org_id = OLD.org_id AND id = COALESCE(OLD.data->>'id', OLD.id); RETURN OLD; END; $$;

DROP TRIGGER IF EXISTS ns_leads_crm_sync_trg ON public.ns_leads;
CREATE TRIGGER ns_leads_crm_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_leads FOR EACH ROW EXECUTE FUNCTION public.ns_leads_crm_sync();
DROP TRIGGER IF EXISTS ns_leads_crm_unsync_trg ON public.ns_leads;
CREATE TRIGGER ns_leads_crm_unsync_trg AFTER DELETE ON public.ns_leads FOR EACH ROW EXECUTE FUNCTION public.ns_leads_crm_unsync();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_leads WHERE data ? 'id' LOOP
    PERFORM public.ns_crm_sync(r.org_id, r.user_id, r.data, r.created_at);
  END LOOP;
END $$;
