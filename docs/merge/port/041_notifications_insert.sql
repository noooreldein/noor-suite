-- A low-stock notification was refused by row-level security.
--
-- ns_biz_notifications has one write policy: owner_user_id = auth.uid(), and the
-- column is NOT NULL with no default. The app inserts a notification without an
-- owner, so the row failed twice over (42501 from the policy, and a null owner
-- behind it), the bell never rang, and the row sat in the retry queue forever.
--
-- A member of a company may raise a notification for themselves in that company.
-- That is the whole permission this needs: it is their own bell.

BEGIN;

ALTER TABLE public.ns_biz_notifications ALTER COLUMN owner_user_id SET DEFAULT auth.uid();

GRANT INSERT, UPDATE ON public.ns_biz_notifications TO authenticated;

DROP POLICY IF EXISTS ns_notifications_member_insert ON public.ns_biz_notifications;
CREATE POLICY ns_notifications_member_insert ON public.ns_biz_notifications
  FOR INSERT
  WITH CHECK (
    owner_user_id = auth.uid()
    AND (org_id IS NULL OR org_id IN (SELECT ns_my_orgs()))
  );

COMMIT;
