-- Aclaraciones D12-D17. Modalidad, marca, pedidos requested y entitlements.

ALTER TABLE tenant_settings
  ADD COLUMN booking_mode text NOT NULL DEFAULT 'self_service',
  ADD COLUMN brand_primary text NOT NULL DEFAULT '#1F2933',
  ADD COLUMN brand_accent text NOT NULL DEFAULT '#3D5A4C',
  ADD COLUMN brand_background text NOT NULL DEFAULT '#F7F5F2',
  ADD COLUMN brand_logo_url text NOT NULL DEFAULT '';

ALTER TABLE tenant_settings
  ADD CONSTRAINT tenant_settings_booking_mode_check
    CHECK (booking_mode IN ('self_service', 'assisted')),
  ADD CONSTRAINT tenant_settings_brand_primary_check
    CHECK (brand_primary ~ '^#[0-9A-Fa-f]{6}$'),
  ADD CONSTRAINT tenant_settings_brand_accent_check
    CHECK (brand_accent ~ '^#[0-9A-Fa-f]{6}$'),
  ADD CONSTRAINT tenant_settings_brand_background_check
    CHECK (brand_background ~ '^#[0-9A-Fa-f]{6}$');

UPDATE tenant_settings s
SET
  brand_primary = CASE t.vertical
    WHEN 'barberia' THEN '#1A1A1A'
    WHEN 'clinica' THEN '#2F4A5C'
    WHEN 'lavadero' THEN '#0F4C81'
    WHEN 'laboratorio' THEN '#1F4E46'
    WHEN 'restaurante' THEN '#6B2D3C'
    ELSE '#1F2933'
  END,
  brand_accent = CASE t.vertical
    WHEN 'barberia' THEN '#C9A227'
    WHEN 'clinica' THEN '#6B8F9A'
    WHEN 'lavadero' THEN '#3D8BFF'
    WHEN 'laboratorio' THEN '#4F8A7B'
    WHEN 'restaurante' THEN '#C4A574'
    ELSE '#3D5A4C'
  END,
  brand_background = CASE t.vertical
    WHEN 'barberia' THEN '#F7F1E3'
    WHEN 'clinica' THEN '#F4F7F8'
    WHEN 'lavadero' THEN '#F3F7FB'
    WHEN 'laboratorio' THEN '#F4F8F7'
    WHEN 'restaurante' THEN '#FBF7F2'
    ELSE '#F7F5F2'
  END
FROM tenants t
WHERE t.id = s.tenant_id;

ALTER TABLE appointments
  ALTER COLUMN starts_at DROP NOT NULL,
  ALTER COLUMN ends_at DROP NOT NULL,
  ALTER COLUMN service_starts_at DROP NOT NULL,
  ALTER COLUMN service_ends_at DROP NOT NULL,
  ADD COLUMN preferred_starts_at timestamptz;

ALTER TABLE appointments DROP CONSTRAINT appointments_range_check;
ALTER TABLE appointments DROP CONSTRAINT appointments_service_range_check;
ALTER TABLE appointments DROP CONSTRAINT appointments_buffer_start_check;
ALTER TABLE appointments DROP CONSTRAINT appointments_buffer_end_check;
ALTER TABLE appointments DROP CONSTRAINT appointments_status_check;

ALTER TABLE appointments
  ADD CONSTRAINT appointments_status_check
    CHECK (status IN ('requested', 'confirmed', 'cancelled', 'completed', 'no_show')),
  ADD CONSTRAINT appointments_range_check
    CHECK (
      status = 'requested'
      OR (
        starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at
        AND service_starts_at IS NOT NULL AND service_ends_at IS NOT NULL
        AND service_ends_at > service_starts_at
        AND starts_at <= service_starts_at
        AND service_ends_at <= ends_at
      )
    );

ALTER TABLE appointment_events DROP CONSTRAINT appointment_events_type_check;
ALTER TABLE appointment_events
  ADD CONSTRAINT appointment_events_type_check
    CHECK (type IN ('requested', 'created', 'rescheduled', 'cancelled', 'completed', 'no_show'));

UPDATE plan_definitions
SET features = features || '{"browse_by_time": false, "assisted_booking": false, "branding": "basic"}'::jsonb
WHERE code = 'basico';

UPDATE plan_definitions
SET features = features || '{"browse_by_time": true, "assisted_booking": true, "branding": "plus"}'::jsonb
WHERE code = 'plus';

UPDATE plan_definitions
SET features = features || '{"browse_by_time": true, "assisted_booking": true, "branding": "full"}'::jsonb
WHERE code = 'full';

CREATE OR REPLACE FUNCTION seed_tenant_defaults(p_tenant_id uuid, p_enable_reminder_120 boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_vertical text;
BEGIN
  INSERT INTO tenant_settings (tenant_id)
  VALUES (p_tenant_id)
  ON CONFLICT (tenant_id) DO NOTHING;

  SELECT vertical INTO v_vertical FROM tenants WHERE id = p_tenant_id;
  UPDATE tenant_settings
  SET
    brand_primary = CASE v_vertical
      WHEN 'barberia' THEN '#1A1A1A'
      WHEN 'clinica' THEN '#2F4A5C'
      WHEN 'lavadero' THEN '#0F4C81'
      WHEN 'laboratorio' THEN '#1F4E46'
      WHEN 'restaurante' THEN '#6B2D3C'
      ELSE '#1F2933'
    END,
    brand_accent = CASE v_vertical
      WHEN 'barberia' THEN '#C9A227'
      WHEN 'clinica' THEN '#6B8F9A'
      WHEN 'lavadero' THEN '#3D8BFF'
      WHEN 'laboratorio' THEN '#4F8A7B'
      WHEN 'restaurante' THEN '#C4A574'
      ELSE '#3D5A4C'
    END,
    brand_background = CASE v_vertical
      WHEN 'barberia' THEN '#F7F1E3'
      WHEN 'clinica' THEN '#F4F7F8'
      WHEN 'lavadero' THEN '#F3F7FB'
      WHEN 'laboratorio' THEN '#F4F8F7'
      WHEN 'restaurante' THEN '#FBF7F2'
      ELSE '#F7F5F2'
    END
  WHERE tenant_id = p_tenant_id;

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

ALTER FUNCTION seed_tenant_defaults(uuid, boolean) OWNER TO turnoflow_migrator;
