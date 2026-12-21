# 01 — Arquitectura y stack

Estado: **Fase 1 aceptada** el 2026-12-10. Fase 3 suma el contrato HTTP de sesión. D11 (PgBouncer) forma parte del contrato.
Depende de: `00-vision-y-alcance.md`  
Fecha: 2026-12-10

Decisiones D2, D3, D4, D7, D8 y D11 de `00` quedan fijadas aquí como contrato técnico. Las versiones exactas de cada paquete se anotan al final de este archivo al cerrar la Fase 1.

## 1. Principios

1. Todo lo que corre en local (WSL Ubuntu) y en la nube es el mismo conjunto de contenedores.
2. La lógica de turnos, licencias y notificaciones vive en módulos compartidos. La web y el worker la importan; no la duplican.
3. PostgreSQL es la fuente de verdad de datos, de la cola de WhatsApp y de los locks de reserva.
4. Ningún endpoint, tabla, env var o dependencia se agrega en código si antes no está en `/specs`.
5. La UI es mobile-first. El caso principal es un celular abriendo `/t/{slug}` desde Instagram o WhatsApp.

## 2. Stack aprobado

| Pieza | Elección | Para qué |
| --- | --- | --- |
| Lenguaje | TypeScript | Web, worker y dominio |
| Runtime | Node.js 24 LTS | Imagen de `web` y `worker` |
| UI y HTTP | Next.js con App Router + React | Páginas SSR de reserva y API `/api/v1` |
| Estilos | Tailwind CSS | Layout mobile-first, sin librería de componentes de terceros en la v1 |
| Validación | Zod | Entradas HTTP y env |
| Datos | PostgreSQL 17 | Datos, RLS, exclusion constraints, cola |
| Consultas | Drizzle ORM + migraciones SQL revisables | El SQL de `02` manda cuando el DSL no alcance |
| Driver | `postgres` (postgres.js) | Pool de conexiones |
| Zonas horarias | Luxon | Grilla de horarios en hora local del tenant |
| Contraseñas | argon2id (paquete `argon2`) | Solo `admin`, `staff` y `super_admin` |
| Teléfonos | `libphonenumber-js` | Normalización y validación E.164 |
| Tests | Vitest; Playwright a partir de la fase de UI | Motor de turnos y flujo móvil |
| Paquetes | pnpm workspaces | Monorepo |
| Contenedores | Docker + Docker Compose | Local y nube |
| Pool de conexiones | PgBouncer (`edoburu/pgbouncer`) | Multiplexa picos de clientes sobre pocas sesiones de Postgres |

Herramientas de desarrollo aprobadas: `typescript`, `drizzle-kit`, `vitest`, `playwright`, `tailwindcss`, `eslint`, `prettier`.

No entran en la v1, salvo que se actualice antes este archivo: Redis, BullMQ, Prisma, NextAuth, un componente kit de terceros, un ORM distinto, un framework distinto de Next.js.

`luxon` está aprobado a propósito: la grilla de turnos suma minutos a una hora de pared dentro de una zona IANA, y eso no queda bien resuelto solo con `Date`.

## 3. Estructura del repositorio

La Fase 1 crea esta estructura y nada de lógica de reservas.

```text
/home/ryzenpc/projects/TurnoFlow
  specs/                      contrato SDD (esta carpeta)
  apps/web/                   Next.js: páginas y /api/v1
  apps/worker/                proceso de cola, licencias y backups
  packages/domain/            duración, disponibilidad, licencias, plantillas
  packages/db/                migraciones SQL (contrato del esquema) y cliente postgres.js. Drizzle entra cuando una fase consulte tablas
  packages/config/            lectura de env con Zod
  docker/Dockerfile           una imagen, dos comandos (web y worker)
  docker/postgres/init-roles.sh
  docker-compose.yml          uso local
  docker-compose.prod.yml     nube: Postgres y PgBouncer sin puerto público
  .env.example                espejo de la sección 6
  package.json
  pnpm-workspace.yaml
  tsconfig.base.json
```

