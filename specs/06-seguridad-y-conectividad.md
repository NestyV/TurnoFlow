# 06 — Seguridad y conectividad

Estado: **Fase 3 aplicada** el 2026-12-20. El pool de la sección 7 pasa por PgBouncer.
Depende de: `01`, `02`, `05`  
Fecha: 2026-12-10

## 1. Portales y credenciales

| Actor | Credencial | Cookie / secreto |
| --- | --- | --- |
| `admin`, `staff` | email + contraseña | cookie `tf_session`, portal `admin` |
| `super_admin` | email + contraseña | cookie `tf_session`, portal `platform` |
| `customer` | sin contraseña | token HMAC en el URL del turno, o token de historial de 24 h |

La cookie:

- nombre `tf_session`
- valor: token opaco de 32 bytes, base64url
- en la base solo se guarda SHA-256 del token
- `HttpOnly`, `SameSite=Lax`, `Path=/`
- `Secure` cuando `APP_BASE_URL` empieza con `https`
- duración del portal `admin`: 14 días, se renueva si faltan menos de 7
- duración del portal `platform`: 12 horas, sin renovación silenciosa
- un logout setea `revoked_at` y borra la cookie

Login `POST /api/v1/auth/login`:

```json
{ "email": "dueno@negocio.com", "password": "********", "portal": "admin" }
```

`portal = platform` solo inicia sesión si `users.platform_role = super_admin`. Un admin de negocio que pida `platform` recibe `401`, el mismo mensaje que si la contraseña estuviera mal: "Email o contraseña incorrectos." No se dice si el email existe.

Contraseñas: argon2id. Mínimo 10 caracteres. El bootstrap de plataforma obliga a cambiar la contraseña en el primer ingreso si sigue igual a `PLATFORM_BOOTSTRAP_PASSWORD` (se compara el hash en cada login y en `/me`; no se guarda la contraseña de bootstrap en la base). El cambio es `POST /api/v1/auth/change-password` con la sesión abierta. Esta ruta se suma al contrato de `01`.

El rol de app no puede leer `users` por email ni `sessions` por `token_hash` sin `app.user_id`. Esas lecturas usan las funciones `SECURITY DEFINER` de `02` sección 15. Después de identificar al usuario, cada request abre una transacción y aplica `set_config(..., true)`.

Recuperar una contraseña de negocio en la v1: `super_admin` la redefine desde la plataforma (`POST /api/v1/platform/tenants/{id}/members/{userId}/password`). No hay SMTP.

## 2. RBAC

Permisos por rol, dentro del tenant de la membresía. `super_admin` fuera de una sesión de soporte solo usa rutas `/api/v1/platform/**`. Para tocar datos de un negocio abre sesión de soporte o usa los endpoints de plataforma (licencia, restore asistido, reset de contraseña).

| Acción | admin | staff | customer (token) | super_admin en soporte |
| --- | --- | --- | --- | --- |
| Ver y crear turnos | sí | sí | solo el suyo | sí |
| Confirmar un pedido `requested` | sí | sí | no | sí |
| Cancelar / reprogramar fuera de ventana | sí | sí | no | sí |
| Completar / no-show | sí | sí | no | sí |
| Editar servicios, horarios, staff, recursos | sí | no | no | sí |
| Editar reglas y plantillas de WhatsApp | sí | no | no | sí |
| Ver clientes y el historial que permita el plan | sí | sí | su historial, con el link | sí |
| Notas, tags, export | sí, si el plan | no | no | sí, si el plan |
| Backups y restore | sí, si el plan | no | no | sí |
| Ver entitlements | sí | sí | no | sí |
| Cambiar plan o fechas de licencia | no | no | no | solo por API de plataforma, no "como admin" |
| Editar `plan_definitions` | no | no | no | solo por API de plataforma |

Toda query de negocio filtra por el `tenant_id` de la membresía y, además, la conexión tiene RLS con ese mismo id. Las dos capas van juntas. Un id de otro tenant en el URL responde `404`, no `403`, para no confirmar que existe.

`staff` solo ve turnos de su tenant, no de toda la plataforma. En la v1 el staff ve la agenda completa del negocio, no solo la propia: los negocios chicos comparten mostrador. Un recorte "solo mi agenda" queda fuera de la v1.

## 3. Sesión de soporte

`POST /api/v1/platform/tenants/{id}/support-sessions` con `{ "reason": "..." }`. `reason` de 8 a 500 caracteres.

La sesión dura 2 horas (`expires_at`). Mientras está abierta, las rutas `/api/v1/admin/**` aceptan la cookie de plataforma si el header `X-Support-Session` trae el id y la sesión no está vencida ni cerrada. Cada escritura agrega `audit_log` con `support_session_id`, acción, entidad e id.

