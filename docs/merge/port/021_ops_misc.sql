-- Company settings, activity log and work orders to columns. All three are keyed
-- on (org_id, id) like every ported table since branches and accounts showed that
-- a global id is not unique in this app.

-- no DROP: this file runs on every deploy, and dropping the table would
-- throw away rows that are not in the JSONB. If a key change is ever needed,
-- write it as an ALTER in its own migration.
CREATE TABLE IF NOT EXISTS public.ns_co_company_settings (
  id                text NOT NULL,
  org_id            text NOT NULL,
  user_id           uuid,
  po_approval_limit numeric(14,2),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

-- no DROP: this file runs on every deploy, and dropping the table would
-- throw away rows that are not in the JSONB. If a key change is ever needed,
-- write it as an ALTER in its own migration.
CREATE TABLE IF NOT EXISTS public.ns_aud_activity (
  id          text NOT NULL,
  org_id      text NOT NULL,
  user_id     uuid,
  at          timestamptz,
  actor       text,
  kind        text,
  ref         text,
  text        text,
  month       text,
  total       numeric(14,2),
  doc         text,
  doc_type    text,
  revision    int,
  client_ip   text,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
CREATE INDEX IF NOT EXISTS ns_aud_activity_at_idx ON public.ns_aud_activity (org_id, at DESC);

-- no DROP: this file runs on every deploy, and dropping the table would
-- throw away rows that are not in the JSONB. If a key change is ever needed,
-- write it as an ALTER in its own migration.
CREATE TABLE IF NOT EXISTS public.ns_wo_work_orders (
  id           text NOT NULL,
  org_id       text NOT NULL,
  user_id      uuid,
  number       text,
  customer_id  text,
  technician   text,
  description  text,
  status       text,
  due_date     date,
  delivered_at timestamptz,
  parts        jsonb NOT NULL DEFAULT '[]'::jsonb,
  labor        jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal     numeric(14,2) NOT NULL DEFAULT 0,
  vat          numeric(14,2) NOT NULL DEFAULT 0,
  total        numeric(14,2) NOT NULL DEFAULT 0,
  invoice_id   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
CREATE INDEX IF NOT EXISTS ns_wo_work_orders_status_idx ON public.ns_wo_work_orders (org_id, status);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_co_company_settings','ns_aud_activity','ns_wo_work_orders'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()))', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_write', t);
    EXECUTE format($f$CREATE POLICY %I ON public.%I FOR ALL
      USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))
      WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))$f$, t || '_write', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.ns_misc_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'companySettings' THEN
    INSERT INTO public.ns_co_company_settings (id, org_id, user_id, po_approval_limit, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'poApprovalLimit','')::numeric, COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET po_approval_limit = EXCLUDED.po_approval_limit, updated_at = now();
  ELSIF p_which = 'activity' THEN
    INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, month, total, doc, doc_type,
        revision, client_ip, user_agent, created_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'at','')::timestamptz, NULLIF(p_data->>'by',''), NULLIF(p_data->>'kind',''),
        NULLIF(p_data->>'ref',''), NULLIF(p_data->>'text',''), NULLIF(p_data->>'month',''),
        NULLIF(p_data->>'total','')::numeric, NULLIF(p_data->>'doc',''), NULLIF(p_data->>'doc_type',''),
        NULLIF(p_data->>'revision','')::int, NULLIF(p_data->>'client_ip',''), NULLIF(p_data->>'user_agent',''),
        COALESCE(p_created, now()))
    ON CONFLICT (org_id, id) DO UPDATE SET at = EXCLUDED.at, actor = EXCLUDED.actor, kind = EXCLUDED.kind,
      ref = EXCLUDED.ref, text = EXCLUDED.text, month = EXCLUDED.month, total = EXCLUDED.total, doc = EXCLUDED.doc,
      doc_type = EXCLUDED.doc_type, revision = EXCLUDED.revision, client_ip = EXCLUDED.client_ip,
      user_agent = EXCLUDED.user_agent;
  ELSIF p_which = 'workOrders' THEN
    INSERT INTO public.ns_wo_work_orders (id, org_id, user_id, number, customer_id, technician, description, status,
        due_date, delivered_at, parts, labor, subtotal, vat, total, invoice_id, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'number',''), NULLIF(p_data->>'customerId',''),
        NULLIF(p_data->>'technician',''), NULLIF(p_data->>'description',''), NULLIF(p_data->>'status',''),
        NULLIF(p_data->>'dueDate','')::date, NULLIF(p_data->>'deliveredAt','')::timestamptz,
        COALESCE(p_data->'parts','[]'::jsonb), COALESCE(p_data->'labor','[]'::jsonb),
        COALESCE(NULLIF(p_data->>'subtotal','')::numeric,0), COALESCE(NULLIF(p_data->>'vat','')::numeric,0),
        COALESCE(NULLIF(p_data->>'total','')::numeric,0), NULLIF(p_data->>'invoiceId',''),
        COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET number = EXCLUDED.number, customer_id = EXCLUDED.customer_id,
      technician = EXCLUDED.technician, description = EXCLUDED.description, status = EXCLUDED.status,
      due_date = EXCLUDED.due_date, delivered_at = EXCLUDED.delivered_at, parts = EXCLUDED.parts, labor = EXCLUDED.labor,
      subtotal = EXCLUDED.subtotal, vat = EXCLUDED.vat, total = EXCLUDED.total, invoice_id = EXCLUDED.invoice_id,
      updated_at = now();
  END IF;