## 4. Contenedores

Cuatro servicios. Los backups semanales corren dentro de `worker`, para que la cola, los reintentos y el respaldo compartan el mismo código de dominio y la misma política de locks. PgBouncer es un servicio aparte: no contiene lógica de negocio y es el único camino de `web` y `worker` hacia Postgres.

| Servicio | Imagen | Puertos | Rol |
| --- | --- | --- | --- |
| `postgres` | `postgres:17-alpine` | Local: `127.0.0.1:${POSTGRES_HOST_PORT:-5432}`. Prod: ninguno publicado | Base de datos. `max_connections=100` |
| `pgbouncer` | `edoburu/pgbouncer` | Local: `127.0.0.1:${PGBOUNCER_HOST_PORT:-6432}`. Prod: ninguno publicado | Pool. Escucha 5432 dentro de la red |
| `web` | build local `turnoflow` | Host `${WEB_PORT:-3000}` → contenedor `3000` | UI y API. Se conecta a `pgbouncer` |
| `worker` | la misma imagen | ninguno | Notificaciones, vigencia de licencias, backups. Se conecta a `pgbouncer` |

Red Docker `turnoflow_internal`. Hacia el host solo se publican `web` y, en local, los puertos de administración de `postgres` y `pgbouncer`.

Volúmenes:

| Volumen | Montaje | Quién |
| --- | --- | --- |
| `pgdata` | datos de Postgres | `postgres` |
| `backups` | `/var/lib/turnoflow/backups` | `worker` y `web` (la descarga lee el mismo volumen) |

`docker-compose.prod.yml` borra los `ports` de `postgres` y de `pgbouncer` (`!reset`). En producción no existen el 5432 ni el 6432 hacia el host.

### 4.1 PgBouncer

Modo fijo: `transaction`. En ese modo una transacción ocupa una sesión real de Postgres y, al hacer commit, la sesión vuelve al pool. Por eso absorbe un pico: cientos de clientes HTTP pueden estar conectados y Postgres solo ve `default_pool_size` más la reserva.

| Parámetro | Default | Motivo |
| --- | --- | --- |
| `pool_mode` | `transaction` | Único valor admitido. Una reserva es una transacción |
| `max_client_conn` | `300` | Tope de clientes que el pooler acepta |
| `default_pool_size` | `20` | Sesiones reales hacia Postgres para el tráfico de app |
| `min_pool_size` | `2` | Sesiones tibias |
| `reserve_pool_size` | `5` | Margen corto si las 20 están ocupadas |
| `reserve_pool_timeout` | `3` | Segundos antes de usar la reserva |
| `query_wait_timeout` | `30` | Si el pool sigue lleno, el cliente falla en vez de colgarse |
| `server_reset_query` | `DISCARD ALL` | Limpia la sesión real entre clientes |
| `auth_type` | `scram-sha-256` | Igual que PostgreSQL 17 |
| `ignore_startup_parameters` | `extra_float_digits` | Lo manda el driver `postgres` |

`20 + 5` sesiones de app, más las conexiones directas del migrador y de un administrador, entran en `max_connections=100`.

`web` y `worker` usan `DATABASE_URL` con host `pgbouncer`. El driver abre el pool con `prepare: false`: el modo transaction no conserva prepared statements entre transacciones.

`DATABASE_URL_MIGRATOR` apunta al host `postgres`, sin pasar por PgBouncer. Las migraciones son el único tráfico de aplicación que entra directo. No se usan `LISTEN/NOTIFY` ni advisory locks de sesión a través del pooler. Los locks de reserva siguen siendo `FOR UPDATE` y constraints, que viven dentro de la transacción.

El script `docker/postgres/init-roles.sh` crea `turnoflow_app` y `turnoflow_migrator` en el primer arranque del volumen, para que el pooler pueda autenticar. La Fase 2 vuelve a crearlos con `IF NOT EXISTS` desde las migraciones. Las contraseñas de esos roles son URL-safe (letras, números, `_`, `-`).

