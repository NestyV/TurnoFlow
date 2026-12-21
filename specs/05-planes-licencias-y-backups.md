# 05 — Planes, licencias y backups

Estado: **matriz semilla confirmada** el 2026-12-10. Sigue siendo editable en `plan_definitions` sin cambiar el código.  
Depende de: `00`, `02`, `04`  
Fecha: 2026-12-10

La matriz de abajo es un **borrador editable**. Los números y los booleanos viven en `plan_definitions.features`. `super_admin` puede cambiarlos desde la plataforma sin un deploy, y puede ajustar un solo negocio con `tenant_entitlement_overrides`.

El código de pantallas y de API no pregunta `plan_code == 'plus'`. Pregunta por la clave de entitlement. El único lugar que lee `plan_code` para armar el mapa efectivo es el servicio de entitlements: parte de `plan_definitions.features` y superpone overrides del tenant.

Cambiar un número de esta matriz no cambia tablas ni el motor de turnos. Agregar una clave nueva sí exige actualizar este archivo y el validador Zod de `features` en el mismo cambio.

## 1. Plazos de licencia

`subscriptions.term_code`:

| Código | Plazo | Cómo se calcula `ends_at` |
| --- | --- | --- |
| `m6` | 6 meses | `starts_at` más 6 meses calendario, misma hora |
| `m12` | 12 meses | `starts_at` más 12 meses calendario |
| `custom` | el que cargue `super_admin` | `ends_at` viene en el request y tiene que ser posterior a `starts_at` |

`grace_ends_at` por defecto es `ends_at + 7 días`. `super_admin` puede mandar otra `grace_ends_at` posterior a `ends_at`.

No hay cobro automático. Renovar es un acto de `super_admin`: actualiza `ends_at`, `grace_ends_at`, `term_code` y, si corresponde, `plan_code`, y deja una fila en `subscription_events`.

## 2. Matriz borrador

`staff_limit` y `resource_limit`: número entero, o `null` si no hay tope. El conteo incluye solo filas `bookable = true`.

| Clave | Tipo | `basico` | `plus` | `full` |
| --- | --- | --- | --- | --- |
| `public_booking` | bool | true | true | true |
| `duration_mode` | `simple` \| `params` \| `advanced` | `simple` | `params` | `advanced` |
| `buffers` | bool | false | false | true |
| `staff_limit` | int o null | 1 | 5 | null |
| `resource_limit` | int o null | 1 | 5 | null |
| `cancel_reschedule` | bool | true | true | true |
| `cancel_policy_configurable` | bool | false | true | true |
| `customer_history` | `basic` \| `full` | `basic` | `full` | `full` |
| `customer_notes` | bool | false | true | true |
| `customer_tags_export` | bool | false | false | true |
| `whatsapp_confirmation` | bool | true | true | true |
| `whatsapp_templates_custom` | bool | false | true | true |
| `reminder_rules_max` | int o null | 1 | 2 | null |
| `whatsapp_post_appointment` | bool | false | false | true |
| `whatsapp_retry_max_attempts` | int | 5 | 5 | 8 |
| `metrics` | `basic` \| `plus` \| `full` | `basic` | `plus` | `full` |
| `noshow_policies` | bool | false | false | true |
| `backup_weekly` | bool | true | true | true |
| `backup_manual` | bool | false | true | true |
| `backup_download` | bool | false | true | true |
| `restore_mode` | `assisted` \| `self_service` | `assisted` | `assisted` | `self_service` |
| `backup_restore_history` | bool | false | false | true |
| `priority_support` | bool | false | false | true |
| `browse_by_time` | bool | false | true | true |
| `assisted_booking` | bool | false | true | true |
| `branding` | `basic` \| `plus` \| `full` | `basic` | `plus` | `full` |

`priority_support` no cambia código de reservas. La pantalla de plataforma muestra el badge para que Sebastian priorice el pedido. No hay mesa de ayuda embebida.

### 2.1 Qué significa cada plan, en lenguaje de producto

**Básico.** Enlace público mobile-first. Reserva con bloqueo anti doble turno. Duración simple: la del servicio, más extras booleanos de `tier = basic`. Un profesional o un recurso, o "cualquiera" sobre ese único candidato. Cancelar y reprogramar con la ventana default (el negocio no edita los minutos de la ventana: `cancel_policy_configurable` es false y la API rechaza el cambio de `cancel_min_lead_minutes` y `reschedule_min_lead_minutes`). Historial básico: lista de turnos del cliente con servicio, estado y fecha. Confirmación estándar de WhatsApp. Un recordatorio (24 h). Licencia por periodo. Backup semanal automático. Restore solo asistido por `super_admin`. Resumen simple de turnos.

