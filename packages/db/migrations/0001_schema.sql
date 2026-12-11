-- Fase 2. Contrato: specs/02. Corre como turnoflow_migrator, directo a Postgres.
-- Los roles los crea docker/postgres/init-roles.sh (BYPASSRLS exige superusuario).

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnoflow_app') THEN
    RAISE EXCEPTION 'missing_role_turnoflow_app';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnoflow_migrator') THEN
    RAISE EXCEPTION 'missing_role_turnoflow_migrator';
  END IF;
END
$roles$;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION tags_valid(tags text[]) RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT cardinality(tags) <= 20
     AND NOT EXISTS (
       SELECT 1
       FROM unnest(tags) AS tag
       WHERE char_length(tag) < 1 OR char_length(tag) > 30
     );
$fn$;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext UNIQUE,
  phone_e164 text,
  password_hash text,
  name text NOT NULL,
  platform_role text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_contact_check CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL),
  CONSTRAINT users_platform_role_check CHECK (platform_role IS NULL OR platform_role = 'super_admin')
);

CREATE UNIQUE INDEX users_phone_e164_uq ON users (phone_e164) WHERE phone_e164 IS NOT NULL;

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  portal text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent text,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sessions_portal_check CHECK (portal IN ('admin', 'platform'))
);

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  vertical text NOT NULL,
  timezone text NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  currency char(3) NOT NULL DEFAULT 'ARS',
  phone_e164 text NOT NULL,
  public_intro text NOT NULL DEFAULT '',
  public_booking_enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL,
  onboarding_source text NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenants_slug_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  CONSTRAINT tenants_vertical_check CHECK (
    vertical IN ('lavadero', 'clinica', 'laboratorio', 'barberia', 'restaurante', 'otro')
  ),
  CONSTRAINT tenants_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT tenants_status_check CHECK (
    status IN ('draft', 'pending_activation', 'active', 'restoring', 'suspended')
  ),
  CONSTRAINT tenants_onboarding_check CHECK (onboarding_source IN ('self_service', 'assisted'))
);

CREATE TABLE tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE RESTRICT,
  min_lead_minutes int NOT NULL DEFAULT 60,
  max_advance_days int NOT NULL DEFAULT 30,
  slot_step_minutes int NOT NULL DEFAULT 15,
  cancel_min_lead_minutes int NOT NULL DEFAULT 120,
  reschedule_min_lead_minutes int NOT NULL DEFAULT 120,
  attendant_label text NOT NULL DEFAULT 'Te atiende',
  allow_customer_pick_attendant boolean NOT NULL DEFAULT true,
  noshow_threshold int NOT NULL DEFAULT 3,
  noshow_action text NOT NULL DEFAULT 'flag',
  CONSTRAINT tenant_settings_minutes_check CHECK (
    min_lead_minutes >= 0
    AND cancel_min_lead_minutes >= 0
    AND reschedule_min_lead_minutes >= 0
    AND noshow_threshold >= 0
  ),
  CONSTRAINT tenant_settings_slot_step_check CHECK (slot_step_minutes BETWEEN 5 AND 60),
  CONSTRAINT tenant_settings_advance_check CHECK (max_advance_days BETWEEN 1 AND 365),
  CONSTRAINT tenant_settings_noshow_action_check CHECK (noshow_action IN ('flag', 'block_public'))
);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memberships_role_check CHECK (role IN ('admin', 'staff')),
  CONSTRAINT memberships_status_check CHECK (status IN ('active', 'disabled')),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE staff_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL UNIQUE,
  display_name text NOT NULL,
  bookable boolean NOT NULL DEFAULT true,
  accepts_any boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES memberships (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  capacity int NOT NULL DEFAULT 1,
  seats int,
  bookable boolean NOT NULL DEFAULT true,
  accepts_any boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resources_capacity_check CHECK (capacity >= 1),
  CONSTRAINT resources_seats_check CHECK (seats IS NULL OR seats >= 1),
  UNIQUE (tenant_id, id)
);

CREATE TABLE services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  base_duration_minutes int NOT NULL,
  base_price_minor int NOT NULL,
  buffer_before_minutes int NOT NULL DEFAULT 0,
  buffer_after_minutes int NOT NULL DEFAULT 0,
  assignment_mode text NOT NULL,
  allow_any boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  slot_step_minutes int,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT services_duration_check CHECK (base_duration_minutes BETWEEN 5 AND 720),
  CONSTRAINT services_price_check CHECK (base_price_minor >= 0),
  CONSTRAINT services_buffer_check CHECK (buffer_before_minutes >= 0 AND buffer_after_minutes >= 0),
  CONSTRAINT services_assignment_check CHECK (assignment_mode IN ('staff', 'resource', 'staff_and_resource')),
  CONSTRAINT services_slot_step_check CHECK (slot_step_minutes IS NULL OR slot_step_minutes BETWEEN 5 AND 60),
  UNIQUE (tenant_id, id)
);

