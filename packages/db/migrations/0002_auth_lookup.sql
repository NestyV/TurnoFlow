-- Fase 3. Lecturas de identidad previas a app.user_id.
-- Dueñas de turnoflow_migrator (BYPASSRLS). El rol de app solo tiene EXECUTE.

CREATE FUNCTION auth_find_user_by_email(p_email citext)
RETURNS TABLE (
  id uuid,
  email citext,
  password_hash text,
  name text,
  platform_role text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT u.id, u.email, u.password_hash, u.name, u.platform_role
  FROM users u
  WHERE u.email = p_email
  LIMIT 1;
$fn$;

CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  portal text,
  expires_at timestamptz,
  revoked_at timestamptz,
  email citext,
  password_hash text,
  name text,
  platform_role text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT
    s.id,
    s.user_id,
    s.portal,
    s.expires_at,
    s.revoked_at,
    u.email,
    u.password_hash,
    u.name,
    u.platform_role
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
  LIMIT 1;
$fn$;

CREATE FUNCTION auth_list_memberships(p_user_id uuid)
RETURNS TABLE (
  tenant_id uuid,
  role text,
  status text,
  slug text,
  name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT m.tenant_id, m.role, m.status, t.slug, t.name
  FROM memberships m
  JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id
  ORDER BY t.name, m.created_at;
$fn$;

ALTER FUNCTION auth_find_user_by_email(citext) OWNER TO turnoflow_migrator;
ALTER FUNCTION auth_find_session(text) OWNER TO turnoflow_migrator;
ALTER FUNCTION auth_list_memberships(uuid) OWNER TO turnoflow_migrator;

REVOKE ALL ON FUNCTION auth_find_user_by_email(citext) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_list_memberships(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth_find_user_by_email(citext) TO turnoflow_app;
GRANT EXECUTE ON FUNCTION auth_find_session(text) TO turnoflow_app;
GRANT EXECUTE ON FUNCTION auth_list_memberships(uuid) TO turnoflow_app;