**Plus.** Todo lo de Básico. Duración por parámetro (sedán / SUV / pickup, extras con delta). Hasta 5 profesionales y 5 recursos, números editables en la matriz. El negocio edita la ventana de cancelación y reprogramación. El cliente puede ver horarios sin elegir quién atiende y consultar quién está libre en un horario. El negocio puede pasar a reserva asistida: el público ve "Solicitar turno" y un admin o staff asigna después. Colores propios en la página pública. Historial con notas, cantidad de turnos realizados, cancelaciones e inasistencias. Plantillas de WhatsApp editables. Recordatorios de 24 h y de 2 h, con offsets editables dentro del tope de 2. Backup semanal, backup manual y descarga. El restore se solicita y lo ejecuta `super_admin`. Métricas de ocupación, ingreso estimado y rendimiento por staff.

**Full.** Todo lo de Plus. Reglas de duración compuestas y buffers de preparación o limpieza. Profesionales y recursos sin tope, cada uno con horario propio (el horario propio ya existe en el modelo para todos; el tope de cantidad es lo que cambia). Política de no-show recurrente. Tags y exportación CSV del padrón de ese tenant. Reglas de WhatsApp ampliadas (30 min antes, post-turno, y las que se agreguen) con más reintentos y detalle del error. Restore autoservicio, más historial de backups y restores. Comparación de métricas contra el periodo anterior.

## 3. Estados de la licencia

Guardados en `subscriptions.status`: `active`, `expired`, `suspended`.

Calculados, no guardados:

| Estado efectivo | Condición |
| --- | --- |
| sin licencia | no hay fila, o el tenant está `pending_activation` / `draft` |
| operativa | `status = active` y `starts_at <= now < ends_at` |
| por vencer | operativa y faltan 14 días o menos |
| en gracia | `status = active` y `ends_at <= now < grace_ends_at` |
| vencida | `status = expired`, o `now >= grace_ends_at` |
| suspendida | `subscription.status = suspended` o `tenant.status = suspended` |

El worker, una vez por minuto, pone `expired` cuando `now >= grace_ends_at` y el estado sigue `active`, y escribe `subscription_events`.

### 3.1 Qué puede hacerse en cada estado

| Acción | Operativa / por vencer | En gracia | Vencida o suspendida |
| --- | --- | --- | --- |
| Reserva pública nueva | sí, si `public_booking_enabled` | no | no |
| Alta de turno por admin o staff | sí | sí | no |
| Ver agenda y historial | sí | sí | sí, solo lectura |
| Cancelar o reprogramar existente | sí | sí | no |
| Recordatorios de turnos ya confirmados | sí | sí | no: los `pending` se cancelan al pasar a vencida |
| Confirmación de un turno recién creado | sí | sí, si lo creó el panel | no |
| Editar servicios, horarios, reglas | sí | sí | no |
| Backup semanal | sí | sí | sí, mientras el tenant no esté `suspended` |
| Ingreso al panel | sí | sí | sí, para ver datos y pedir renovación |
| Página pública | reserva | mensaje de que no toma reservas nuevas; los enlaces de turnos ya sacados siguen abriendo | mensaje de que no toma reservas |

"Por vencer" no corta funciones. Muestra un aviso en el panel.

Avisos por WhatsApp al `tenants.phone_e164`, hitos `t14`, `t7`, `t1`, `t0` (el día en que `ends_at` se cumple) y `grace_started`. Un hito se encola una sola vez (`dedupe_key` de `04`). El texto dice el nombre del negocio, el plan y la fecha de fin, y manda al ingreso del panel.

Al pasar a `expired`, el worker marca `cancelled` los `notification_jobs` `pending` de ese tenant cuyo `kind` es `reminder` o `post_appointment`. No borra los `sent`.

`suspended` lo pone `super_admin` a mano (abuso, impago decidido por él, pedido del dueño). Tiene el mismo efecto de uso que vencida, y además detiene el backup semanal.

## 4. Enforce de límites