Sin ese header, la cookie de plataforma no autoriza `/api/v1/admin/**`.

## 4. Alta pública

`POST /api/v1/public/signups` crea, en una sola transacción, vía la función `SECURITY DEFINER` `create_self_service_signup` (dueña del rol migrator, `EXECUTE` otorgado a `turnoflow_app`):

- `tenants.status = pending_activation`
- `onboarding_source = self_service`
- `public_booking_enabled = false`
- usuario `admin` y `memberships`
- `tenant_settings` y reglas semilla

La función no acepta `plan_code`, `status` ni `platform_role`. Esas columnas no están en su firma. El rol de app no tiene `INSERT` directo sobre `users`.

Rate limit de esta ruta: 5 requests por hora por IP.

## 5. Validación

Toda entrada HTTP pasa por Zod antes de tocar dominio. Los errores de Zod se aplanan a `400 VALIDATION_ERROR` con `details.fields`. No se devuelve el schema interno.

Teléfono:

- se interpreta con `libphonenumber-js`
- si no trae `+`, se asume la región `AR` solo para parsear; el valor guardado es E.164 con `+`
- tiene que ser válido (`isValid`) y matchear `^\+[1-9]\d{7,14}$`
- si no, `400 VALIDATION_ERROR`

Zona horaria: tiene que ser un identificador IANA que Luxon acepte. `ART`, `GMT-3` o `Buenos Aires` se rechazan. Default del formulario: `America/Argentina/Buenos_Aires`.

Moneda: tres letras de una lista ISO 4217 incluida en el repo (no se llama a un servicio externo). Default `ARS`.

Slug: `[a-z0-9-]{3,48}`, sin guiones en los extremos, único.

Precios y minutos: enteros, dentro de los rangos de `02` y `03`.

## 6. Zonas horarias

- Los contenedores y Postgres corren en UTC.
- `timestamptz` en la base.
- "Hoy", la grilla, los offsets de 24 h y los reportes usan `tenants.timezone`.
- Un offset de recordatorio de -1440 minutos es 1440 minutos reales antes del instante `service_starts_at`, no "el día anterior a las 9". A las 24 h antes cae en el mismo reloj local, salvo un cambio de horario de verano de esa zona, en cuyo caso manda el instante real. Eso es lo correcto para "24 horas antes".
- La jornada `09:00` es hora de pared de esa zona, convertida con Luxon al guardar el slot.

## 7. Pool de conexiones

Hay dos niveles.

| Nivel | Quién | Tope |
| --- | --- | --- |
| Cliente → PgBouncer | `web` | `DATABASE_POOL_MAX` (10) por proceso |
| Cliente → PgBouncer | `worker` | `WORKER_DATABASE_POOL_MAX` (5) por proceso |
| PgBouncer → Postgres | pooler | `default_pool_size` 20, más `reserve_pool_size` 5 |
| Cliente directo | migrador | una conexión por corrida de migraciones, host `postgres` |

El driver usa `prepare: false`. PgBouncer está en modo `transaction` (contrato en `01`, sección 4.1).

Cada request u operación de worker abre una transacción, ejecuta `set_config(..., true)` para `app.tenant_id`, `app.user_id` y `app.platform_role` según `02`, y commitea o revierte. El tercer argumento `true` limita el setting a esa transacción. No se usa `SET` de sesión. No se guarda un tenant en un estado global del módulo ni en la conexión devuelta al pool. No hay `LISTEN/NOTIFY` ni `pg_advisory_lock` de sesión en conexiones que pasan por PgBouncer.

El migrator no atiende tráfico HTTP. Su URL solo la usa el comando de migración al arrancar `web`, y no pasa por el pooler.

## 8. Contenedores, red y secretos

- Red `turnoflow_internal`. En producción no se publican el 5432 ni el 6432. En local quedan en `127.0.0.1`.
- Proceso uid `1000`. Sin `--privileged` y sin capabilities añadidas.
- `.env` en el host, listado en `.gitignore`. `.env.example` sin secretos.
- La imagen no contiene `.env`, dumps ni la carpeta de backups.
- `SESSION_SECRET`, `APPOINTMENT_TOKEN_SECRET` y `CUSTOMER_LINK_SECRET` son distintos entre sí, cada uno de al menos 32 bytes aleatorios.
- `META_WHATSAPP_TOKEN` y `META_WHATSAPP_PHONE_NUMBER_ID` se inyectan solo en `worker`, como figura en `01`. `web` no envía WhatsApp y no recibe esas variables.
- Backups en el volumen compartido. Permisos de directorio: el usuario del contenedor puede leer y escribir; el directorio no es un bind mount del home del desarrollador en producción.

