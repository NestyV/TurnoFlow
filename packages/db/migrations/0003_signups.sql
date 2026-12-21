-- Fase 4. Alta autoservicio y semilla de tenant.
-- create_self_service_signup es SECURITY DEFINER, dueña de turnoflow_migrator.

CREATE FUNCTION seed_tenant_defaults(p_tenant_id uuid, p_enable_reminder_120 boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  INSERT INTO tenant_settings (tenant_id)
  VALUES (p_tenant_id)
  ON CONFLICT (tenant_id) DO NOTHING;

  INSERT INTO notification_rules (tenant_id, kind, offset_minutes, enabled)
  VALUES
    (p_tenant_id, 'confirmation', 0, true),
    (p_tenant_id, 'reminder', -1440, true),
    (p_tenant_id, 'reminder', -120, p_enable_reminder_120),
    (p_tenant_id, 'cancellation', 0, true),
    (p_tenant_id, 'reschedule', 0, true)
  ON CONFLICT (tenant_id, kind, offset_minutes) DO NOTHING;
END;
$fn$;

CREATE FUNCTION create_self_service_signup(
  p_slug text,
  p_name text,
  p_vertical text,
  p_timezone text,
  p_currency char(3),
  p_phone_e164 text,
  p_admin_email citext,
  p_admin_password_hash text,
  p_admin_name text
)
RETURNS TABLE (tenant_id uuid, user_id uuid, slug text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_tenant_id uuid;
  v_user_id uuid;
BEGIN
  INSERT INTO tenants (
    slug, name, vertical, timezone, currency, phone_e164,
    public_booking_enabled, status, onboarding_source
  ) VALUES (
    p_slug, p_name, p_vertical, p_timezone, p_currency, p_phone_e164,
    false, 'pending_activation', 'self_service'
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO users (email, password_hash, name, platform_role)
  VALUES (p_admin_email, p_admin_password_hash, p_admin_name, NULL)
  RETURNING id INTO v_user_id;

  INSERT INTO memberships (tenant_id, user_id, role, status)
  VALUES (v_tenant_id, v_user_id, 'admin', 'active');

  PERFORM seed_tenant_defaults(v_tenant_id, false);

  tenant_id := v_tenant_id;
  user_id := v_user_id;
  slug := p_slug;
  RETURN NEXT;
END;
$fn$;

ALTER FUNCTION seed_tenant_defaults(uuid, boolean) OWNER TO turnoflow_migrator;
ALTER FUNCTION create_self_service_signup(text, text, text, text, char(3), text, citext, text, text) OWNER TO turnoflow_migrator;

REVOKE ALL ON FUNCTION seed_tenant_defaults(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION create_self_service_signup(text, text, text, text, char(3), text, citext, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION seed_tenant_defaults(uuid, boolean) TO turnoflow_app;
GRANT EXECUTE ON FUNCTION create_self_service_signup(text, text, text, text, char(3), text, citext, text, text) TO turnoflow_app;
