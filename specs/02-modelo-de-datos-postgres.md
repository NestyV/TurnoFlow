# 02 — Modelo de datos PostgreSQL

Estado: **Fase 2 aplicada** el 2026-12-10 en `packages/db/migrations/0001_schema.sql`. Fase 3 suma `0002_auth_lookup.sql`. Fase 4 suma `0003_signups.sql`. Fase 5 suma `0004_catalog.sql`. El 2026-12-20 suma `0005_booking_modes.sql`. Las conexiones de `web` y `worker` llegan por PgBouncer (`01`, sección 4.1).
Depende de: `00`, `01`  
Fecha: 2026-12-10

Este archivo es el contrato de la base. La Fase 2 lo traduce a migraciones SQL. Si Drizzle no puede expresar un constraint, igual se escribe en SQL y sigue siendo obligatorio.

Convenciones:

- Identificadores `uuid`, default `gen_random_uuid()`.
- Instantes en `timestamptz`, almacenados en UTC.
- Horas de pared en `time` sin zona, interpretadas con `tenants.timezone`.
- Fechas de grilla en `date` (el día local del negocio).
- Dinero en `integer` en unidades menores (centavos). Nunca `float`.
- Enums como `text` más `CHECK`, para poder ampliarlos con una migración chica.
- Emails en `citext`.
- Borrado físico de un tenant: no existe en la v1. Se suspende. Las FK de negocio usan `ON DELETE RESTRICT`.
- Toda tabla operativa de un negocio tiene `tenant_id uuid NOT NULL` y RLS forzado.

Extensiones obligatorias: `pgcrypto`, `citext`, `btree_gist`.

Roles:

| Rol | Privilegio | Uso |
| --- | --- | --- |
| `turnoflow_migrator` | `BYPASSRLS`, dueño del esquema | Migraciones, conexión directa a Postgres |
| `turnoflow_app` | DML sobre las tablas, sin `BYPASSRLS` | `web` y `worker`, solo a través de PgBouncer |

El init de Postgres crea ambos roles si no existen. `BYPASSRLS` solo lo puede otorgar un superusuario, así que esa alta no corre con la conexión del migrador. La migración `0001_schema` comprueba que los dos roles existen y, si falta alguno, falla antes de crear tablas. Después agrega extensiones, tablas, grants y RLS. `set_config(..., true)` es local a la transacción: el `DISCARD ALL` que PgBouncer ejecuta al devolver la sesión al pool no arrastra el tenant al request siguiente.

`FORCE ROW LEVEL SECURITY` está activo en todas las tablas con `tenant_id` y también en las tablas de plataforma listadas en la sección 15. El rol dueño no se saltea las políticas.

## 1. Identidad

### `users`

Usuarios que inician sesión: `super_admin`, `admin`, `staff`. El cliente final no entra acá en la v1.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `email` | citext UNIQUE NULL | Obligatorio para quien tiene contraseña |
| `phone_e164` | text NULL | Único si no es null |
| `password_hash` | text NULL | argon2id |
| `name` | text NOT NULL | |
| `platform_role` | text NULL | Solo `super_admin`, o null |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

`CHECK ((email IS NOT NULL) OR (phone_e164 IS NOT NULL))`.  
`CHECK (platform_role IS NULL OR platform_role = 'super_admin')`.

### `sessions`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `user_id` | uuid NOT NULL FK `users` | |
| `token_hash` | text NOT NULL UNIQUE | SHA-256 del token opaco. El token crudo no se guarda |
| `portal` | text NOT NULL | `admin` o `platform` |
| `expires_at` | timestamptz NOT NULL | |
| `revoked_at` | timestamptz NULL | |
| `user_agent` | text NULL | |
| `ip` | text NULL | |
| `created_at` | timestamptz NOT NULL | |

`CHECK (portal IN ('admin', 'platform'))`.

## 2. Tenant

