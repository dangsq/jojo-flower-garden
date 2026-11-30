-- Garden community: authenticated guest identities, atomic votes and private previews.
-- Target: jojos-garden-soil-v1-d1af581b3f4 (ap-shanghai), PostgreSQL mode.
-- No admin is provisioned here. Only a trusted management session may add admins.
-- This environment's auth.users uses sub (text) for the JWT subject; id is bigint.

CREATE SCHEMA garden_private;
REVOKE ALL ON SCHEMA garden_private FROM PUBLIC;
GRANT USAGE ON SCHEMA garden_private TO anon, authenticated, service_role;

CREATE TABLE public.garden_works (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL CHECK (owner_uid <> '' AND owner_uid <> 'anon'),
  client_request_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32),
  preview_path text NOT NULL UNIQUE CHECK (char_length(preview_path) BETWEEN 38 AND 180),
  model jsonb NOT NULL CHECK (jsonb_typeof(model) = 'object' AND octet_length(model::text) <= 2097152),
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'hidden', 'deleted')),
  votes bigint NOT NULL DEFAULT 0 CHECK (votes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_uid, client_request_id)
);
CREATE INDEX garden_works_public_new ON public.garden_works (created_at DESC, id DESC) WHERE status = 'published';
CREATE INDEX garden_works_public_popular ON public.garden_works (votes DESC, created_at DESC, id DESC) WHERE status = 'published';
CREATE INDEX garden_works_owner_created ON public.garden_works (owner_uid, created_at DESC);

CREATE TABLE public.garden_votes (
  owner_uid text NOT NULL CHECK (owner_uid <> '' AND owner_uid <> 'anon'),
  work_id uuid NOT NULL REFERENCES public.garden_works(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_uid, work_id)
);
CREATE INDEX garden_votes_owner_created ON public.garden_votes (owner_uid, created_at DESC);
CREATE INDEX garden_votes_work ON public.garden_votes (work_id);

CREATE TABLE public.garden_reports (
  owner_uid text NOT NULL CHECK (owner_uid <> '' AND owner_uid <> 'anon'),
  work_id uuid NOT NULL REFERENCES public.garden_works(id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_uid, work_id)
);
CREATE INDEX garden_reports_owner_created ON public.garden_reports (owner_uid, created_at DESC);
CREATE INDEX garden_reports_work_created ON public.garden_reports (work_id, created_at DESC);