END; $$;

CREATE OR REPLACE FUNCTION public.ns_misc_row_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_misc_sync(TG_ARGV[0], NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_misc_row_unsync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(OLD.data->>'id', OLD.id);
BEGIN
  IF TG_ARGV[0] = 'companySettings' THEN DELETE FROM public.ns_co_company_settings WHERE org_id = OLD.org_id AND id = v_id;
  ELSIF TG_ARGV[0] = 'activity' THEN DELETE FROM public.ns_aud_activity WHERE org_id = OLD.org_id AND id = v_id;
  ELSIF TG_ARGV[0] = 'workOrders' THEN DELETE FROM public.ns_wo_work_orders WHERE org_id = OLD.org_id AND id = v_id;
  END IF;
  RETURN OLD; END; $$;

DROP TRIGGER IF EXISTS ns_company_settings_misc_sync_trg ON public.ns_company_settings;
CREATE TRIGGER ns_company_settings_misc_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_company_settings FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_sync('companySettings');
DROP TRIGGER IF EXISTS ns_company_settings_misc_unsync_trg ON public.ns_company_settings;
CREATE TRIGGER ns_company_settings_misc_unsync_trg AFTER DELETE ON public.ns_company_settings FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_unsync('companySettings');
DROP TRIGGER IF EXISTS ns_activity_misc_sync_trg ON public.ns_activity;
CREATE TRIGGER ns_activity_misc_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_activity FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_sync('activity');
DROP TRIGGER IF EXISTS ns_activity_misc_unsync_trg ON public.ns_activity;
CREATE TRIGGER ns_activity_misc_unsync_trg AFTER DELETE ON public.ns_activity FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_unsync('activity');
DROP TRIGGER IF EXISTS ns_work_orders_misc_sync_trg ON public.ns_work_orders;
CREATE TRIGGER ns_work_orders_misc_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_work_orders FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_sync('workOrders');
DROP TRIGGER IF EXISTS ns_work_orders_misc_unsync_trg ON public.ns_work_orders;
CREATE TRIGGER ns_work_orders_misc_unsync_trg AFTER DELETE ON public.ns_work_orders FOR EACH ROW EXECUTE FUNCTION public.ns_misc_row_unsync('workOrders');

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_company_settings WHERE data ? 'id' LOOP
    PERFORM public.ns_misc_sync('companySettings', r.org_id, r.user_id, r.data, r.created_at); END LOOP;
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_activity WHERE data ? 'id' LOOP
    PERFORM public.ns_misc_sync('activity', r.org_id, r.user_id, r.data, r.created_at); END LOOP;
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_work_orders WHERE data ? 'id' LOOP
    PERFORM public.ns_misc_sync('workOrders', r.org_id, r.user_id, r.data, r.created_at); END LOOP;
END $$;