### `tenants`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `slug` | text NOT NULL UNIQUE | `[a-z0-9-]{3,48}`, no puede empezar ni terminar con `-` |
| `name` | text NOT NULL | |
| `vertical` | text NOT NULL | `lavadero`, `clinica`, `laboratorio`, `barberia`, `restaurante`, `otro` |
| `timezone` | text NOT NULL | IANA. Default `America/Argentina/Buenos_Aires` |
| `currency` | char(3) NOT NULL | ISO 4217. Default `ARS` |
| `phone_e164` | text NOT NULL | WhatsApp del negocio |
| `public_intro` | text NOT NULL DEFAULT `''` | Texto de la página y de Open Graph |
| `public_booking_enabled` | boolean NOT NULL DEFAULT false | Además tiene que permitirlo la licencia |
| `status` | text NOT NULL | Ver abajo |
| `onboarding_source` | text NOT NULL | `self_service` o `assisted` |
| `created_by` | uuid NULL FK `users` | |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

`status`: `draft`, `pending_activation`, `active`, `restoring`, `suspended`.

- `draft`: alta asistida todavía incompleta.
- `pending_activation`: alta autoservicio, todavía sin licencia.
- `active`: el negocio existe. La reserva pública igual depende de la licencia (ver `05`).
- `restoring`: restore en curso. No se reservan turnos.
- `suspended`: bloqueo manual de `super_admin`.

### `tenant_settings`

Una fila por tenant (`tenant_id` PK y FK).

| Columna | Tipo | Default |
| --- | --- | --- |
| `tenant_id` | uuid PK FK | |
| `min_lead_minutes` | int NOT NULL | `60` |
| `max_advance_days` | int NOT NULL | `30` |
| `slot_step_minutes` | int NOT NULL | `15` |
| `cancel_min_lead_minutes` | int NOT NULL | `120` |
| `reschedule_min_lead_minutes` | int NOT NULL | `120` |
| `attendant_label` | text NOT NULL | `Te atiende` |
| `allow_customer_pick_attendant` | boolean NOT NULL | `true` |
| `noshow_threshold` | int NOT NULL | `3` |
| `noshow_action` | text NOT NULL | `flag` (`flag` o `block_public`) |
| `booking_mode` | text NOT NULL | `self_service` (`self_service` o `assisted`) |
| `brand_primary` | text NOT NULL | `#1F2933` |
| `brand_accent` | text NOT NULL | `#3D5A4C` |
| `brand_background` | text NOT NULL | `#F7F5F2` |
| `brand_logo_url` | text NOT NULL | `''` |

Checks: enteros `>= 0`; `slot_step_minutes` entre 5 y 60; `max_advance_days` entre 1 y 365. `booking_mode` solo `self_service` o `assisted`. Los colores son `#` más 6 hex. `assisted` solo se guarda si el entitlement `assisted_booking` es true.

## 3. Personas del negocio

### `memberships`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL FK | |
| `user_id` | uuid NOT NULL FK `users` | |
| `role` | text NOT NULL | `admin` o `staff` |
| `status` | text NOT NULL | `active` o `disabled` |
| `created_at` | timestamptz NOT NULL | |

`UNIQUE (tenant_id, user_id)`.

### `staff_profiles`

La persona que puede atender. Capacidad siempre 1: dos turnos confirmados del mismo staff no se solapan. El tope de cuántos staff hay lo pone el plan, no esta tabla.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL FK | |
| `membership_id` | uuid NOT NULL UNIQUE FK `memberships` | |
| `display_name` | text NOT NULL | |
| `bookable` | boolean NOT NULL DEFAULT true | |
| `accepts_any` | boolean NOT NULL DEFAULT true | Entra en "Cualquiera disponible" |
| `sort_order` | int NOT NULL DEFAULT 0 | |
| `created_at` | timestamptz NOT NULL | |

`UNIQUE (tenant_id, id)` para que las FK compuestas no crucen tenants.

### `resources`

Box, puesto, mesa u otro recurso.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL FK | |
| `name` | text NOT NULL | |
| `capacity` | int NOT NULL DEFAULT 1 | Turnos confirmados simultáneos. `>= 1` |
| `seats` | int NULL | Cupo de una sola reserva (mesas). `>= 1` si no es null |
| `bookable` | boolean NOT NULL DEFAULT true | |
| `accepts_any` | boolean NOT NULL DEFAULT true | |
| `sort_order` | int NOT NULL DEFAULT 0 | |
| `created_at` | timestamptz NOT NULL | |

`capacity` y `seats` no son lo mismo.