| Acción | Regla |
| --- | --- |
| Crear staff `bookable` | si `staff_limit` no es null y el conteo actual de bookable es `>= staff_limit` → `403 PLAN_LIMIT` |
| Crear recurso bookable | igual con `resource_limit` |
| Guardar buffers distintos de 0 | solo si `buffers` |
| Guardar regla de duración compuesta | solo si `duration_mode = advanced` |
| Guardar atributo `tier = plus` | modo `params` o `advanced` |
| Guardar atributo `tier = full` | modo `advanced` |
| Cambiar minutos de cancelación | solo si `cancel_policy_configurable` |
| Editar notas de cliente | solo si `customer_notes` |
| Editar tags o exportar CSV | solo si `customer_tags_export` |
| Editar plantilla | solo si `whatsapp_templates_custom` |
| Activar otro reminder | no pasar `reminder_rules_max` |
| Backup manual o descarga | flags correspondientes |
| Restore desde el panel | solo si `restore_mode = self_service` |
| Bloqueo automático por no-show | solo si `noshow_policies` |
| Consultar quién atiende en un horario | solo si `browse_by_time` |
| Guardar `booking_mode = assisted` | solo si `assisted_booking` |
| Guardar colores propios | solo si `branding` es `plus` o `full` |
| Guardar `brand_logo_url` | solo si `branding = full` |

Pasarse del límite no borra datos que ya existían: si un override baja el tope y el negocio tenía 5 staff, no se borra ninguno; no puede crear otro hasta desactivar (`bookable = false`) los que sobren. La reserva sobre un staff que sigue `bookable` continúa.

## 5. Métricas

Zona del reporte: la del tenant. El rango default del panel es los últimos 7 días locales inclusive, y se puede pedir otro rango de hasta 366 días.

**`metrics = basic`.** Conteo de turnos por día local, agrupado por `status`, más el total de hoy y de los próximos 7 días (`confirmed`).

**`metrics = plus`.** Lo de basic, más:

- Ingreso estimado: suma de `price_minor` de turnos `confirmed` o `completed` cuyo `service_starts_at` cae en el rango. `cancelled` y `no_show` no suman. Una sola moneda por tenant, así que la suma es válida.
- Ocupación: `busy_minutes / open_minutes`. `busy_minutes` es la suma de los minutos de `[starts_at, ends_at)` de turnos `confirmed` o `completed`, recortados al rango. `open_minutes` es la suma de las jornadas de los staff o recursos `bookable`, ya restadas las excepciones `closed` y los breaks. Si `open_minutes = 0`, la ocupación es null.
- Rendimiento por staff: cantidad de turnos `confirmed` + `completed` y suma de `price_minor` de esos turnos, por `staff_id`. Los turnos solo con recurso salen en una fila "Sin profesional".

**`metrics = full`.** Lo de plus, más los mismos tres números del periodo inmediatamente anterior de igual cantidad de días, y la diferencia absoluta. No hay porcentajes con división por cero: si el periodo anterior es 0, la diferencia es el valor actual y el campo `previous` es 0.

Estas métricas se calculan al pedirlas. No hay tabla de hechos en la v1.

## 6. Historial del cliente que ve cada plan

| Dato | basic | plus | full |
| --- | --- | --- | --- |
| Lista de turnos: servicio, estado, inicio local | sí | sí | sí |
| Notas internas | no | sí | sí |
| Conteo de realizados, cancelados e inasistencias | no | sí | sí |
| Tags | no | no | sí |
| CSV del padrón del tenant | no | no | sí |

El CSV lo genera el request. Columnas: `name`, `phone_e164`, `no_show_count`, `tags`, `created_at`. Solo clientes de ese `tenant_id`. Sin clientes de otros negocios.

## 7. Backup por tenant

Hay dos cosas distintas:

1. **Backup de negocio**, el de este spec: un archivo por tenant, para recuperar ese negocio sin tocar a los demás.
2. **Backup de desastre del disco de Postgres**, responsabilidad del host (snapshot del volumen `pgdata`). No reemplaza al backup por tenant y no se implementa dentro de la app en la v1.

### 7.1 Formato `turnoflow-tenant-backup` versión 1

JSON comprimido con gzip. Codificación UTF-8.

```json
{
  "format": "turnoflow-tenant-backup",
  "formatVersion": 1,
  "tenantId": "uuid",
  "takenAt": "2026-12-10T09:00:00.000Z",
  "schemaRevision": "id-de-migracion",
  "tables": {
    "tenants": [],
    "tenant_settings": []
  }
}
```

`tables` contiene exactamente las tablas de la sección 13 de `02`, cada una como array de filas. Cada fila de una tabla con `tenant_id` tiene que traer ese mismo `tenantId`. `password_hash` de los usuarios miembros va incluido. El archivo es un secreto.

