-- Aceptación de la Fase 2. Corre como superusuario, en una transacción que se revierte.
-- Orden de locks de specs/03 sección 6: staff_profiles, después resources.

BEGIN;

DO $seed$
BEGIN
  IF (SELECT count(*) FROM plan_definitions) <> 3 THEN
    RAISE EXCEPTION 'plan_seed_count';
  END IF;
  IF (SELECT features->>'staff_limit' FROM plan_definitions WHERE code = 'basico') <> '1' THEN
    RAISE EXCEPTION 'plan_seed_basico';
  END IF;
  IF (SELECT features->'staff_limit' FROM plan_definitions WHERE code = 'full') IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'plan_seed_full';
  END IF;
END
$seed$;

INSERT INTO tenants (id, slug, name, vertical, timezone, currency, phone_e164, status, onboarding_source)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'phase2a', 'Phase 2 A', 'barberia', 'America/Argentina/Buenos_Aires', 'ARS', '+5491111111111', 'active', 'assisted'),
  ('22222222-2222-4222-8222-222222222222', 'phase2b', 'Phase 2 B', 'barberia', 'America/Argentina/Buenos_Aires', 'ARS', '+5491111111112', 'active', 'assisted');

INSERT INTO users (id, email, name)
VALUES ('33333333-3333-4333-8333-333333333333', 'phase2-staff@example.com', 'Ana');

INSERT INTO memberships (id, tenant_id, user_id, role, status)
VALUES (
  '44444444-4444-4444-8444-444444444444',
  '11111111-1111-4111-8111-111111111111',
  '33333333-3333-4333-8333-333333333333',
  'staff',
  'active'
);

INSERT INTO staff_profiles (id, tenant_id, membership_id, display_name)
VALUES (
  '55555555-5555-4555-8555-555555555555',
  '11111111-1111-4111-8111-111111111111',
  '44444444-4444-4444-8444-444444444444',
  'Ana'
);

INSERT INTO resources (id, tenant_id, name, capacity)
VALUES ('66666666-6666-4666-8666-666666666666', '11111111-1111-4111-8111-111111111111', 'Sala', 3);

INSERT INTO customers (id, tenant_id, phone_e164, name)
VALUES
  ('77777777-7777-4777-8777-777777777777', '11111111-1111-4111-8111-111111111111', '+5491111111121', 'Cliente A'),
  ('88888888-8888-4888-8888-888888888888', '22222222-2222-4222-8222-222222222222', '+5491111111122', 'Cliente B');