Arranque:

1. `postgres` healthy (`pg_isready`), con los roles ya creados por el init.
2. `pgbouncer` healthy (`pg_isready` contra su propio puerto).
3. `web` aplica migraciones con `DATABASE_URL_MIGRATOR` y después sirve usando `DATABASE_URL`.
4. `worker` no migra. Espera a PgBouncer y empieza los bucles que correspondan a la fase.

Health:

- `web`: `GET /api/v1/health` responde `200` con `{ "ok": true }` sin tocar tablas de negocio. Incluye un `SELECT 1` que viaja por PgBouncer. Si ese `SELECT` falla, responde `503` con `{ "ok": false }`.
- `worker`: log estructurado `worker_heartbeat` al arrancar y luego cada 60 s. No expone puerto en la v1.

Usuario del proceso en la imagen: uid `1000`, sin capacidades extra. Los secretos entran por entorno, nunca se copian al `Dockerfile`.

## 5. Procesos del worker

Tres bucles en el mismo proceso, cada uno con su intervalo (variables de entorno, ver sección 6):

| Bucle | Default | Hace |
| --- | --- | --- |
| Notificaciones | 5000 ms | Toma jobs `pending` vencidos, envía, reintenta o marca `failed` |
| Licencias | 60000 ms | Pasa a `expired` lo que superó la gracia y encola avisos de vencimiento |
| Backups | 3600000 ms | Si un tenant no tiene un backup exitoso en 7 días, corre uno |

Los tres bucles son idempotentes: si el proceso se reinicia, retoma por el estado en Postgres.

Escala horizontal del worker: más de una réplica es válida porque la toma de jobs usa `FOR UPDATE SKIP LOCKED`. En la v1 Compose levanta una sola réplica. No se levanta una segunda hasta que el spec de despliegue lo diga.

## 6. Variables de entorno

`.env.example` de la Fase 1 contiene exactamente estas claves, sin valores secretos reales.