- Mesa de 4: `capacity = 1`, `seats = 4`. Una reserva por vez; `party_size` no puede pasar de 4.
- Sala de laboratorio con 3 extracciones a la vez: `capacity = 3`, `seats` null.
- Box de lavadero: `capacity = 1`, `seats` null.
- Línea de lavadero con 2 o 3 empleados y dos autos a la vez: `capacity = 2`, `seats` null. El admin sube o baja `capacity` cuando cambia el equipo.

## 4. Catálogo

### `services`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL FK | |
| `name` | text NOT NULL | |
| `description` | text NOT NULL DEFAULT `''` | |
| `base_duration_minutes` | int NOT NULL | `>= 5` y `<= 720` |
| `base_price_minor` | int NOT NULL | `>= 0` |
| `buffer_before_minutes` | int NOT NULL DEFAULT 0 | Solo se aplica si el plan habilita buffers |
| `buffer_after_minutes` | int NOT NULL DEFAULT 0 | Igual |
| `assignment_mode` | text NOT NULL | `staff`, `resource`, `staff_and_resource` |
| `allow_any` | boolean NOT NULL DEFAULT true | Permite "Cualquiera disponible" |
| `active` | boolean NOT NULL DEFAULT true | |
| `slot_step_minutes` | int NULL | Si es null, usa el del tenant |
| `sort_order` | int NOT NULL DEFAULT 0 | |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

### `service_attributes`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `service_id` | uuid NOT NULL FK | |
| `key` | text NOT NULL | `[a-z0-9_]{1,40}` |
| `label` | text NOT NULL | |
| `value_type` | text NOT NULL | `boolean`, `enum`, `integer` |
| `tier` | text NOT NULL | `basic`, `plus`, `full` |
| `required` | boolean NOT NULL DEFAULT false | |
| `min_int` | int NULL | Solo `integer` |
| `max_int` | int NULL | Solo `integer` |
| `sort_order` | int NOT NULL DEFAULT 0 | |

`UNIQUE (service_id, key)`.

Qué `tier` puede guardar cada plan está en `05`. El motor rechaza en la reserva un atributo de un tier superior al plan vigente.

### `service_attribute_options`

Opciones de un atributo `enum`, o la variante "sí" de un booleano que suma tiempo y precio. Un booleano también puede no tener opciones y usar solo `duration_delta_minutes` / `price_delta_minor` en una única fila con `value = 'true'`.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `attribute_id` | uuid NOT NULL FK | |
| `value` | text NOT NULL | |
| `label` | text NOT NULL | |
| `duration_delta_minutes` | int NOT NULL DEFAULT 0 | Puede ser negativo |
| `price_delta_minor` | int NOT NULL DEFAULT 0 | Puede ser negativo |
| `sort_order` | int NOT NULL DEFAULT 0 | |

`UNIQUE (attribute_id, value)`.

### `service_duration_rules`

Condiciones compuestas. Solo se evalúan si el plan efectivo tiene `duration_mode = advanced`. Cambian minutos, no el precio. El precio sale de la base más los deltas de opciones.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `service_id` | uuid NOT NULL FK | |
| `priority` | int NOT NULL | Menor número corre primero |
| `condition` | jsonb NOT NULL | Ver `03` |
| `effect` | text NOT NULL | `add_minutes` o `set_minutes` |
| `minutes` | int NOT NULL | `set_minutes` exige `>= 5` |

## 5. Horarios

### `schedules`

Horario semanal. El día usa el mismo criterio que `isodow` de PostgreSQL: 1 lunes … 7 domingo.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `owner_type` | text NOT NULL | `tenant`, `staff`, `resource` |
| `owner_id` | uuid NULL | Null solo si `owner_type = tenant` |
| `weekday` | smallint NOT NULL | 1–7 |
| `start_local` | time NOT NULL | |
| `end_local` | time NOT NULL | `end_local > start_local`. No hay turnos que crucen medianoche en la v1 |
| `breaks` | jsonb NOT NULL DEFAULT `[]` | Lista de `{ "start": "HH:MM", "end": "HH:MM" }` |

Si un staff o recurso tiene al menos una fila propia, esas filas reemplazan el horario del tenant para ese dueño. Si no tiene ninguna, hereda el horario del tenant.

