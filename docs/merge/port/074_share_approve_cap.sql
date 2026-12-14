-- 074: an anonymous endpoint that writes a row per call, with no ceiling.
--
-- ns_share_approve is granted to anon on purpose: the share link is the authorization, and a
-- customer who was sent a document should be able to approve it without an account. What it
-- also did was accept every call from the same link forever, writing an approval row and an
-- activity row each time — a public link is a public write endpoint, and the only thing
-- standing between it and a full table was politeness.
--
-- The cap is per link and per hour, and it is small: a link is approved by a person, once,
-- and a retry after a lost response is the only legitimate repeat. Beyond the cap the function
-- answers `too_many` instead of writing, so a caller learns why rather than being told it
-- worked.
CREATE OR REPLACE FUNCTION public.ns_share_approve(p_token text, p_name text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.ns_share_links;
  v_recent int;
  v_cap constant int := 5;
BEGIN
  IF p_name IS NULL OR length(btrim(p_name)) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'name_required');
  END IF;
  SELECT * INTO v_row FROM public.ns_share_links
    WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
      AND revoked_at IS NULL AND expires_at > now();
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found'); END IF;

  -- how many times this link has been approved in the last hour, counted before writing
  SELECT count(*) INTO v_recent FROM public.ns_share_approvals
    WHERE link_id = v_row.id AND approved_at > now() - interval '1 hour';
  IF v_recent >= v_cap THEN
    RETURN jsonb_build_object('ok', false, 'code', 'too_many');
  END IF;

  INSERT INTO public.ns_share_approvals (id, link_id, org_id, viewer_name, revision)
  VALUES ('apr_' || encode(gen_random_bytes(8), 'hex'), v_row.id, v_row.org_id, btrim(p_name), v_row.revision);

  INSERT INTO public.ns_activity (id, org_id, user_id, data)
  VALUES ('act_' || encode(gen_random_bytes(8), 'hex'), v_row.org_id, NULL,
          jsonb_build_object(
            'kind','share.approve','ref',v_row.id,'doc',v_row.doc_id,'doc_type',v_row.doc_type,
            'revision',v_row.revision,'by',btrim(p_name),'at',now(),
            'client_ip', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'x-forwarded-for', ''),
            'user_agent', COALESCE(nullif(current_setting('request.headers', true), '')::jsonb->>'user-agent', '')
          ));

  RETURN jsonb_build_object('ok', true, 'revision', v_row.revision, 'document', v_row.snapshot,
                            'approval', jsonb_build_object('name', btrim(p_name), 'revision', v_row.revision));
END $$;