| Variable | Obligatoria | Uso |
| --- | --- | --- |
| `NODE_ENV` | sí | `development` o `production` |
| `APP_BASE_URL` | sí | Origen público, sin barra final. Arma enlaces de reserva y de gestión |
| `WEB_PORT` | no | Puerto del host hacia `web`. Default `3000`. El contenedor sigue escuchando 3000 |
| `POSTGRES_HOST_PORT` | no | Puerto del host hacia Postgres, solo en local. Default `5432` |
| `PGBOUNCER_HOST_PORT` | no | Puerto del host hacia PgBouncer, solo en local. Default `6432` |
| `DATABASE_URL` | sí | Rol `turnoflow_app` vía PgBouncer (`host=pgbouncer`). Sin `BYPASSRLS` |
| `DATABASE_URL_MIGRATOR` | sí | Rol `turnoflow_migrator` directo a Postgres (`host=postgres`). Solo migraciones |
| `POSTGRES_PASSWORD` | sí | Superusuario del contenedor `postgres`. No entra a `web` ni a `worker` |
| `APP_DB_PASSWORD` | sí | Password de `turnoflow_app`. URL-safe |
| `MIGRATOR_DB_PASSWORD` | sí | Password de `turnoflow_migrator`. URL-safe |
| `DATABASE_POOL_MAX` | no | Conexiones de `web` hacia PgBouncer. Default `10` |
| `WORKER_DATABASE_POOL_MAX` | no | Conexiones de `worker` hacia PgBouncer. Default `5` |
| `PGBOUNCER_MAX_CLIENT_CONN` | no | Default `300` |
| `PGBOUNCER_DEFAULT_POOL_SIZE` | no | Default `20` |
| `PGBOUNCER_MIN_POOL_SIZE` | no | Default `2` |
| `PGBOUNCER_RESERVE_POOL_SIZE` | no | Default `5` |
| `SESSION_SECRET` | sí | Firma de sesión. Mínimo 32 bytes |
| `APPOINTMENT_TOKEN_SECRET` | sí | Token de gestionar un turno |
| `CUSTOMER_LINK_SECRET` | sí | Enlace de historial de 24 h |
| `WHATSAPP_PROVIDER` | sí | `log` o `meta_cloud` |
| `META_GRAPH_VERSION` | si hay Meta | Default `v21.0` |
| `META_WHATSAPP_TOKEN` | solo en `worker`, si hay Meta | Token del system user. No se inyecta en `web` |
| `META_WHATSAPP_PHONE_NUMBER_ID` | solo en `worker`, si hay Meta | Número emisor |
| `META_WHATSAPP_TEMPLATE_LANGUAGE` | si hay Meta | Default `es_AR` |
| `META_TEMPLATE_CONFIRMATION` | si hay Meta | Nombre de plantilla aprobada |
| `META_TEMPLATE_REMINDER` | si hay Meta | Nombre de plantilla aprobada |
| `META_TEMPLATE_CANCELLATION` | si hay Meta | Nombre de plantilla aprobada |
| `META_TEMPLATE_RESCHEDULE` | si hay Meta | Nombre de plantilla aprobada |
| `META_TEMPLATE_POST_APPOINTMENT` | si hay Meta | Nombre de plantilla aprobada |
| `PLATFORM_BOOTSTRAP_EMAIL` | sí en el primer arranque | Crea el `super_admin` si no hay ninguno |
| `PLATFORM_BOOTSTRAP_PASSWORD` | sí en el primer arranque | Mínimo 10 caracteres. Se cambia después del primer ingreso |
| `PLATFORM_BOOTSTRAP_NAME` | no | Default `Platform Admin` |
| `BACKUP_DIR` | sí | Default `/var/lib/turnoflow/backups` |
| `BACKUP_RETENTION_COUNT` | no | Default `8` backups exitosos por tenant |
| `NOTIFICATION_POLL_MS` | no | Default `5000` |
| `LICENSE_POLL_MS` | no | Default `60000` |
| `BACKUP_POLL_MS` | no | Default `3600000` |
| `LOG_LEVEL` | no | `info` en prod, `debug` en local |
| `ENFORCE_PROD_SECRETS` | no | `true` en `docker-compose.prod.yml`. Rechaza secretos que contienen `devonly_` |

Los contenedores de `web` y `worker` corren con `NODE_ENV=production` porque el proceso es el build de Next (`next start`). El reloj de los contenedores es `TZ=UTC`. La hora de pared es siempre la zona del tenant (`tenants.timezone`), calculada en aplicación. `ENFORCE_PROD_SECRETS=true` solo en el override de producción: ahí se rechazan contraseñas y secretos que todavía traen la marca `devonly_`.

## 7. Despliegue en la nube

Objetivo de la v1: un VPS (o cualquier host) con Docker Engine y Compose. No hace falta un PaaS de pago.

1. Clonar el repo en el host.
2. Crear `.env` de producción en el host, fuera de la imagen.
3. `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`.
4. Poner un reverse proxy TLS delante del puerto 3000 (Caddy o el proxy que ya exista en el host). El proxy no es un servicio de este Compose en la v1: se documenta como requisito del host. Si en la Fase 1 se decide empaquetar Caddy, se actualiza esta sección primero.
5. `APP_BASE_URL` es la URL `https` pública.

Postgres puede dejar de ser el contenedor local y pasar a una instancia PostgreSQL 17 administrada. En ese caso `DATABASE_URL_MIGRATOR` apunta a esa instancia, `pgbouncer` apunta a esa instancia, y `DATABASE_URL` sigue apuntando a `pgbouncer`. Se mantienen las extensiones `pgcrypto`, `citext` y `btree_gist`. El código de aplicación no cambia.

Backups de archivo viven en el volumen `backups`. Un disco lleno es un incidente de plataforma: el job queda `failed` y se reintenta en el siguiente ciclo. No se borra el último backup exitoso para "hacer espacio".