### `schedule_exceptions`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `owner_type` | text NOT NULL | `tenant`, `staff`, `resource` |
| `owner_id` | uuid NULL | |
| `local_date` | date NOT NULL | Día en la zona del tenant |
| `kind` | text NOT NULL | `closed` o `custom_hours` |
| `start_local` | time NULL | Obligatorio si `custom_hours` |
| `end_local` | time NULL | Obligatorio si `custom_hours` |
| `reason` | text NOT NULL DEFAULT `''` | |

`UNIQUE NULLS NOT DISTINCT (tenant_id, owner_type, owner_id, local_date)`. Sin `NULLS NOT DISTINCT`, dos excepciones del tenant (`owner_id` null) en el mismo día no chocarían.

## 6. Clientes y turnos

### `customers`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `phone_e164` | text NOT NULL | |
| `name` | text NOT NULL | |
| `notes` | text NOT NULL DEFAULT `''` | La API las expone solo si el plan habilita notas |
| `tags` | text[] NOT NULL DEFAULT `'{}'` | Máximo 20 tags, cada uno de 1 a 30 caracteres. API solo si el plan exporta/segmenta |
| `no_show_count` | int NOT NULL DEFAULT 0 | |
| `public_blocked` | boolean NOT NULL DEFAULT false | |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

`UNIQUE (tenant_id, phone_e164)`.

### `appointments`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `customer_id` | uuid NOT NULL FK | |
| `service_id` | uuid NOT NULL FK | |
| `staff_id` | uuid NULL FK `staff_profiles` | |
| `resource_id` | uuid NULL FK `resources` | |
| `status` | text NOT NULL | `requested`, `confirmed`, `cancelled`, `completed`, `no_show` |
| `starts_at` | timestamptz NULL | Inicio del bloqueo. Obligatorio salvo `requested` sin horario asignado |
| `ends_at` | timestamptz NULL | Fin exclusivo del bloqueo |
| `service_starts_at` | timestamptz NULL | Hora que se le dice al cliente. En `requested` puede ser la preferencia |
| `service_ends_at` | timestamptz NULL | Fin del servicio, sin buffer posterior |
| `preferred_starts_at` | timestamptz NULL | Horario que pidió el cliente en reserva asistida |
| `duration_minutes` | int NOT NULL | Minutos de servicio, sin buffers |
| `buffer_before_minutes` | int NOT NULL | Foto al reservar |
| `buffer_after_minutes` | int NOT NULL | Foto al reservar |
| `price_minor` | int NOT NULL | Foto al reservar |
| `currency` | char(3) NOT NULL | Foto de la moneda del tenant |
| `attributes` | jsonb NOT NULL | Foto `{ "key": "value" }` |
| `service_name` | text NOT NULL | Foto del nombre |
| `attendant_name` | text NOT NULL | Foto de quién atiende. Si hay staff y recurso, el nombre que corresponda a la etiqueta del negocio más el recurso, ver `03` |
| `source` | text NOT NULL | `public_link`, `admin`, `staff` |
| `schedule_generation` | int NOT NULL DEFAULT 1 | Sube al reprogramar. Entra en la clave de deduplicación de los recordatorios |
| `idempotency_key` | text NULL | La reserva pública lo exige |
| `request_hash` | text NULL | Hash del cuerpo, para detectar reuso de la misma key con otro cuerpo |
| `cancelled_at` | timestamptz NULL | |
| `cancelled_by` | text NULL | `customer`, `admin`, `staff`, `system` |
| `cancellation_reason` | text NOT NULL DEFAULT `''` | |
| `created_by` | uuid NULL | Usuario del panel, si aplica |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

Checks:

- Si hay rango, `ends_at > starts_at`, `service_ends_at > service_starts_at`, `starts_at <= service_starts_at` y `service_ends_at <= ends_at`
- Si `status <> requested`, los cuatro instantes son obligatorios
- `status` en el conjunto de arriba
- Si `status = cancelled`, `cancelled_at` y `cancelled_by` no son null

`UNIQUE (tenant_id, idempotency_key)` donde `idempotency_key IS NOT NULL`.

Solo `status = 'confirmed'` bloquea agenda. `requested`, `cancelled`, `completed` y `no_show` no ocupan el rango. Marcar un no-show a futuro libera el hueco para otra reserva.