INSERT INTO services (id, tenant_id, name, base_duration_minutes, base_price_minor, assignment_mode)
VALUES
  ('99999999-9999-4999-8999-999999999999', '11111111-1111-4111-8111-111111111111', 'Corte', 60, 1000, 'resource'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222', 'Corte', 60, 1000, 'staff');

INSERT INTO appointments (
  tenant_id, customer_id, service_id, status,
  starts_at, ends_at, service_starts_at, service_ends_at,
  duration_minutes, price_minor, currency, service_name, attendant_name, source
) VALUES
(
  '11111111-1111-4111-8111-111111111111',
  '77777777-7777-4777-8777-777777777777',
  '99999999-9999-4999-8999-999999999999',
  'confirmed',
  '2026-12-11 15:00:00+00', '2026-12-11 16:00:00+00',
  '2026-12-11 15:00:00+00', '2026-12-11 16:00:00+00',
  60, 1000, 'ARS', 'Corte', 'Ana', 'admin'
),
(
  '22222222-2222-4222-8222-222222222222',
  '88888888-8888-4888-8888-888888888888',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'confirmed',
  '2026-12-11 15:00:00+00', '2026-12-11 16:00:00+00',
  '2026-12-11 15:00:00+00', '2026-12-11 16:00:00+00',
  60, 1000, 'ARS', 'Corte', 'Ana', 'admin'
);

DO $constraints$
BEGIN
  BEGIN
    INSERT INTO appointments (
      tenant_id, customer_id, service_id, staff_id, status,
      starts_at, ends_at, service_starts_at, service_ends_at,
      duration_minutes, price_minor, currency, service_name, attendant_name, source
    ) VALUES
    (
      '11111111-1111-4111-8111-111111111111',
      '77777777-7777-4777-8777-777777777777',
      '99999999-9999-4999-8999-999999999999',
      '55555555-5555-4555-8555-555555555555',
      'confirmed',
      '2026-12-11 17:00:00+00', '2026-12-11 18:00:00+00',
      '2026-12-11 17:00:00+00', '2026-12-11 18:00:00+00',
      60, 1000, 'ARS', 'Corte', 'Ana', 'admin'
    ),
    (
      '11111111-1111-4111-8111-111111111111',
      '77777777-7777-4777-8777-777777777777',
      '99999999-9999-4999-8999-999999999999',
      '55555555-5555-4555-8555-555555555555',
      'confirmed',
      '2026-12-11 17:30:00+00', '2026-12-11 18:30:00+00',
      '2026-12-11 17:30:00+00', '2026-12-11 18:30:00+00',
      60, 1000, 'ARS', 'Corte', 'Ana', 'admin'
    );
    RAISE EXCEPTION 'staff_overlap_not_enforced';
  EXCEPTION
    WHEN exclusion_violation THEN
      NULL;
  END;

  INSERT INTO appointments (
    tenant_id, customer_id, service_id, resource_id, status,
    starts_at, ends_at, service_starts_at, service_ends_at,
    duration_minutes, price_minor, currency, service_name, attendant_name, source
  )
  SELECT
    '11111111-1111-4111-8111-111111111111',
    '77777777-7777-4777-8777-777777777777',
    '99999999-9999-4999-8999-999999999999',
    '66666666-6666-4666-8666-666666666666',
    'confirmed',
    '2026-12-11 13:00:00+00', '2026-12-11 14:00:00+00',
    '2026-12-11 13:00:00+00', '2026-12-11 14:00:00+00',
    60, 1000, 'ARS', 'Corte', 'Sala', 'admin'
  FROM generate_series(1, 3);

  PERFORM 1 FROM staff_profiles WHERE id = '55555555-5555-4555-8555-555555555555' FOR UPDATE;
  PERFORM 1 FROM resources WHERE id = '66666666-6666-4666-8666-666666666666' FOR UPDATE;

  BEGIN
    INSERT INTO appointments (
      tenant_id, customer_id, service_id, resource_id, status,
      starts_at, ends_at, service_starts_at, service_ends_at,
      duration_minutes, price_minor, currency, service_name, attendant_name, source
    ) VALUES (
      '11111111-1111-4111-8111-111111111111',
      '77777777-7777-4777-8777-777777777777',
      '99999999-9999-4999-8999-999999999999',
      '66666666-6666-4666-8666-666666666666',
      'confirmed',
      '2026-12-11 13:00:00+00', '2026-12-11 14:00:00+00',
      '2026-12-11 13:00:00+00', '2026-12-11 14:00:00+00',
      60, 1000, 'ARS', 'Corte', 'Sala', 'admin'
    );
    RAISE EXCEPTION 'capacity_not_enforced';
  EXCEPTION
    WHEN check_violation THEN
      IF SQLERRM <> 'capacity_exceeded' THEN
        RAISE EXCEPTION 'capacity_wrong_message:%', SQLERRM;
      END IF;
  END;
END
$constraints$;

SET LOCAL ROLE turnoflow_app;

SELECT 1 / (CASE WHEN (SELECT count(*) FROM appointments) = 0 THEN 1 ELSE 0 END);

SELECT set_config('app.tenant_id', '11111111-1111-4111-8111-111111111111', true);

SELECT 1 / (CASE WHEN (SELECT count(*) FROM appointments) = 4 THEN 1 ELSE 0 END);

SELECT 1 / (
  CASE
    WHEN (SELECT count(*) FROM appointments WHERE tenant_id = '22222222-2222-4222-8222-222222222222') = 0 THEN 1
    ELSE 0
  END
);

ROLLBACK;