Headers de `web`:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: DENY`
- en producción, `Strict-Transport-Security` con `max-age=15552000`

Mutaciones autenticadas por cookie: se exige `Origin` igual al origen de `APP_BASE_URL`. Si falta o no coincide → `403 FORBIDDEN`. Los `POST` públicos de reserva también exigen ese `Origin` cuando el header viene; si no viene (algunos clientes muy viejos), se acepta y manda el rate limit. Las herramientas de test locales usan `APP_BASE_URL`.

No se loguean secretos ni el token de sesión. Teléfonos en logs: últimos 4 dígitos.

## 9. Rate limit

Tabla `rate_limit_buckets`. Ventana fija.

| Ruta | Tope | Ventana | Clave |
| --- | --- | --- | --- |
| `POST .../appointments` público | 10 | 10 minutos | IP + tenant |
| `POST .../availability` no aplica (es GET) | 60 GET | 1 minuto | IP + tenant |
| `POST .../signups` | 5 | 1 hora | IP |
| `POST .../customer-link` | 5 | 1 hora | IP + tenant |
| `POST /api/v1/auth/login` | 10 | 15 minutos | IP |
| cancel y reschedule públicos | 10 | 10 minutos | IP + token-hash corto (primeros 8 de sha256) |

Al pasar el tope: `429 RATE_LIMITED` y `Retry-After` en segundos. El cuerpo no distingue "tu IP está bloqueada" de un error genérico más allá del código. Mensaje: "Demasiados intentos. Probá de nuevo en unos minutos."

Implementación: `INSERT ... ON CONFLICT UPDATE` incrementando `hit_count` si `window_started_at` sigue vigente, o reiniciando la ventana. Es atómico en Postgres y vale con varias réplicas de `web`.

## 10. Errores

Forma única, ya definida en `01`:

```json
{ "error": { "code": "SLOT_TAKEN", "message": "Ese horario acaba de ocuparse.", "details": {} } }
```

| HTTP | code | Cuándo |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Zod, teléfono, zona, idempotency key ausente |
| 401 | `UNAUTHORIZED` | Sin sesión o token de turno inválido o vencido |
| 403 | `FORBIDDEN` | Rol insuficiente, Origin |
| 403 | `PLAN_LIMIT` | Entitlement o tope |
| 403 | `LICENSE_INACTIVE` | Licencia en gracia (reserva pública), vencida o suspendida |
| 403 | `CUSTOMER_BLOCKED` | No-show y política `block_public` |
| 403 | `TENANT_UNAVAILABLE` | `restoring`, `draft`, `pending_activation` en rutas públicas de reserva |
| 404 | `NOT_FOUND` | Slug, turno o recurso de otro tenant |
| 409 | `SLOT_TAKEN` | Exclusion constraint, trigger de capacidad, o ningún candidato libre |
| 409 | `IDEMPOTENCY_CONFLICT` | Misma key, otro cuerpo |
| 409 | `APPOINTMENT_NOT_ACTIVE` | Cancelar o mover algo que no está `confirmed` |
| 422 | `CANCEL_WINDOW_CLOSED` | Cliente fuera de ventana |
| 422 | `DURATION_INVALID` | Minutos fuera de 5–720 |
| 422 | `PRICE_INVALID` | Precio negativo |
| 429 | `RATE_LIMITED` | Tope de la sección 9 |
| 500 | `INTERNAL` | Cualquier otra cosa. Sin stack en el cuerpo. El stack va al log con `requestId` |

`details` puede traer `fields` en la validación. No trae SQL.

## 11. Tokens de turno

Ver `04` sección 9. Un token con firma mala o `exp` vencido es `401 UNAUTHORIZED`. Un token válido de otro tenant no puede leerse: el `tenantId` del token tiene que coincidir con el del turno, y RLS usa ese tenant.

El token no es una sesión de panel. No llama a rutas `/api/v1/admin/**`.

## 12. Criterio de esta spec

1. Test de RLS: `turnoflow_app` sin settings no lee `appointments`. Con `app.tenant_id` de A no lee filas de B.
2. Test de login: respuesta idéntica para email inexistente y contraseña mala.
3. Test de rate limit del `POST` de reservas: el request 11 en la ventana obtiene `429`.
4. Un staff que llama a `PATCH` de una notification rule obtiene `403`.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-20: Fase 3. Login y cookie usan las funciones de `02`; el flag de bootstrap se recalcula contra el hash.
- 2026-12-20: Admin y staff pueden confirmar un pedido `requested`.