## 8. Escalabilidad prevista (sin implementarla en la v1)

Estas palancas ya quedan habilitadas por el diseño. No se construyen ahora.

| Palanca | Qué permite el diseño |
| --- | --- |
| PgBouncer | Ya está en la v1. Un pico de clientes no se traduce 1:1 en sesiones de Postgres |
| Más réplicas de `web` | Sesión en Postgres, sin estado en memoria. El proxy TLS del host reparte HTTP. PgBouncer sigue siendo un solo pool |
| Más réplicas de `worker` | `SKIP LOCKED` en la cola |
| Postgres gestionado | El pooler y el migrador cambian de host; la app sigue hablando con PgBouncer |
| Separar backups a otro disco | Cambiar el volumen `backups` |

Rate limit y locks viven en Postgres para que dos réplicas de `web` no se pisen.

## 9. Contrato HTTP inicial

Prefijo `/api/v1`. Cualquier ruta nueva se agrega aquí y en `07` antes de implementarla. Los cuerpos se validan con Zod. Las fechas de instante viajan en ISO-8601 con zona (`timestamptz`). Las fechas de grilla viajan como `YYYY-MM-DD` en la zona del tenant.

Errores: ver códigos en `06`. Forma única:

```json
{ "error": { "code": "SLOT_TAKEN", "message": "Ese horario acaba de ocuparse.", "details": {} } }
```

`message` está en español. `code` es estable.

### 9.1 Salud y sesión

| Método y ruta | Auth | Uso |
| --- | --- | --- |
| `GET /api/v1/health` | no | Salud |
| `POST /api/v1/auth/login` | no | `admin`, `staff` o `super_admin` |
| `POST /api/v1/auth/logout` | sesión | Cierra la sesión |
| `GET /api/v1/auth/me` | sesión | Usuario, portal y membresías |
| `POST /api/v1/auth/change-password` | sesión | Cambio de contraseña, incluido el primer ingreso del bootstrap |

Cuerpo de login:

```json
{ "email": "dueno@negocio.com", "password": "********", "portal": "admin" }
```

`portal` es `admin` o `platform`. Respuesta `200` de login y de `GET /api/v1/auth/me`:

```json
{
  "user": { "id": "uuid", "email": "dueno@negocio.com", "name": "Dueño", "platformRole": null },
  "portal": "admin",
  "mustChangePassword": false,
  "memberships": [
    { "tenantId": "uuid", "role": "admin", "status": "active", "slug": "barberia-centro", "name": "Barbería Centro" }
  ]
}
```

`mustChangePassword` es `true` solo si el usuario es `super_admin` y el hash todavía verifica contra `PLATFORM_BOOTSTRAP_PASSWORD`. Login fallido, email inexistente, portal `platform` pedido por quien no es `super_admin`, o portal `admin` sin membresía activa: `401` con el mismo cuerpo `{ "error": { "code": "UNAUTHORIZED", "message": "Email o contraseña incorrectos.", "details": {} } }`.

Logout responde `{ "ok": true }` y borra la cookie. Cambio de contraseña:

```json
{ "currentPassword": "********", "newPassword": "**********" }
```

`newPassword` tiene al menos 10 caracteres. Éxito: `{ "ok": true }`.

### 9.2 Público

| Método y ruta | Auth | Uso |
| --- | --- | --- |
| `POST /api/v1/public/signups` | no | Alta autoservicio |

Cuerpo de `POST /api/v1/public/signups`:

```json
{
  "businessName": "Barbería Centro",
  "slug": "barberia-centro",
  "vertical": "barberia",
  "phone": "11 5555-5555",
  "timezone": "America/Argentina/Buenos_Aires",
  "currency": "ARS",
  "adminName": "Dueño",
  "email": "dueno@negocio.com",
  "password": "**********"
}
```

