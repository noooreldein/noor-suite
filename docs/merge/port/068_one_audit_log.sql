-- Two audit logs, one survivor.
--
-- 001 ported the business app's ns_audit_logs; the Suite writes ns_aud_activity, the
-- app already loads it (backend.ts), and the record history will read it. Keeping two
-- logs means two writers and a history that shows half of what happened.
--
-- The merge does not delete the record of what happened in the old app, so this is a
-- backfill first and a drop second. On a database where ns_audit_logs is empty — which
-- is every database that never ran the business app — the backfill copies nothing and
-- the drop removes an empty table. Where it has rows, they move across with their
-- actor, time, entity and detail, and the ids are derived so a re-run is a no-op.
--
-- The mapping is deliberately lossy in one place: ns_audit_logs.action is free text and
-- ns_aud_activity.kind is the app's own vocabulary, so the action is carried in `kind`
-- verbatim rather than guessed at. A reader sees the old app's word, which is the truth
-- about where the row came from.
INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, created_at)
SELECT
  'legacy_audit_' || l.id::text,
  l.org_id,
  COALESCE(l.actor_user_id, l.created_by_user_id),
  COALESCE(l.created_date, now()),
  l.actor_name,
  l.action,
  l.entity_id,
  NULLIF(concat_ws(' · ', l.entity, l.detail), ''),
  COALESCE(l.created_date, now())
FROM public.ns_audit_logs l
ON CONFLICT (org_id, id) DO NOTHING;

DO $$
DECLARE v_left integer;
BEGIN
  SELECT count(*) INTO v_left
  FROM public.ns_audit_logs l
  WHERE NOT EXISTS (
    SELECT 1 FROM public.ns_aud_activity a
    WHERE a.org_id = l.org_id AND a.id = 'legacy_audit_' || l.id::text
  );
  IF v_left > 0 THEN
    -- Never drop rows we could not carry: the merge must not lose history.
    RAISE EXCEPTION 'ns_audit_logs still has % row(s) that did not reach ns_aud_activity; not dropping', v_left;
  END IF;
END $$;

DROP TABLE IF EXISTS public.ns_audit_logs;
