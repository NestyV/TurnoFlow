-- Fase 5. Alta de staff y lectura de miembros del tenant.

CREATE POLICY users_select_tenant_members ON users
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM memberships m
      WHERE m.user_id = users.id
        AND m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  );

CREATE FUNCTION create_tenant_staff(
  p_tenant_id uuid,
  p_email citext,
  p_password_hash text,
  p_name text,
  p_display_name text,
  p_bookable boolean,
  p_accepts_any boolean,
  p_sort_order int
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_actor uuid;
  v_platform text;
  v_tenant uuid;
  v_user_id uuid;
  v_membership_id uuid;
  v_staff_id uuid;
BEGIN
  v_tenant := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_actor := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_platform := current_setting('app.platform_role', true);

  IF v_tenant IS DISTINCT FROM p_tenant_id OR v_actor IS NULL THEN
    RAISE EXCEPTION 'staff_forbidden';
  END IF;

  IF v_platform IS DISTINCT FROM 'super_admin' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM memberships
      WHERE tenant_id = p_tenant_id
        AND user_id = v_actor
        AND role = 'admin'
        AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'staff_forbidden';
    END IF;
  END IF;

  INSERT INTO users (email, password_hash, name, platform_role)
  VALUES (p_email, p_password_hash, p_name, NULL)
  RETURNING id INTO v_user_id;

  INSERT INTO memberships (tenant_id, user_id, role, status)
  VALUES (p_tenant_id, v_user_id, 'staff', 'active')
  RETURNING id INTO v_membership_id;

  INSERT INTO staff_profiles (
    tenant_id, membership_id, display_name, bookable, accepts_any, sort_order
  ) VALUES (
    p_tenant_id, v_membership_id, p_display_name, p_bookable, p_accepts_any, p_sort_order
  )
  RETURNING id INTO v_staff_id;

  RETURN v_staff_id;
END;
$fn$;

ALTER FUNCTION create_tenant_staff(uuid, citext, text, text, text, boolean, boolean, int) OWNER TO turnoflow_migrator;
REVOKE ALL ON FUNCTION create_tenant_staff(uuid, citext, text, text, text, boolean, boolean, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_tenant_staff(uuid, citext, text, text, text, boolean, boolean, int) TO turnoflow_app;