`timezone` y `currency` son opcionales (defaults de `06`). El cuerpo no acepta `planCode`, `status` ni `platformRole`: si vienen, se ignoran. Respuesta `201`:

```json
{
  "tenantId": "uuid",
  "slug": "barberia-centro",
  "status": "pending_activation",
  "publicBookingEnabled": false
}
```
| `GET /api/v1/public/tenants/{slug}` | no | Ficha pública |
| `GET /api/v1/public/tenants/{slug}/catalog` | no | Servicios, atributos y staff/recursos visibles. Incluye `browseByTime`, `bookingMode`, `maxAdvanceDays` y `timezone` |
| `GET /api/v1/public/tenants/{slug}/availability` | no | Horarios reales |
| `POST /api/v1/public/tenants/{slug}/appointments` | no | Crear turno. Exige `Idempotency-Key` |
| `GET /api/v1/public/appointments/{token}` | token | Ver turno. Incluye `serviceId`, `staffId`, `resourceId` y `slug` para reprogramar |
| `POST /api/v1/public/appointments/{token}/cancel` | token | Cancelar |
| `POST /api/v1/public/appointments/{token}/reschedule` | token | Reprogramar |

`GET .../availability` usa query `serviceId`, `date` (`YYYY-MM-DD`), `attributes` (JSON), `staffId` y `resourceId` opcionales. La respuesta es la de `03` sección 5. Si viene `start` (ISO) y el plan tiene `browse_by_time`, la respuesta lista quién está libre en ese inicio: `attendants: [{ staffId, resourceId, staffName, resourceName }]`.

`POST .../appointments` exige `Idempotency-Key`. Cuerpo: `serviceId`, `attributes`, `staffId`, `resourceId`, `start`, `customerName`, `customerPhone`. En autogestión `start` es obligatorio y el turno nace `confirmed`. En reserva asistida `start` es la preferencia, puede omitirse, y el turno nace `requested` sin bloquear agenda. Respuesta `201` con el turno, `manageToken` y los datos de confirmación o de pedido recibido. Misma key y mismo cuerpo: `200` con el turno ya creado.

Al otorgar una licencia vigente, `public_booking_enabled` pasa a `true`.
| `POST /api/v1/public/tenants/{slug}/customer-link` | no | Pide el enlace de historial por WhatsApp |

### 9.3 Panel (`admin` y `staff`, con los permisos de `06`)

| Método y ruta | Uso |
| --- | --- |
| `GET /api/v1/admin/tenant` | Datos y settings |
| `PATCH /api/v1/admin/tenant` | Edita lo que el rol permite |
| `GET /api/v1/admin/entitlements` | Flags efectivos del plan |
| CRUD `/api/v1/admin/services` | Servicios, atributos y reglas de duración |
| CRUD `/api/v1/admin/staff` | Staff reservable |
| CRUD `/api/v1/admin/resources` | Boxes, puestos, mesas |
| CRUD `/api/v1/admin/schedules` | Horario semanal |
| CRUD `/api/v1/admin/schedule-exceptions` | Cierres y horarios especiales |
| CRUD `/api/v1/admin/notification-rules` | Reglas de WhatsApp |
| CRUD `/api/v1/admin/notification-templates` | Textos, si el plan lo permite |
| `GET /api/v1/admin/customers` | Listado |
| `GET /api/v1/admin/customers/{id}` | Historial |
| `PATCH /api/v1/admin/customers/{id}` | Notas, tags, desbloqueo de no-show, según plan |
| `GET /api/v1/admin/appointments` | Agenda |
| `POST /api/v1/admin/appointments` | Alta manual |
| `POST /api/v1/admin/appointments/{id}/cancel` | Cancelar |
| `POST /api/v1/admin/appointments/{id}/reschedule` | Reprogramar |
| `POST /api/v1/admin/appointments/{id}/confirm` | Asignar y confirmar un pedido `requested` |
| `POST /api/v1/admin/appointments/{id}/complete` | Marcar realizado |
| `POST /api/v1/admin/appointments/{id}/no-show` | Marcar inasistencia |
| `GET /api/v1/admin/notification-jobs` | Cola visible según plan |
| `POST /api/v1/admin/backups` | Backup manual, si el plan lo permite |
| `GET /api/v1/admin/backups` | Listado |
| `GET /api/v1/admin/backups/{id}/download` | Descarga, si el plan lo permite |
| `POST /api/v1/admin/restores` | Restore, según `restore_mode` |
| `GET /api/v1/admin/metrics` | Métricas del plan |