Solapamiento de staff (capacidad siempre 1), obligatorio:

```sql
ALTER TABLE appointments
  ADD CONSTRAINT appointments_staff_no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =,
    staff_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  )
  WHERE (status = 'confirmed' AND staff_id IS NOT NULL);
```

Recursos: no hay exclusion constraint, porque `capacity` puede ser mayor que 1. La garantía es el lock de la fila del recurso más el trigger de la sección 7. Dos transacciones no pueden contar y insertar en paralelo sobre el mismo recurso.

Índices mínimos:

- `(tenant_id, service_starts_at)`
- `(tenant_id, customer_id, service_starts_at)`
- `(tenant_id, staff_id, starts_at)` donde `staff_id IS NOT NULL`
- `(tenant_id, resource_id, starts_at)` donde `resource_id IS NOT NULL`
- `(tenant_id, status, service_starts_at)`

### `appointment_events`

Bitácora append-only de cada turno.

| Columna | Tipo |
| --- | --- |
| `id` | uuid PK |
| `tenant_id` | uuid NOT NULL |
| `appointment_id` | uuid NOT NULL FK |
| `type` | text NOT NULL (`created`, `rescheduled`, `cancelled`, `completed`, `no_show`) |
| `actor_type` | text NOT NULL (`customer`, `admin`, `staff`, `super_admin`, `system`) |
| `actor_user_id` | uuid NULL |
| `payload` | jsonb NOT NULL |
| `created_at` | timestamptz NOT NULL |

## 7. Trigger de capacidad del recurso

`BEFORE INSERT OR UPDATE` sobre `appointments`. Si `NEW.status <> 'confirmed'` o `NEW.resource_id IS NULL`, no hace nada. Si no:

1. Lee `capacity` del recurso del mismo `tenant_id`.
2. Cuenta otros turnos `confirmed` de ese recurso cuyo rango `[starts_at, ends_at)` se solapa con el nuevo.
3. Si el conteo es `>= capacity`, lanza excepción con mensaje `capacity_exceeded` y SQLSTATE `23514`.

La función del trigger es `SECURITY DEFINER`, dueña del migrador, para que el conteo vea los confirmados del recurso aunque RLS oculte filas al invoker. Igual filtra por `tenant_id` y `resource_id` de la fila nueva.

La aplicación, además, toma `SELECT … FOR UPDATE` de la fila del recurso **antes** de insertar. El trigger solo no alcanza bajo `READ COMMITTED`: dos transacciones pueden contar 0 e insertar las dos. El lock de fila cierra esa carrera. El orden de locks está en `03`.

Un solapamiento de staff (`23P01` del exclusion constraint) y `capacity_exceeded` se traducen al error HTTP `SLOT_TAKEN`.

## 8. Notificaciones

El detalle de estados, reintentos y plantillas está en `04`. Aquí está el almacenamiento.

### `notification_rules`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `kind` | text NOT NULL | `confirmation`, `reminder`, `cancellation`, `reschedule`, `post_appointment`, `subscription_notice`, `customer_history_link` |
| `offset_minutes` | int NOT NULL | Negativo = antes del `service_starts_at`. `0` = inmediato. Positivo = después de `service_ends_at`. Para `subscription_notice` es 0 |
| `enabled` | boolean NOT NULL | |
| `template_id` | uuid NULL | |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

`UNIQUE (tenant_id, kind, offset_minutes)`.

### `notification_templates`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NULL | Null = plantilla de plataforma, solo lectura para el negocio |
| `kind` | text NOT NULL | |
| `body` | text NOT NULL | Placeholders de `04` |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

### `notification_jobs`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `appointment_id` | uuid NULL | Null en avisos de licencia |
| `rule_id` | uuid NULL | |
| `kind` | text NOT NULL | Mismos valores que `notification_rules.kind` |
| `dedupe_key` | text NOT NULL | Único global |
| `to_phone_e164` | text NOT NULL | |
| `body` | text NOT NULL | Texto ya renderizado. Es lo que muestra el proveedor `log` y lo que queda auditado |
| `template_variables` | jsonb NOT NULL | Variables enviadas al adaptador Meta |
| `status` | text NOT NULL | `pending`, `sending`, `sent`, `failed`, `cancelled` |
| `attempt_count` | int NOT NULL DEFAULT 0 | |
| `max_attempts` | int NOT NULL | Foto del plan al encolar |
| `next_attempt_at` | timestamptz NOT NULL | |
| `last_error` | text NULL | |
| `last_error_class` | text NULL | `transient` o `permanent` |
| `provider` | text NULL | `log` o `meta_cloud` |
| `provider_message_id` | text NULL | |
| `locked_at` | timestamptz NULL | |
| `locked_by` | text NULL | Id del worker |
| `sent_at` | timestamptz NULL | |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