Nombre en disco: `{BACKUP_DIR}/{tenantId}/{backupId}.json.gz`.  
Al terminar se calcula SHA-256 del gzip y se guarda en `backups.checksum_sha256`.

La lectura de las filas se hace en una transacción `REPEATABLE READ` para que el archivo sea un corte consistente. Esa transacción solo lee.

### 7.2 Semanal obligatorio

Cada hora el worker recorre tenants con `backup_weekly = true`, `status` distinto de `suspended` y de `restoring`. Si no hay un backup `completed` (manual o programado) con `finished_at` en los últimos 7 días, encola uno `scheduled`.

Corre de a un backup de negocio a la vez en toda la plataforma (`locked_by` en la fila `backups` que está `running`; si encuentra otra `running` con `started_at` de hace menos de 2 horas, no empieza otro). Un `running` con más de 2 horas pasa a `failed` y puede reintentarse.

La garantía es "al menos un backup exitoso cada 7 días", no "el lunes a una hora fija". Si el worker estuvo apagado, al volver se pone al día.

Retención: se conservan los últimos `BACKUP_RETENTION_COUNT` (default 8) backups `completed` por tenant. Al borrar un archivo viejo se borra la fila o se deja la fila y se pierde el archivo: se borra el archivo y la fila permanece con `status = completed` y `storage_path = null` solo si `backup_restore_history` es true (para que `full` vea que existió). Si el plan no guarda historial largo, se borran archivo y fila que sobren, excepto que nunca se borra el último `completed` que todavía tenga archivo.

### 7.3 Manual

`POST /api/v1/admin/backups` crea un backup `manual` si `backup_manual`. Misma tubería que el semanal. Un backup manual reciente cubre la obligación de los 7 días.

Descarga: `GET /api/v1/admin/backups/{id}/download` si `backup_download`, el backup está `completed` y el archivo existe. Respuesta `application/gzip` con el nombre `turnoflow-{slug}-{fecha}.json.gz`.

## 8. Restore

Siempre reemplaza **solo** los datos de ese tenant por los del archivo. No hace `DROP DATABASE`. No escribe filas de otro `tenant_id`.

Pasos:

1. Verificar gzip, `format`, `formatVersion = 1`, checksum SHA-256 y `schemaRevision` igual a la migración vigente de esta base. Si la revisión no coincide, el restore se rechaza: primero hay que migrar o restaurar en una base de la misma revisión. No hay migración implícita dentro del archivo.
2. Verificar que cada fila con `tenant_id` sea el tenant destino, y que `tables.tenants[0].id` sea ese tenant. Si aparece otro id → `failed` sin escribir.
3. Guardar `previous_tenant_status`. Poner `tenants.status = restoring`.
4. En una transacción, con `app.platform_role = super_admin` y `app.tenant_id` del destino: borrar filas actuales de ese tenant en orden inverso de FK (jobs, eventos, turnos, clientes, reglas, catálogo, staff, membresías; los `users` que son miembros se actualizan en sitio si el id coincide, no se borran usuarios que también fueran `super_admin`). Insertar las filas del archivo.
5. Devolver `tenants.status` al valor que traiga el archivo si es uno de los estados válidos, excepto que si el archivo dice `restoring` se usa `previous_tenant_status`.
6. Commit. `restore_jobs.status = completed`.
7. Si algo falla: rollback, `tenants.status` vuelve a `previous_tenant_status`, `restore_jobs.status = failed`.

Mientras `status = restoring`, la reserva y el panel de escritura responden `403 TENANT_UNAVAILABLE`.

Restore asistido (`basico` y `plus`, y también `full` si lo pide): lo ejecuta `super_admin`. Tiene que reescribir el `slug` del tenant en el request para confirmar.

Restore autoservicio (`full`): lo ejecuta un `admin` de ese tenant, con la misma confirmación de slug, sobre un backup de **su** tenant.

Ningún camino acepta un archivo cuyo `tenantId` no sea el del request.

## 9. Criterio de esta spec

1. Un test recorre la matriz semilla y comprueba que `basico` rechaza un atributo `plus`, un segundo staff bookable y una plantilla custom.
2. Un test de vigencia: a 14 días muestra el estado por vencer y sigue reservando; dentro de la gracia la reserva pública falla y el panel puede cancelar; pasada la gracia la reserva falla y los reminders `pending` quedan `cancelled`.
3. Un backup de un tenant restaurado en una base donde también existe otro tenant deja al otro tenant con los mismos turnos que antes, byte a byte en sus filas.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-20: Entitlements `browse_by_time`, `assisted_booking` y `branding`.