### 9.4 Plataforma (`super_admin`)

| Método y ruta | Uso |
| --- | --- |
| `GET /api/v1/platform/tenants` | Listado, incluye `pending_activation` |
| `POST /api/v1/platform/tenants` | Alta asistida |
| `GET /api/v1/platform/tenants/{id}` | Detalle |
| `PATCH /api/v1/platform/tenants/{id}` | Estado del tenant, datos |
| `POST /api/v1/platform/tenants/{id}/subscription` | Otorgar, renovar o cambiar plan |

`POST /api/v1/platform/tenants` crea el tenant `assisted` con admin, settings y reglas semilla. Si el cuerpo trae `planCode` y `termCode`, otorga la licencia en la misma operación y deja el tenant `active`.

`POST /api/v1/platform/tenants/{id}/subscription`:

```json
{ "planCode": "basico", "termCode": "m6", "note": "" }
```

`termCode = custom` exige `endsAt`. `startsAt` default: ahora. `graceEndsAt` default: `endsAt + 7 días`. Respuesta incluye `effectiveStatus` (`operativa`, `por_vencer`, `en_gracia`, `vencida`, `suspendida`, `sin_licencia`). Al otorgar una licencia vigente, `tenants.status` pasa a `active`.
| `POST /api/v1/platform/tenants/{id}/members/{userId}/password` | Redefine la contraseña de un admin o staff. No hay email de recupero en la v1 |
| `POST /api/v1/platform/tenants/{id}/support-sessions` | Abre sesión de soporte |
| `POST /api/v1/platform/support-sessions/{id}/end` | La cierra |
| `GET /api/v1/platform/plan-definitions` | Matriz vigente |
| `PATCH /api/v1/platform/plan-definitions/{code}` | Edita límites de un plan |
| `PUT /api/v1/platform/tenants/{id}/entitlement-overrides` | Ajuste de un solo negocio |
| `POST /api/v1/platform/tenants/{id}/restores` | Restore asistido |
| `GET /api/v1/platform/audit-log` | Auditoría |

### 9.5 Catálogo (Fase 5)

`staff` puede leer. Escribir exige `admin` o sesión de soporte. Un id de otro tenant responde `404`.

| Método y ruta | Uso |
| --- | --- |
| `GET /api/v1/admin/entitlements` | Mapa efectivo: `plan_definitions.features` más overrides |
| CRUD `/api/v1/admin/services` | Servicio. `GET` de un id incluye atributos, opciones y reglas |
| `POST/PATCH/DELETE /api/v1/admin/services/{id}/attributes` | Atributos del servicio |
| `POST/PATCH/DELETE /api/v1/admin/services/{id}/attributes/{attributeId}/options` | Opciones |
| `POST/PATCH/DELETE /api/v1/admin/services/{id}/duration-rules` | Reglas `advanced` |
| CRUD `/api/v1/admin/staff` | Alta con email, contraseña, nombre y `displayName` |
| CRUD `/api/v1/admin/resources` | Recursos |
| CRUD `/api/v1/admin/schedules` | Horario semanal. `endLocal` tiene que ser posterior a `startLocal` |
| CRUD `/api/v1/admin/schedule-exceptions` | Cierres y horarios especiales |
| CRUD `/api/v1/admin/notification-templates` | Textos propios. `basico` responde `403 PLAN_LIMIT` |
| `POST /api/v1/admin/catalog/vertical-template` | Aplica la plantilla de rubro si el catálogo está vacío |