CREATE TABLE public.garden_admins (
  uid text PRIMARY KEY CHECK (uid <> '' AND uid <> 'anon'),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.garden_works ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.garden_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.garden_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.garden_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garden_works, public.garden_votes, public.garden_reports, public.garden_admins FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.garden_works, public.garden_votes, public.garden_reports, public.garden_admins TO service_role;
-- Deliberately no business-table browser policies. Every request uses bounded RPCs.

CREATE FUNCTION garden_private.require_user() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uid text := auth.uid();
  v_role text := auth.role();
BEGIN
  -- A Publishable Key also has role=anon and a non-null sub='anon'. It is NOT a user.
  IF v_role IS NULL OR v_role NOT IN ('anon', 'authenticated')
     OR v_uid IS NULL OR v_uid IN ('', 'anon')
     OR coalesce(auth.jwt() #>> '{meta,platform}', '') = 'PublishableKey'
     OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.sub = v_uid) THEN
    RAISE EXCEPTION USING MESSAGE = 'GARDEN_AUTH_REQUIRED', ERRCODE = '42501';
  END IF;
  RETURN v_uid;
END;
$$;

CREATE FUNCTION garden_private.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(auth.role() IN ('anon', 'authenticated'), false)
    AND coalesce(auth.uid() NOT IN ('', 'anon'), false)
    AND coalesce(auth.jwt() #>> '{meta,platform}', '') <> 'PublishableKey'
    AND EXISTS (SELECT 1 FROM auth.users u WHERE u.sub = auth.uid())
    AND EXISTS (SELECT 1 FROM public.garden_admins a WHERE a.uid = auth.uid());
$$;

CREATE FUNCTION garden_private.require_admin() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user();
BEGIN
  IF NOT garden_private.is_admin() THEN
    RAISE EXCEPTION USING MESSAGE = 'GARDEN_FORBIDDEN', ERRCODE = '42501';
  END IF;
  RETURN v_uid;
END;
$$;

CREATE FUNCTION garden_private.work_json(p_work public.garden_works, p_voted boolean, p_uid text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', p_work.id, 'name', p_work.name, 'previewPath', p_work.preview_path,
    'createdAt', p_work.created_at, 'votes', p_work.votes, 'voted', coalesce(p_voted, false),
    'status', p_work.status, 'isOwner', coalesce(p_work.owner_uid = p_uid, false)
  );
$$;

CREATE FUNCTION garden_private.valid_point(p_point jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_value jsonb;
BEGIN
  IF jsonb_typeof(p_point) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p_point) <> 3 THEN RETURN false; END IF;
  FOR v_value IN SELECT value FROM jsonb_array_elements(p_point) LOOP
    IF jsonb_typeof(v_value) <> 'number' THEN RETURN false; END IF;
    IF abs(v_value::numeric) >= 5 THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE FUNCTION garden_private.validate_model(p_model jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cmd jsonb; v_point jsonb; v_stroke jsonb; v_type text; v_count integer;
  v_base text; v_cursor numeric; v_complexity integer := 0;
BEGIN
  IF jsonb_typeof(p_model) IS DISTINCT FROM 'object' OR octet_length(p_model::text) > 2097152
     OR p_model->'version' IS DISTINCT FROM '3'::jsonb
     OR p_model->'hasClay' IS DISTINCT FROM 'true'::jsonb
     OR jsonb_typeof(p_model->'history') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_model->'cursor') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
  END IF;
  v_count := jsonb_array_length(p_model->'history');
  v_cursor := (p_model->>'cursor')::numeric;
  IF v_count > 1000 OR v_cursor <> trunc(v_cursor) OR v_cursor < 0 OR v_cursor > v_count THEN
    RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
  END IF;
  IF p_model->'baseField' IS NOT NULL AND p_model->'baseField' <> 'null'::jsonb THEN
    IF jsonb_typeof(p_model->'baseField') <> 'string' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
    v_base := p_model->>'baseField';
    IF length(v_base) <> 987696 OR v_base !~ '^[A-Za-z0-9+/]+$'
       OR octet_length(decode(v_base, 'base64')) <> 740772 THEN
      RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
    END IF;
  ELSIF v_cursor = 0 THEN
    RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
  END IF;
  FOR v_cmd IN SELECT value FROM jsonb_array_elements(p_model->'history') LOOP
    IF jsonb_typeof(v_cmd) <> 'object' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
    v_type := v_cmd->>'type';
    IF v_type = 'shape' THEN
      IF (v_cmd->>'kind') IS NULL OR v_cmd->>'kind' NOT IN ('free', 'calla', 'knot', 'puff')
         OR (v_cmd ? 'flowerName' AND jsonb_typeof(v_cmd->'flowerName') <> 'string') THEN
        RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
      END IF;
      CONTINUE;
    END IF;
    IF v_type IS NULL OR v_type NOT IN ('add', 'paint', 'smooth', 'deform')
       OR jsonb_typeof(v_cmd->'radius') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
    IF (v_cmd->>'radius')::numeric NOT BETWEEN 0.08 AND 1 THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
    IF v_type = 'deform' THEN
      IF v_cmd ? 'strokes' THEN
        IF jsonb_typeof(v_cmd->'strokes') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
        IF jsonb_array_length(v_cmd->'strokes') NOT BETWEEN 1 AND 256 THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
        FOR v_stroke IN SELECT value FROM jsonb_array_elements(v_cmd->'strokes') LOOP
          IF NOT garden_private.valid_point(v_stroke->'point') OR NOT garden_private.valid_point(v_stroke->'delta') THEN
            RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
          END IF;
        END LOOP;
        v_complexity := v_complexity + jsonb_array_length(v_cmd->'strokes');
      ELSE
        IF NOT garden_private.valid_point(v_cmd->'point') OR NOT garden_private.valid_point(v_cmd->'delta') THEN
          RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
        END IF;
        v_complexity := v_complexity + 1;
      END IF;
    ELSE
      IF jsonb_typeof(v_cmd->'points') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
      IF jsonb_array_length(v_cmd->'points') NOT BETWEEN 1 AND 1200 THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
      FOR v_point IN SELECT value FROM jsonb_array_elements(v_cmd->'points') LOOP
        IF NOT garden_private.valid_point(v_point) THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
      END LOOP;
      v_complexity := v_complexity + jsonb_array_length(v_cmd->'points');
      IF v_type = 'smooth' THEN
        IF jsonb_typeof(v_cmd->'strength') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
        IF (v_cmd->>'strength')::numeric <= 0 OR (v_cmd->>'strength')::numeric > 1 THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
      ELSIF coalesce(v_cmd->>'ink', '') !~ '^#[a-fA-F0-9]{6}$' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT';
      END IF;
    END IF;
    IF v_complexity > 20000 THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION public.garden_list_works(p_page integer DEFAULT 1, p_size integer DEFAULT 24, p_scope text DEFAULT 'public', p_sort text DEFAULT 'new') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uid text := nullif(auth.uid(), 'anon'); v_total bigint; v_page integer; v_pages integer; v_items jsonb;
  v_size integer := greatest(1, least(coalesce(p_size, 24), 48));
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('public', 'mine') OR p_sort IS NULL
     OR p_sort NOT IN ('new', 'newest', 'latest', 'popular', 'votes') THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  IF p_scope = 'mine' THEN v_uid := garden_private.require_user(); END IF;
  SELECT count(*) INTO v_total FROM public.garden_works w
    WHERE (p_scope = 'public' AND w.status = 'published') OR (p_scope = 'mine' AND w.owner_uid = v_uid);
  v_pages := greatest(1, ceil(v_total::numeric / v_size)::integer);
  v_page := greatest(1, least(coalesce(p_page, 1), v_pages));
  SELECT coalesce(jsonb_agg(q.item ORDER BY q.rank), '[]'::jsonb) INTO v_items FROM (
    SELECT garden_private.work_json(w, EXISTS (SELECT 1 FROM public.garden_votes v WHERE v.owner_uid = v_uid AND v.work_id = w.id), v_uid) AS item,
      row_number() OVER (ORDER BY CASE WHEN p_sort IN ('popular', 'votes') THEN w.votes END DESC NULLS LAST, w.created_at DESC, w.id DESC) AS rank
    FROM public.garden_works w
    WHERE (p_scope = 'public' AND w.status = 'published') OR (p_scope = 'mine' AND w.owner_uid = v_uid)
    ORDER BY CASE WHEN p_sort IN ('popular', 'votes') THEN w.votes END DESC NULLS LAST, w.created_at DESC, w.id DESC
    LIMIT v_size OFFSET (v_page - 1)::bigint * v_size
  ) q;
  RETURN jsonb_build_object('items', v_items, 'page', v_page, 'pages', v_pages, 'total', v_total);
END;
$$;

CREATE FUNCTION public.garden_get_work(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_work public.garden_works; v_uid text := nullif(auth.uid(), 'anon'); v_privileged boolean;
BEGIN
  SELECT * INTO v_work FROM public.garden_works WHERE id = p_id;
  v_privileged := coalesce(v_work.owner_uid = v_uid, false) OR garden_private.is_admin();
  IF NOT FOUND OR (v_work.status <> 'published' AND NOT v_privileged) THEN
    RAISE EXCEPTION 'GARDEN_NOT_FOUND';
  END IF;
  RETURN jsonb_build_object('work', garden_private.work_json(v_work,
    EXISTS (SELECT 1 FROM public.garden_votes WHERE owner_uid = v_uid AND work_id = p_id), v_uid),
    'model', CASE WHEN v_privileged THEN v_work.model ELSE NULL END);
END;
$$;

CREATE FUNCTION public.garden_publish_work(p_name text, p_preview_path text, p_model jsonb, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user(); v_work public.garden_works; v_name text := btrim(p_name);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('garden:' || v_uid, 0));
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  SELECT * INTO v_work FROM public.garden_works WHERE owner_uid = v_uid AND client_request_id = p_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object('work', garden_private.work_json(v_work,
      EXISTS (SELECT 1 FROM public.garden_votes WHERE owner_uid = v_uid AND work_id = v_work.id), v_uid), 'duplicate', true);
  END IF;
  IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 32 OR v_name ~ '[[:cntrl:]]'
     OR p_preview_path IS DISTINCT FROM v_uid || '/' || p_request_id::text || '.png' THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  PERFORM garden_private.validate_model(p_model);
  IF (SELECT count(*) FROM public.garden_works WHERE owner_uid = v_uid AND created_at > now() - interval '1 hour') >= 5
     OR (SELECT count(*) FROM public.garden_works WHERE owner_uid = v_uid AND created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'GARDEN_RATE_LIMIT';
  END IF;
  -- Lock the stored preview against a concurrent owner update/delete during publication.
  PERFORM 1 FROM storage.objects WHERE bucket_id = 'garden-previews' AND name = p_preview_path AND owner_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  INSERT INTO public.garden_works (owner_uid, client_request_id, name, preview_path, model)
    VALUES (v_uid, p_request_id, v_name, p_preview_path, p_model) RETURNING * INTO v_work;
  RETURN jsonb_build_object('work', garden_private.work_json(v_work, false, v_uid), 'duplicate', false);
END;
$$;

CREATE FUNCTION public.garden_vote(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user(); v_work public.garden_works; v_inserted integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('garden:' || v_uid, 0));
  SELECT * INTO v_work FROM public.garden_works WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_work.status <> 'published' THEN RAISE EXCEPTION 'GARDEN_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.garden_votes WHERE owner_uid = v_uid AND work_id = p_id) THEN
    RETURN jsonb_build_object('votes', v_work.votes, 'voted', true, 'duplicate', true);
  END IF;
  IF (SELECT count(*) FROM public.garden_votes WHERE owner_uid = v_uid AND created_at > now() - interval '24 hours') >= 200 THEN
    RAISE EXCEPTION 'GARDEN_RATE_LIMIT';
  END IF;
  INSERT INTO public.garden_votes (owner_uid, work_id) VALUES (v_uid, p_id) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 1 THEN
    UPDATE public.garden_works SET votes = votes + 1, updated_at = now() WHERE id = p_id RETURNING * INTO v_work;
  END IF;
  RETURN jsonb_build_object('votes', v_work.votes, 'voted', true, 'duplicate', v_inserted = 0);
END;
$$;

CREATE FUNCTION public.garden_remove_work(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user(); v_work public.garden_works;
BEGIN
  SELECT * INTO v_work FROM public.garden_works WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR (v_work.owner_uid <> v_uid AND NOT garden_private.is_admin()) THEN RAISE EXCEPTION 'GARDEN_NOT_FOUND'; END IF;
  UPDATE public.garden_works SET status = 'deleted', updated_at = now() WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION public.garden_report_work(p_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user(); v_reason text := btrim(p_reason);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('garden:' || v_uid, 0));
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 240 THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  PERFORM 1 FROM public.garden_works WHERE id = p_id AND status = 'published' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GARDEN_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.garden_reports WHERE owner_uid = v_uid AND work_id = p_id) THEN RETURN jsonb_build_object('ok', true); END IF;
  IF (SELECT count(*) FROM public.garden_reports WHERE owner_uid = v_uid AND created_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'GARDEN_RATE_LIMIT';
  END IF;
  INSERT INTO public.garden_reports (owner_uid, work_id, reason) VALUES (v_uid, p_id, v_reason) ON CONFLICT DO NOTHING;
  -- Reports do not change visibility. Only an assigned admin can hide a work.
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION public.garden_admin_list(p_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_admin(); v_total bigint; v_pages integer; v_page integer; v_items jsonb;
BEGIN
  SELECT count(*) INTO v_total FROM public.garden_works WHERE status <> 'deleted';
  v_pages := greatest(1, ceil(v_total::numeric / 24)::integer);
  v_page := greatest(1, least(coalesce(p_page, 1), v_pages));
  SELECT coalesce(jsonb_agg(q.item ORDER BY q.report_count DESC, q.created_at DESC, q.id DESC), '[]'::jsonb) INTO v_items FROM (
    SELECT garden_private.work_json(w, EXISTS (SELECT 1 FROM public.garden_votes v WHERE v.owner_uid = v_uid AND v.work_id = w.id), v_uid)
      || jsonb_build_object('reportCount', (SELECT count(*) FROM public.garden_reports r WHERE r.work_id = w.id),
        'reports', (SELECT coalesce(jsonb_agg(jsonb_build_object('reason', rr.reason, 'createdAt', rr.created_at)), '[]'::jsonb)
          FROM (SELECT reason, created_at FROM public.garden_reports WHERE work_id = w.id ORDER BY created_at DESC LIMIT 10) rr)) AS item,
      (SELECT count(*) FROM public.garden_reports r WHERE r.work_id = w.id) AS report_count, w.created_at, w.id
    FROM public.garden_works w WHERE w.status <> 'deleted'
    ORDER BY report_count DESC, w.created_at DESC, w.id DESC LIMIT 24 OFFSET (v_page - 1)::bigint * 24
  ) q;
  RETURN jsonb_build_object('items', v_items, 'page', v_page, 'pages', v_pages, 'total', v_total);
END;
$$;

CREATE FUNCTION public.garden_admin_moderate(p_id uuid, p_status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM garden_private.require_admin();
  IF p_status IS NULL OR p_status NOT IN ('published', 'hidden') THEN RAISE EXCEPTION 'GARDEN_INVALID_INPUT'; END IF;
  UPDATE public.garden_works SET status = p_status, updated_at = now() WHERE id = p_id AND status <> 'deleted';
  IF NOT FOUND THEN RAISE EXCEPTION 'GARDEN_NOT_FOUND'; END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION garden_private.preview_writable(p_name text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user();
BEGIN
  -- Serialize storage mutation with publication. VOLATILE gives the post-lock
  -- reference check a fresh snapshot, closing the upload-vs-publish race.
  PERFORM pg_advisory_xact_lock(hashtextextended('garden:' || v_uid, 0));
  RETURN split_part(p_name, '/', 1) = v_uid
    AND substr(p_name, length(v_uid) + 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$'
    AND NOT EXISTS (SELECT 1 FROM public.garden_works w WHERE w.preview_path = p_name);
END;
$$;

CREATE FUNCTION garden_private.preview_readable(p_name text, p_owner text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (coalesce(auth.role() IN ('anon', 'authenticated'), false)
    AND coalesce(auth.uid() NOT IN ('', 'anon'), false) AND p_owner = auth.uid()
    AND coalesce(auth.jwt() #>> '{meta,platform}', '') <> 'PublishableKey'
    AND EXISTS (SELECT 1 FROM auth.users u WHERE u.sub = auth.uid()))
    OR garden_private.is_admin()
    OR EXISTS (SELECT 1 FROM public.garden_works w WHERE w.preview_path = p_name AND w.status = 'published');
$$;

CREATE FUNCTION garden_private.preview_insertable(p_name text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_uid text := garden_private.require_user();
BEGIN
  -- preview_writable takes the same per-user transaction lock as publish/vote.
  IF NOT garden_private.preview_writable(p_name) THEN RETURN false; END IF;
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'garden-previews' AND split_part(name, '/', 1) = v_uid) >= 100
     OR (SELECT count(*) FROM storage.objects WHERE bucket_id = 'garden-previews' AND split_part(name, '/', 1) = v_uid AND created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'GARDEN_RATE_LIMIT';
  END IF;
  RETURN true;
END;
$$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('garden-previews', 'garden-previews', false, 1048576, ARRAY['image/png']);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY garden_preview_read ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'garden-previews' AND garden_private.preview_readable(name, owner_id));
CREATE POLICY garden_preview_insert ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'garden-previews' AND garden_private.preview_insertable(name));
CREATE POLICY garden_preview_update ON storage.objects FOR UPDATE TO anon, authenticated
  USING (bucket_id = 'garden-previews' AND owner_id = auth.uid() AND garden_private.preview_writable(name))
  WITH CHECK (bucket_id = 'garden-previews' AND owner_id = auth.uid() AND garden_private.preview_writable(name));
CREATE POLICY garden_preview_delete ON storage.objects FOR DELETE TO anon, authenticated
  USING (bucket_id = 'garden-previews' AND owner_id = auth.uid() AND garden_private.preview_writable(name));

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA garden_private FROM PUBLIC;
GRANT EXECUTE ON FUNCTION garden_private.preview_readable(text, text), garden_private.preview_writable(text), garden_private.preview_insertable(text) TO anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA garden_private TO service_role;
REVOKE ALL ON FUNCTION public.garden_list_works(integer, integer, text, text), public.garden_get_work(uuid),
  public.garden_publish_work(text, text, jsonb, uuid), public.garden_vote(uuid), public.garden_remove_work(uuid),
  public.garden_report_work(uuid, text), public.garden_admin_list(integer), public.garden_admin_moderate(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.garden_list_works(integer, integer, text, text), public.garden_get_work(uuid),
  public.garden_publish_work(text, text, jsonb, uuid), public.garden_vote(uuid), public.garden_remove_work(uuid),
  public.garden_report_work(uuid, text), public.garden_admin_list(integer), public.garden_admin_moderate(uuid, text) TO anon, authenticated;
-- CloudBase may not enforce RPC EXECUTE grants at the gateway: write/admin RPCs
-- therefore always authenticate inside their bodies. Never remove those guards.
