-- CloudBase anonymous sessions have a signed real sub but do not persist users
-- in auth.users. Trust the gateway-verified user JWT, not a registered-user row.
-- Official references:
-- https://docs.cloudbase.net/authentication-v2/auth/manage-users
-- https://docs.cloudbase.net/authentication-v2/auth/auth-pg
-- PublishableKey also has role=anon, but its sub is the literal 'anon'. It must
-- still be rejected for every mutation, private library and owner-only upload.

CREATE OR REPLACE FUNCTION garden_private.require_user() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uid text := auth.uid();
  v_role text := auth.role();
BEGIN
  IF v_role IS NULL OR v_role NOT IN ('anon', 'authenticated')
     OR v_uid IS NULL OR btrim(v_uid) = '' OR v_uid = 'anon'
     OR coalesce(auth.jwt() #>> '{meta,platform}', '') = 'PublishableKey' THEN
    RAISE EXCEPTION USING MESSAGE = 'GARDEN_AUTH_REQUIRED', ERRCODE = '42501';
  END IF;
  RETURN v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION garden_private.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(auth.role() IN ('anon', 'authenticated'), false)
    AND coalesce(btrim(auth.uid()) <> '' AND auth.uid() <> 'anon', false)
    AND coalesce(auth.jwt() #>> '{meta,platform}', '') <> 'PublishableKey'
    AND EXISTS (SELECT 1 FROM public.garden_admins a WHERE a.uid = auth.uid());
$$;

CREATE OR REPLACE FUNCTION garden_private.preview_readable(p_name text, p_owner text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (coalesce(auth.role() IN ('anon', 'authenticated'), false)
    AND coalesce(btrim(auth.uid()) <> '' AND auth.uid() <> 'anon', false)
    AND p_owner = auth.uid()
    AND coalesce(auth.jwt() #>> '{meta,platform}', '') <> 'PublishableKey')
    OR garden_private.is_admin()
    OR EXISTS (SELECT 1 FROM public.garden_works w WHERE w.preview_path = p_name AND w.status = 'published');
$$;

-- CREATE OR REPLACE preserves the existing grants and every RPC's internal
-- authentication guard. No table grant, ownership rule or quota is widened.