`POST /api/v1/platform/tenants/{id}/subscription` acepta `applyVerticalTemplate: true` para cargar esa plantilla al activar.

Los topes y tiers se evalúan con entitlements, no con `plan_code`. Un atributo `plus` en modo `simple`, un segundo staff `bookable` con `staff_limit = 1`, o una plantilla custom sin `whatsapp_templates_custom` responden `403 PLAN_LIMIT`. Un horario que cruza medianoche responde `400 VALIDATION_ERROR`.

Páginas (sin ser API): `/`, `/t/{slug}`, `/t/{slug}/cita/{token}`, `/ingresar`, `/alta`, `/panel/**`, `/plataforma/**`.

## 10. UI responsive

El diseño se implementa de mobile hacia arriba.

| Ancho | Comportamiento de la reserva |
| --- | --- |
| base, hasta 639 px | Una columna. Fecha en tira horizontal. Botones de horario de al menos 44 px de alto. Barra de confirmar fija abajo. |
| desde 768 px | Dos columnas: elección a la izquierda, resumen a la derecha. |
| desde 1024 px | Mismo esquema, con ancho máximo centrado. |

No hay acciones que solo existan en hover. La página pública declara Open Graph (`og:title` = nombre del negocio, `og:description` = texto de presentación) para la vista previa de WhatsApp. El primer render del catálogo es HTML de servidor, para que el navegador interno de WhatsApp muestre contenido sin esperar un bundle grande.

## 11. Logs

JSON a stdout, una línea por evento. Campos mínimos: `time`, `level`, `msg`, `service` (`web` o `worker`), `requestId` cuando hay request. No se loguean contraseñas, tokens de sesión, `SESSION_SECRET`, ni el token de Meta. El teléfono en logs se enmascara dejando los últimos 4 dígitos.

## 12. Criterio de esta spec

La Fase 1 queda aceptada solo si el esqueleto coincide con las secciones 3, 4 y 6, y si `GET /api/v1/health` responde `200` con un `SELECT 1` que pasó por PgBouncer.

## 13. Versiones fijadas al cerrar la Fase 1

| Pieza | Versión |
| --- | --- |
| Next.js | 16.5.1 |
| React | 19.3.1 |
| React DOM | 19.3.1 |
| Drizzle ORM | 0.44.7 |
| Zod | 4.6.7 |
| Luxon | 3.7.2 |
| Tailwind CSS | 4.3.5 |
| Node.js | 24.24.0, imagen `node:24-alpine` |
| PostgreSQL | 17.12, imagen `postgres:17-alpine` |
| PgBouncer | 1.26.1, imagen `edoburu/pgbouncer:latest` |
| postgres.js | 3.4.11 |
| argon2 | 0.41.1 |
| libphonenumber-js | 1.13.19 |

`GET http://127.0.0.1:3080/api/v1/health` respondió `200` con `{ "ok": true }`. En esta máquina `WEB_PORT=3080` y `POSTGRES_HOST_PORT=5442` porque 3000 y 5432 ya los usa otro proyecto. El merge con `docker-compose.prod.yml` no publica 5432 ni 6432.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-10: D11. PgBouncer en modo transaction entre la app y Postgres.
- 2026-12-10: Fase 1 aceptada. Versiones de la sección 13.
- 2026-12-20: Fase 3. Contrato de login, `/me`, logout y cambio de contraseña. argon2 0.41.1.
- 2026-12-20: Fase 4. Contrato de signup, alta asistida y licencia.
- 2026-12-20: Fase 5. Contrato HTTP de catálogo, horarios y entitlements.
- 2026-12-20: Fase 6. Contrato de availability, alta de turno, token de gestión y licencia con reserva pública.
- 2026-12-20: Availability por horario, pedido asistido, confirmación de pedido y ficha pública con marca y modalidad.
- 2026-12-20: Fase 7. Páginas `/t/{slug}` y `/t/{slug}/cita/{token}`.