`UNIQUE (dedupe_key)`.  
Índice parcial para el worker: `(next_attempt_at)` donde `status = 'pending'`.

## 9. Planes y licencias

La matriz y la máquina de estados están en `05`.

### `plan_definitions`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `code` | text PK | `basico`, `plus`, `full` |
| `name` | text NOT NULL | |
| `features` | jsonb NOT NULL | Objeto de la sección 2 de `05`. Claves desconocidas se rechazan al guardar |
| `updated_at` | timestamptz NOT NULL | |
| `updated_by` | uuid NULL | |

### `subscriptions`

Una fila vigente por tenant. El historial de cambios va a `subscription_events`, no a filas paralelas.

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL UNIQUE FK | |
| `plan_code` | text NOT NULL FK `plan_definitions` | |
| `status` | text NOT NULL | `active`, `expired`, `suspended` |
| `term_code` | text NOT NULL | `m6`, `m12`, `custom` |
| `starts_at` | timestamptz NOT NULL | |
| `ends_at` | timestamptz NOT NULL | `ends_at > starts_at` |
| `grace_ends_at` | timestamptz NOT NULL | Default `ends_at + 7 días` |
| `granted_by` | uuid NOT NULL FK `users` | |
| `note` | text NOT NULL DEFAULT `''` | |
| `created_at` | timestamptz NOT NULL | |
| `updated_at` | timestamptz NOT NULL | |

### `subscription_events`

Append-only: `plan_changed`, `extended`, `expired`, `suspended`, `reactivated`, `notice_queued`.

| Columna | Tipo |
| --- | --- |
| `id` | uuid PK |
| `tenant_id` | uuid NOT NULL |
| `subscription_id` | uuid NOT NULL FK |
| `type` | text NOT NULL |
| `actor_user_id` | uuid NULL |
| `payload` | jsonb NOT NULL |
| `created_at` | timestamptz NOT NULL |

### `tenant_entitlement_overrides`

Ajuste de un negocio sin cambiar el plan de todos.

| Columna | Tipo |
| --- | --- |
| `tenant_id` | uuid NOT NULL FK |
| `key` | text NOT NULL |
| `value` | jsonb NOT NULL |
| `reason` | text NOT NULL |
| `updated_by` | uuid NOT NULL |
| `updated_at` | timestamptz NOT NULL |

`PRIMARY KEY (tenant_id, key)`.

## 10. Backups

### `backups`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `kind` | text NOT NULL | `scheduled` o `manual` |
| `status` | text NOT NULL | `pending`, `running`, `completed`, `failed` |
| `storage_path` | text NULL | Relativo a `BACKUP_DIR` |
| `size_bytes` | bigint NULL | |
| `checksum_sha256` | text NULL | |
| `schema_revision` | text NOT NULL | Id de la migración vigente |
| `triggered_by` | uuid NULL | Null si fue el scheduler |
| `error` | text NULL | |
| `started_at` | timestamptz NULL | |
| `finished_at` | timestamptz NULL | |
| `created_at` | timestamptz NOT NULL | |

### `restore_jobs`

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | uuid PK | |
| `tenant_id` | uuid NOT NULL | |
| `backup_id` | uuid NOT NULL FK | |
| `status` | text NOT NULL | `pending`, `running`, `completed`, `failed` |
| `requested_by` | uuid NOT NULL | |
| `mode` | text NOT NULL | `assisted` o `self_service` |
| `previous_tenant_status` | text NOT NULL | Se restaura si el job falla |
| `error` | text NULL | |
| `started_at` | timestamptz NULL | |
| `finished_at` | timestamptz NULL | |
| `created_at` | timestamptz NOT NULL | |

