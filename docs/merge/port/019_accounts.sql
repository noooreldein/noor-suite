-- The chart of accounts moves to columns. Account ids repeat across companies
-- (51 ids are used by more than one company here, 'acc_1' is the first asset in
-- every one), so the key is (org_id, id), not id.

-- no DROP: this file runs on every deploy, and dropping the table would
-- throw away rows that are not in the JSONB. If a key change is ever needed,
-- write it as an ALTER in its own migration.
CREATE TABLE IF NOT EXISTS public.ns_led_accounts (
  id         text NOT NULL,
  org_id     text NOT NULL,
  user_id    uuid,
  code       text,
  name       text NOT NULL DEFAULT '',
  acct_type  text,
  parent     text,
  is_group   boolean NOT NULL DEFAULT false,
  opening    numeric(16,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE INDEX IF NOT EXISTS ns_led_accounts_code_idx ON public.ns_led_accounts (org_id, code);

ALTER TABLE public.ns_led_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_led_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_led_accounts_read ON public.ns_led_accounts;
CREATE POLICY ns_led_accounts_read ON public.ns_led_accounts FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_led_accounts_write ON public.ns_led_accounts;
CREATE POLICY ns_led_accounts_write ON public.ns_led_accounts FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_led_accounts TO authenticated;

CREATE OR REPLACE FUNCTION public.ns_led_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_led_accounts (id, org_id, user_id, code, name, acct_type, parent, is_group, opening, created_at, updated_at)
  VALUES (v_id, p_org, p_user, NULLIF(p_data->>'code',''), COALESCE(p_data->>'name',''), NULLIF(p_data->>'type',''),
          NULLIF(p_data->>'parent',''), COALESCE((p_data->>'isGroup')::boolean, false),
          COALESCE(NULLIF(p_data->>'opening','')::numeric, 0), COALESCE(p_created, now()), now())
  ON CONFLICT (org_id, id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, acct_type = EXCLUDED.acct_type,
    parent = EXCLUDED.parent, is_group = EXCLUDED.is_group, opening = EXCLUDED.opening, updated_at = now();
END; $$;

CREATE OR REPLACE FUNCTION public.ns_accounts_led_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_led_sync(NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_accounts_led_unsync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN DELETE FROM public.ns_led_accounts WHERE org_id = OLD.org_id AND id = COALESCE(OLD.data->>'id', OLD.id); RETURN OLD; END; $$;

DROP TRIGGER IF EXISTS ns_accounts_led_sync_trg ON public.ns_accounts;
CREATE TRIGGER ns_accounts_led_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_accounts FOR EACH ROW EXECUTE FUNCTION public.ns_accounts_led_sync();
DROP TRIGGER IF EXISTS ns_accounts_led_unsync_trg ON public.ns_accounts;
CREATE TRIGGER ns_accounts_led_unsync_trg AFTER DELETE ON public.ns_accounts FOR EACH ROW EXECUTE FUNCTION public.ns_accounts_led_unsync();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_accounts WHERE data ? 'id' LOOP
    PERFORM public.ns_led_sync(r.org_id, r.user_id, r.data, r.created_at);
  END LOOP;
END $$;