CREATE TABLE service_attributes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  service_id uuid NOT NULL,
  key text NOT NULL,
  label text NOT NULL,
  value_type text NOT NULL,
  tier text NOT NULL,
  required boolean NOT NULL DEFAULT false,
  min_int int,
  max_int int,
  sort_order int NOT NULL DEFAULT 0,
  CONSTRAINT service_attributes_key_check CHECK (key ~ '^[a-z0-9_]{1,40}$'),
  CONSTRAINT service_attributes_type_check CHECK (value_type IN ('boolean', 'enum', 'integer')),
  CONSTRAINT service_attributes_tier_check CHECK (tier IN ('basic', 'plus', 'full')),
  UNIQUE (service_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES services (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE service_attribute_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  attribute_id uuid NOT NULL,
  value text NOT NULL,
  label text NOT NULL,
  duration_delta_minutes int NOT NULL DEFAULT 0,
  price_delta_minor int NOT NULL DEFAULT 0,
  sort_order int NOT NULL DEFAULT 0,
  UNIQUE (attribute_id, value),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, attribute_id) REFERENCES service_attributes (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE service_duration_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  service_id uuid NOT NULL,
  priority int NOT NULL,
  condition jsonb NOT NULL,
  effect text NOT NULL,
  minutes int NOT NULL,
  CONSTRAINT service_duration_rules_effect_check CHECK (effect IN ('add_minutes', 'set_minutes')),
  CONSTRAINT service_duration_rules_set_check CHECK (effect <> 'set_minutes' OR minutes >= 5),
  CONSTRAINT service_duration_rules_condition_check CHECK (jsonb_typeof(condition) = 'object'),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES services (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  owner_type text NOT NULL,
  owner_id uuid,
  weekday smallint NOT NULL,
  start_local time NOT NULL,
  end_local time NOT NULL,
  breaks jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT schedules_owner_check CHECK (
    (owner_type = 'tenant' AND owner_id IS NULL)
    OR (owner_type IN ('staff', 'resource') AND owner_id IS NOT NULL)
  ),
  CONSTRAINT schedules_weekday_check CHECK (weekday BETWEEN 1 AND 7),
  CONSTRAINT schedules_range_check CHECK (end_local > start_local),
  CONSTRAINT schedules_breaks_check CHECK (jsonb_typeof(breaks) = 'array')
);

CREATE TABLE schedule_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  owner_type text NOT NULL,
  owner_id uuid,
  local_date date NOT NULL,
  kind text NOT NULL,
  start_local time,
  end_local time,
  reason text NOT NULL DEFAULT '',
  CONSTRAINT schedule_exceptions_owner_check CHECK (
    (owner_type = 'tenant' AND owner_id IS NULL)
    OR (owner_type IN ('staff', 'resource') AND owner_id IS NOT NULL)
  ),
  CONSTRAINT schedule_exceptions_kind_check CHECK (kind IN ('closed', 'custom_hours')),
  CONSTRAINT schedule_exceptions_hours_check CHECK (
    (kind = 'closed' AND start_local IS NULL AND end_local IS NULL)
    OR (kind = 'custom_hours' AND start_local IS NOT NULL AND end_local IS NOT NULL AND end_local > start_local)
  ),
  UNIQUE NULLS NOT DISTINCT (tenant_id, owner_type, owner_id, local_date)
);

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  phone_e164 text NOT NULL,
  name text NOT NULL,
  notes text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  no_show_count int NOT NULL DEFAULT 0,
  public_blocked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customers_noshow_check CHECK (no_show_count >= 0),
  CONSTRAINT customers_tags_check CHECK (tags_valid(tags)),
  UNIQUE (tenant_id, phone_e164),
  UNIQUE (tenant_id, id)
);