## 11. Soporte, auditoría, idempotencia y rate limit

### `support_sessions`

| Columna | Tipo |
| --- | --- |
| `id` | uuid PK |
| `tenant_id` | uuid NOT NULL |
| `actor_user_id` | uuid NOT NULL |
| `reason` | text NOT NULL |
| `expires_at` | timestamptz NOT NULL |
| `ended_at` | timestamptz NULL |
| `created_at` | timestamptz NOT NULL |

### `audit_log`

| Columna | Tipo |
| --- | --- |
| `id` | uuid PK |
| `tenant_id` | uuid NULL |
| `actor_user_id` | uuid NULL |
| `support_session_id` | uuid NULL |
| `action` | text NOT NULL |
| `entity` | text NOT NULL |
| `entity_id` | uuid NULL |
| `payload` | jsonb NOT NULL |
| `created_at` | timestamptz NOT NULL |

### `idempotency_keys`

| Columna | Tipo |
| --- | --- |
| `tenant_id` | uuid NOT NULL |
| `key` | text NOT NULL |
| `request_hash` | text NOT NULL |
| `appointment_id` | uuid NOT NULL |
| `created_at` | timestamptz NOT NULL |

`PRIMARY KEY (tenant_id, key)`.

### `rate_limit_buckets`

| Columna | Tipo |
| --- | --- |
| `bucket_key` | text PK |
| `window_started_at` | timestamptz NOT NULL |
| `hit_count` | int NOT NULL |
| `updated_at` | timestamptz NOT NULL |

`bucket_key` incluye la ruta lógica, el tenant y la IP. No guarda el teléfono completo.

## 12. Semilla al crear un tenant

En la misma transacción del alta:

1. Fila `tenant_settings` con defaults.
2. Reglas: `confirmation` offset `0` enabled; `reminder` offset `-1440` enabled; `reminder` offset `-120` enabled solo si el plan efectivo tiene `reminder_rules_max >= 2` (en el alta autoservicio, todavía sin plan, queda creada con `enabled = false`); `cancellation` y `reschedule` offset `0` enabled.
3. No se crean servicios hasta que alguien aplique una plantilla de rubro o los cargue a mano. La plantilla es opcional.

Al activar una licencia, se reevalúan `enabled` de las reglas según `reminder_rules_max` y `whatsapp_post_appointment`.

## 13. Tablas que entran en un backup de tenant

Entran, y solo filas de ese `tenant_id`:

`tenants`, `tenant_settings`, `memberships`, `users` que sean miembros de ese tenant y no tengan `platform_role`, `staff_profiles`, `resources`, `services`, `service_attributes`, `service_attribute_options`, `service_duration_rules`, `schedules`, `schedule_exceptions`, `customers`, `appointments`, `appointment_events`, `notification_rules`, `notification_templates` con ese `tenant_id`, `notification_jobs`, `subscriptions`, `subscription_events`, `tenant_entitlement_overrides`, `support_sessions`, `audit_log` de ese tenant.

No entran: `sessions`, `rate_limit_buckets`, `idempotency_keys`, `plan_definitions`, otros tenants, hashes de sesión, ni `users` de plataforma.

`users.password_hash` del admin del negocio **sí** entra, para poder restaurar el acceso. El archivo de backup se trata como secreto.

## 14. Consulta de vigencia

No se guarda "expiring_soon" ni "in_grace". Se calculan:

- **operativa**: `subscriptions.status = 'active'` y `starts_at <= now() < ends_at`
- **por vencer**: operativa y `ends_at - now() <= interval '14 days'`
- **en gracia**: `subscriptions.status = 'active'` y `ends_at <= now() < grace_ends_at`
- **vencida**: `subscriptions.status = 'expired'` o `now() >= grace_ends_at` o no hay fila de suscripción

El worker es quien escribe `status = 'expired'` cuando `now() >= grace_ends_at`.

## 15. RLS

En cada tabla con `tenant_id`:

```sql
ALTER TABLE <tabla> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <tabla> FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON <tabla>
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'super_admin'
  );
```

`users` y `sessions` no tienen `tenant_id`. Políticas:

