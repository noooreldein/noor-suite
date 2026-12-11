-- Moving the rows that already exist in the JSONB collections into the ported
-- column tables. Tasks and notifications only: the ported invoices table is a
-- different business object (project and subscription billing), not the sales
-- invoice, so it does not receive these rows. See docs/merge/ci-notes.md and the
-- note at the top of 001_tables.sql.
--
-- Safe to run more than once: every insert is keyed by the old row id.

-- tasks: {title, assignee, stage, priority, due} -> columns
INSERT INTO public.ns_biz_tasks (id, org_id, created_by_user_id, title, status, priority, assignee_name, due_date, created_date)
SELECT (n.id)::uuid, n.org_id, n.user_id, COALESCE(n.data->>'title', '(بلا عنوان)'),
       COALESCE(n.data->>'stage', 'todo'), COALESCE(n.data->>'priority', 'medium'),
       n.data->>'assignee', NULLIF(n.data->>'due','')::date, COALESCE(n.created_at, now())
FROM public.ns_tasks n
WHERE n.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
ON CONFLICT (id) DO NOTHING;

-- notifications: {title, body, read} -> title, message, read
INSERT INTO public.ns_biz_notifications (id, org_id, created_by_user_id, title, message, type, read, created_date)
SELECT (n.id)::uuid, n.org_id, n.user_id, COALESCE(n.data->>'title',''), COALESCE(n.data->>'body',''),
       COALESCE(n.data->>'kind','info'), COALESCE((n.data->>'read')::boolean, false), COALESCE(n.created_at, now())
FROM public.ns_notifications n
WHERE n.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
ON CONFLICT (id) DO NOTHING;

-- The app's ids are text ('tsk_...', 'ntf_...'), not uuid, so the rows the app
-- wrote are not uuid-shaped and cannot live in a uuid key column. Until the app
-- writes uuid ids, the migration cannot carry them: this reports how many rows
-- are waiting rather than losing them silently.
SELECT 'tasks not migrated (non-uuid id)' AS what, count(*) FROM public.ns_tasks
WHERE id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
UNION ALL
SELECT 'notifications not migrated (non-uuid id)', count(*) FROM public.ns_notifications
WHERE id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