CREATE TABLE appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  service_id uuid NOT NULL,
  staff_id uuid,
  resource_id uuid,
  status text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  service_starts_at timestamptz NOT NULL,
  service_ends_at timestamptz NOT NULL,
  duration_minutes int NOT NULL,
  buffer_before_minutes int NOT NULL DEFAULT 0,
  buffer_after_minutes int NOT NULL DEFAULT 0,
  price_minor int NOT NULL,
  currency char(3) NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  service_name text NOT NULL,
  attendant_name text NOT NULL,
  source text NOT NULL,
  schedule_generation int NOT NULL DEFAULT 1,
  idempotency_key text,
  request_hash text,
  cancelled_at timestamptz,
  cancelled_by text,
  cancellation_reason text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointments_range_check CHECK (ends_at > starts_at),
  CONSTRAINT appointments_service_range_check CHECK (service_ends_at > service_starts_at),
  CONSTRAINT appointments_buffer_start_check CHECK (starts_at <= service_starts_at),
  CONSTRAINT appointments_buffer_end_check CHECK (service_ends_at <= ends_at),
  CONSTRAINT appointments_duration_check CHECK (duration_minutes BETWEEN 5 AND 720),
  CONSTRAINT appointments_buffer_check CHECK (buffer_before_minutes >= 0 AND buffer_after_minutes >= 0),
  CONSTRAINT appointments_price_check CHECK (price_minor >= 0),
  CONSTRAINT appointments_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT appointments_attributes_check CHECK (jsonb_typeof(attributes) = 'object'),
  CONSTRAINT appointments_status_check CHECK (status IN ('confirmed', 'cancelled', 'completed', 'no_show')),
  CONSTRAINT appointments_cancelled_check CHECK (
    status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)
  ),
  CONSTRAINT appointments_cancelled_by_check CHECK (
    cancelled_by IS NULL OR cancelled_by IN ('customer', 'admin', 'staff', 'system')
  ),
  CONSTRAINT appointments_source_check CHECK (source IN ('public_link', 'admin', 'staff')),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, service_id) REFERENCES services (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff_profiles (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, resource_id) REFERENCES resources (tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX appointments_idempotency_key_uq
  ON appointments (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX appointments_service_starts_idx ON appointments (tenant_id, service_starts_at);
CREATE INDEX appointments_customer_idx ON appointments (tenant_id, customer_id, service_starts_at);
CREATE INDEX appointments_staff_idx ON appointments (tenant_id, staff_id, starts_at) WHERE staff_id IS NOT NULL;
CREATE INDEX appointments_resource_idx ON appointments (tenant_id, resource_id, starts_at) WHERE resource_id IS NOT NULL;
CREATE INDEX appointments_status_idx ON appointments (tenant_id, status, service_starts_at);

ALTER TABLE appointments
  ADD CONSTRAINT appointments_staff_no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =,
    staff_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  )
  WHERE (status = 'confirmed' AND staff_id IS NOT NULL);

-- SECURITY DEFINER: el conteo no depende de la visibilidad RLS del invoker.
-- Filtra por NEW.tenant_id. El lock FOR UPDATE de la fila lo toma la app antes del insert.
CREATE FUNCTION appointments_enforce_resource_capacity() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap integer;
  used integer;
BEGIN
  IF NEW.status IS DISTINCT FROM 'confirmed' OR NEW.resource_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT capacity INTO cap
  FROM resources
  WHERE id = NEW.resource_id
    AND tenant_id = NEW.tenant_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT count(*)::integer INTO used
  FROM appointments
  WHERE tenant_id = NEW.tenant_id
    AND resource_id = NEW.resource_id
    AND status = 'confirmed'
    AND id IS DISTINCT FROM NEW.id
    AND tstzrange(starts_at, ends_at, '[)') && tstzrange(NEW.starts_at, NEW.ends_at, '[)');

  IF used >= cap THEN
    RAISE EXCEPTION 'capacity_exceeded' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER appointments_resource_capacity
  BEFORE INSERT OR UPDATE ON appointments
  FOR EACH ROW
  EXECUTE FUNCTION appointments_enforce_resource_capacity();

CREATE TABLE appointment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  type text NOT NULL,
  actor_type text NOT NULL,
  actor_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_events_type_check CHECK (
    type IN ('created', 'rescheduled', 'cancelled', 'completed', 'no_show')
  ),
  CONSTRAINT appointment_events_actor_check CHECK (
    actor_type IN ('customer', 'admin', 'staff', 'super_admin', 'system')
  ),
  CONSTRAINT appointment_events_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointments (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE notification_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants (id) ON DELETE RESTRICT,
  kind text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_templates_kind_check CHECK (
    kind IN (
      'confirmation', 'reminder', 'cancellation', 'reschedule',
      'post_appointment', 'subscription_notice', 'customer_history_link'
    )
  )
);

CREATE TABLE notification_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  kind text NOT NULL,
  offset_minutes int NOT NULL,
  enabled boolean NOT NULL,
  template_id uuid REFERENCES notification_templates (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_rules_kind_check CHECK (
    kind IN (
      'confirmation', 'reminder', 'cancellation', 'reschedule',
      'post_appointment', 'subscription_notice', 'customer_history_link'
    )
  ),
  UNIQUE (tenant_id, kind, offset_minutes),
  UNIQUE (tenant_id, id)
);

CREATE TABLE notification_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  appointment_id uuid,
  rule_id uuid,
  kind text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  to_phone_e164 text NOT NULL,
  body text NOT NULL,
  template_variables jsonb NOT NULL,
  status text NOT NULL,
  attempt_count int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL,
  next_attempt_at timestamptz NOT NULL,
  last_error text,
  last_error_class text,
  provider text,
  provider_message_id text,
  locked_at timestamptz,
  locked_by text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_jobs_kind_check CHECK (
    kind IN (
      'confirmation', 'reminder', 'cancellation', 'reschedule',
      'post_appointment', 'subscription_notice', 'customer_history_link'
    )
  ),
  CONSTRAINT notification_jobs_status_check CHECK (
    status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')
  ),
  CONSTRAINT notification_jobs_attempts_check CHECK (attempt_count >= 0 AND max_attempts >= 1),
  CONSTRAINT notification_jobs_error_class_check CHECK (
    last_error_class IS NULL OR last_error_class IN ('transient', 'permanent')
  ),
  CONSTRAINT notification_jobs_provider_check CHECK (provider IS NULL OR provider IN ('log', 'meta_cloud')),
  CONSTRAINT notification_jobs_variables_check CHECK (jsonb_typeof(template_variables) = 'object'),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointments (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES notification_rules (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX notification_jobs_pending_idx
  ON notification_jobs (next_attempt_at)
  WHERE status = 'pending';

CREATE TABLE plan_definitions (
  code text PRIMARY KEY,
  name text NOT NULL,
  features jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT plan_definitions_code_check CHECK (code IN ('basico', 'plus', 'full')),
  CONSTRAINT plan_definitions_features_check CHECK (jsonb_typeof(features) = 'object')
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants (id) ON DELETE RESTRICT,
  plan_code text NOT NULL REFERENCES plan_definitions (code) ON DELETE RESTRICT,
  status text NOT NULL,
  term_code text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  grace_ends_at timestamptz NOT NULL,
  granted_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_status_check CHECK (status IN ('active', 'expired', 'suspended')),
  CONSTRAINT subscriptions_term_check CHECK (term_code IN ('m6', 'm12', 'custom')),
  CONSTRAINT subscriptions_range_check CHECK (ends_at > starts_at),
  UNIQUE (tenant_id, id)
);

CREATE TABLE subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  type text NOT NULL,
  actor_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscription_events_type_check CHECK (
    type IN ('plan_changed', 'extended', 'expired', 'suspended', 'reactivated', 'notice_queued')
  ),
  CONSTRAINT subscription_events_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscriptions (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE tenant_entitlement_overrides (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  key text NOT NULL,
  value jsonb NOT NULL,
  reason text NOT NULL,
  updated_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  kind text NOT NULL,
  status text NOT NULL,
  storage_path text,
  size_bytes bigint,
  checksum_sha256 text,
  schema_revision text NOT NULL,
  triggered_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT backups_kind_check CHECK (kind IN ('scheduled', 'manual')),
  CONSTRAINT backups_status_check CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  UNIQUE (tenant_id, id)
);

CREATE TABLE restore_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  backup_id uuid NOT NULL,
  status text NOT NULL,
  requested_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  mode text NOT NULL,
  previous_tenant_status text NOT NULL,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restore_jobs_status_check CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  CONSTRAINT restore_jobs_mode_check CHECK (mode IN ('assisted', 'self_service')),
  FOREIGN KEY (tenant_id, backup_id) REFERENCES backups (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE support_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  reason text NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants (id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  support_session_id uuid REFERENCES support_sessions (id) ON DELETE RESTRICT,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_log_payload_check CHECK (jsonb_typeof(payload) = 'object')
);

CREATE TABLE idempotency_keys (
  tenant_id uuid NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  appointment_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointments (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  hit_count int NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_limit_buckets_hits_check CHECK (hit_count >= 0)
);

DO $rls$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'tenant_settings',
    'memberships',
    'staff_profiles',
    'resources',
    'services',
    'service_attributes',
    'service_attribute_options',
    'service_duration_rules',
    'schedules',
    'schedule_exceptions',
    'customers',
    'appointments',
    'appointment_events',
    'notification_rules',
    'notification_jobs',
    'subscriptions',
    'subscription_events',
    'tenant_entitlement_overrides',
    'backups',
    'restore_jobs',
    'support_sessions',
    'audit_log',
    'idempotency_keys'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (
           tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
           OR current_setting(''app.platform_role'', true) = ''super_admin''
         )
         WITH CHECK (
           tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
           OR current_setting(''app.platform_role'', true) = ''super_admin''
         )',
      table_name
    );
  END LOOP;
END
$rls$;

ALTER TABLE notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_templates FORCE ROW LEVEL SECURITY;

CREATE POLICY notification_templates_read ON notification_templates
  FOR SELECT
  USING (
    tenant_id IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  );

CREATE POLICY notification_templates_write ON notification_templates
  FOR ALL
  USING (
    current_setting('app.platform_role', true) = 'super_admin'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform_role', true) = 'super_admin'
    OR (
      tenant_id IS NOT NULL
      AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  );

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

CREATE POLICY users_select ON users
  FOR SELECT
  USING (
    id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  );

CREATE POLICY users_update ON users
  FOR UPDATE
  USING (
    id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  )
  WITH CHECK (
    id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  );

CREATE POLICY users_insert_platform ON users
  FOR INSERT
  WITH CHECK (current_setting('app.platform_role', true) = 'super_admin');

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY sessions_isolation ON sessions
  USING (
    user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  )
  WITH CHECK (
    user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  );

ALTER TABLE plan_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY plan_definitions_read ON plan_definitions
  FOR SELECT
  USING (true);

CREATE POLICY plan_definitions_write ON plan_definitions
  FOR ALL
  USING (current_setting('app.platform_role', true) = 'super_admin')
  WITH CHECK (current_setting('app.platform_role', true) = 'super_admin');

GRANT USAGE ON SCHEMA public TO turnoflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO turnoflow_app;
REVOKE ALL ON TABLE schema_migrations FROM turnoflow_app;
GRANT EXECUTE ON FUNCTION tags_valid(text[]) TO turnoflow_app;
GRANT EXECUTE ON FUNCTION appointments_enforce_resource_capacity() TO turnoflow_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO turnoflow_app;

INSERT INTO plan_definitions (code, name, features) VALUES
(
  'basico',
  'Básico',
  '{
    "public_booking": true,
    "duration_mode": "simple",
    "buffers": false,
    "staff_limit": 1,
    "resource_limit": 1,
    "cancel_reschedule": true,
    "cancel_policy_configurable": false,
    "customer_history": "basic",
    "customer_notes": false,
    "customer_tags_export": false,
    "whatsapp_confirmation": true,
    "whatsapp_templates_custom": false,
    "reminder_rules_max": 1,
    "whatsapp_post_appointment": false,
    "whatsapp_retry_max_attempts": 5,
    "metrics": "basic",
    "noshow_policies": false,
    "backup_weekly": true,
    "backup_manual": false,
    "backup_download": false,
    "restore_mode": "assisted",
    "backup_restore_history": false,
    "priority_support": false
  }'::jsonb
),
(
  'plus',
  'Plus',
  '{
    "public_booking": true,
    "duration_mode": "params",
    "buffers": false,
    "staff_limit": 5,
    "resource_limit": 5,
    "cancel_reschedule": true,
    "cancel_policy_configurable": true,
    "customer_history": "full",
    "customer_notes": true,
    "customer_tags_export": false,
    "whatsapp_confirmation": true,
    "whatsapp_templates_custom": true,
    "reminder_rules_max": 2,
    "whatsapp_post_appointment": false,
    "whatsapp_retry_max_attempts": 5,
    "metrics": "plus",
    "noshow_policies": false,
    "backup_weekly": true,
    "backup_manual": true,
    "backup_download": true,
    "restore_mode": "assisted",
    "backup_restore_history": false,
    "priority_support": false
  }'::jsonb
),
(
  'full',
  'Full',
  '{
    "public_booking": true,
    "duration_mode": "advanced",
    "buffers": true,
    "staff_limit": null,
    "resource_limit": null,
    "cancel_reschedule": true,
    "cancel_policy_configurable": true,
    "customer_history": "full",
    "customer_notes": true,
    "customer_tags_export": true,
    "whatsapp_confirmation": true,
    "whatsapp_templates_custom": true,
    "reminder_rules_max": null,
    "whatsapp_post_appointment": true,
    "whatsapp_retry_max_attempts": 8,
    "metrics": "full",
    "noshow_policies": true,
    "backup_weekly": true,
    "backup_manual": true,
    "backup_download": true,
    "restore_mode": "self_service",
    "backup_restore_history": true,
    "priority_support": true
  }'::jsonb
);