- `users`: un usuario ve su propia fila (`id = current_setting('app.user_id')::uuid`). `super_admin` ve todas. Insertar un admin durante el alta la hace el código con `app.platform_role = super_admin` o, en el signup público, una función `SECURITY DEFINER` acotada `create_self_service_signup(...)` dueña del migrator, única escritura pública. No hay política abierta de `INSERT` para el rol de app sobre `users`.
- `sessions`: solo la fila cuyo `user_id` coincide con `app.user_id`, o `super_admin`.

El login y la resolución de cookie ocurren **antes** de conocer `app.user_id`. Esas dos lecturas, y el listado de membresías de `GET /api/v1/auth/me`, pasan por funciones `SECURITY DEFINER` dueñas de `turnoflow_migrator`, con `EXECUTE` solo para `turnoflow_app`:

- `auth_find_user_by_email(email)` — id, hash, nombre y `platform_role`. No inserta ni actualiza.
- `auth_find_session(token_hash)` — sesión más el usuario. No inserta ni actualiza.
- `auth_list_memberships(user_id)` — membresías de ese usuario con slug y nombre del tenant.

El bootstrap del primer `super_admin` corre al arrancar `web`, con `DATABASE_URL_MIGRATOR`, igual que las migraciones. No usa el rol de app.

`create_self_service_signup(...)` inserta tenant, admin, membership, settings y reglas semilla. Firma: slug, nombre, vertical, timezone, currency, phone, email, password_hash, admin_name. No recibe plan, status ni platform_role.

`create_tenant_staff(...)` inserta usuario, membership `staff` y `staff_profiles`. Es `SECURITY DEFINER` porque el rol de app no inserta `users`. Exige `app.tenant_id` y que el actor sea `admin` de ese tenant o `super_admin`. No recibe `platform_role`.

Un miembro autenticado puede leer las filas de `users` de otros miembros de su `app.tenant_id`, para listar staff. Sigue sin poder insertar `users` directo.
- `plan_definitions`: lectura para cualquier conexión de app; escritura solo con `app.platform_role = super_admin`.
- `rate_limit_buckets`: sin RLS de tenant. Solo el rol de app puede leer y escribir. No contiene datos de un negocio más allá de un id ya presente en la clave.

`notification_templates` no usa esa política genérica. Una fila con `tenant_id` null es plantilla de plataforma: se puede leer sin ser `super_admin` y no se puede escribir salvo con `app.platform_role = super_admin`.

`current_setting(..., true)` no rompe si el setting falta: la comparación no coincide y la fila no se ve. Una request sin contexto no devuelve filas de negocio.

El setting se aplica **dentro de la transacción** con `SELECT set_config('app.tenant_id', $1, true)` (tercer argumento `true` = local a la transacción). Prohibido dejarlo a nivel de sesión en una conexión del pool. Al devolver la conexión, no queda contexto del request anterior.

Contexto que setea la app según el caso:

| Caso | Settings |
| --- | --- |
| Reserva pública y panel | `app.tenant_id`, `app.user_id` si hay sesión |
| `super_admin` en plataforma | `app.platform_role = super_admin`, `app.user_id` |
| Sesión de soporte | `app.platform_role = super_admin` y `app.tenant_id` del negocio asistido |
| Worker de un job | `app.tenant_id` de ese job y `app.actor = worker` |

## 16. Criterio de esta spec

La Fase 2 queda aceptada cuando las migraciones crean todas las tablas, checks, unicidades, el exclusion constraint de staff, el trigger de capacidad, las extensiones, los dos roles y las políticas RLS, y un test demuestra que el rol `turnoflow_app` sin `app.tenant_id` no lee turnos.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-10: Fase 2. `UNIQUE NULLS NOT DISTINCT` en excepciones de horario, trigger `SECURITY DEFINER`, lectura de plantillas de plataforma, y alta de roles en el init de Postgres.
- 2026-12-20: Fase 3. Funciones `SECURITY DEFINER` para login, cookie y membresías, porque RLS de `users`/`sessions` exige `app.user_id`.
- 2026-12-20: Fase 4. `create_self_service_signup` y semilla de tenant.
- 2026-12-20: Fase 5. `create_tenant_staff` y lectura de usuarios miembros del tenant.
- 2026-12-20: Modalidad de reserva, marca, estado `requested` y capacidad de línea. Migración `0005_booking_modes.sql`.
