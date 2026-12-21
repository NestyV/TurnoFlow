# 03 — Motor de disponibilidad y duración

Estado: **Fase 6 aceptada** el 2026-12-20. El motor vive en `packages/domain`.  
Depende de: `02`, `05`  
Fecha: 2026-12-10

El motor vive en `packages/domain`. La web y el worker lo llaman. La duración y el precio se calculan siempre en el servidor en el momento de listar horarios y otra vez dentro de la transacción que confirma el turno. El valor que manda es el de la transacción.

Los minutos de la sección 10 son fixtures. Un lavadero puede cambiar el delta de SUV o el de motor cuando quiera. El listado y la confirmación usan el catálogo vigente y proponen el horario con esa duración. El admin también edita feriados, sábados, domingos y el horario de cada día.

Un fallo de WhatsApp no deshace el turno. El turno queda `confirmed` y el job de confirmación queda `pending`.

## 1. Entradas

Para listar disponibilidad o confirmar:

| Campo | Origen | Regla |
| --- | --- | --- |
| `serviceId` | cliente | Tiene que estar activo y ser del tenant |
| `attributes` | cliente | Objeto plano string → string, boolean o número. El servidor valida contra `service_attributes` |
| `staffId` | cliente | UUID, u omitido si elige cualquiera |
| `resourceId` | cliente | Igual |
| `date` | cliente | `YYYY-MM-DD` en la zona del tenant. Solo en el listado |
| `start` | cliente | Instante ISO. Solo al confirmar o reprogramar |
| `customerName`, `customerPhone` | cliente | Solo al confirmar |

Si el plan no habilita el `tier` de un atributo, ese atributo no sale en el catálogo y un request que lo envíe responde `422 VALIDATION_ERROR`.

## 2. Duración y precio

Sea `plan.duration_mode` uno de `simple`, `params`, `advanced`.

1. `minutes = service.base_duration_minutes`.
2. `price = service.base_price_minor`.
3. Validar atributos:
   - clave desconocida → error
   - atributo `required` ausente → error
   - `enum`: el valor tiene que existir en `service_attribute_options`
   - `boolean`: solo `true` o `false`
   - `integer`: dentro de `min_int` y `max_int`
   - `tier = basic` solo entra siempre; `plus` entra si el modo es `params` o `advanced`; `full` entra solo si el modo es `advanced`
4. Por cada opción elegida (enum, o booleano en `true` con fila de opción):
   - en modo `simple` solo se aplican deltas de atributos `tier = basic`
   - en `params` y `advanced` se aplican los deltas de los atributos permitidos
   - `minutes += duration_delta_minutes`
   - `price += price_delta_minor`
5. Si el modo es `advanced`, recorrer `service_duration_rules` por `priority` ascendente y luego `id`:
   - si la condición cumple y `effect = add_minutes`: `minutes += minutes de la regla`
   - si cumple y `effect = set_minutes`: `minutes = minutes de la regla`
6. Si `minutes < 5` o `minutes > 720` → `422 DURATION_INVALID`.
7. Si `price < 0` → `422 PRICE_INVALID`. Precio `0` es válido.
8. Buffers: si el plan tiene `buffers = false`, se usan `0` aunque el servicio tenga otro número guardado. Si `buffers = true`, se usan `buffer_before_minutes` y `buffer_after_minutes` del servicio (cada uno `>= 0` y `<= 180`).

Intervalos, siendo `serviceStart` el inicio que eligió el cliente:

```text
busyStart    = serviceStart - bufferBefore
serviceEnd   = serviceStart + minutes
busyEnd      = serviceEnd + bufferAfter
```

`[busyStart, busyEnd)` es lo que se bloquea (`starts_at`, `ends_at`).  
`[serviceStart, serviceEnd)` es lo que se muestra y se manda por WhatsApp (`service_starts_at`, `service_ends_at`).

El buffer previo y el posterior tienen que caer dentro de la jornada de quien atiende. No se puede "usar" el rato anterior a la apertura para el buffer.

### 2.1 Condición de una regla

JSON con una sola forma en la v1:

```json
{ "all": [ { "attr": "vehicle_type", "eq": "suv" }, { "attr": "engine_wash", "eq": true } ] }
```

Cada cláusula compara igualdad contra el atributo ya validado. Si falta el atributo, la cláusula no cumple. No hay `or`, ni rangos, ni expresiones libres en la v1. Un rango de comensales se modela con reglas `eq` concretas o con el delta del propio atributo entero (sección 2.2).

### 2.2 Atributo entero

Un atributo `integer` no tiene opciones. En modo `params` o `advanced` puede declarar en el catálogo, vía filas de `service_attribute_options` con `value` numérico, los puntos que cambian duración (por ejemplo `value = "5"` significa "si party_size >= este valor, usar este delta" **no** es el caso).

Para no inventar un segundo lenguaje, el entero funciona así:

- El valor elegido se valida contra min/max.
- El delta sale de la opción cuyo `value` es exactamente el número, si existe.
- Si no existe una opción exacta, el delta de ese atributo es 0.
- Las reglas `advanced` pueden igualar `eq` contra ese número.

Una mesa de restaurante no alarga la duración por comensal en la v1 salvo que el negocio cargue opciones exactas o reglas. El uso principal de `party_size` es filtrar `resources.seats`.

## 3. Quién atiende

Según `service.assignment_mode`:

| Modo | Obligatorio |
| --- | --- |
| `staff` | un `staffId`, o cualquiera si `allow_any` |
| `resource` | un `resourceId`, o cualquiera si `allow_any` |
| `staff_and_resource` | ambos, cada uno concreto o cualquiera |

"Cualquiera" solo está disponible si `allow_any` es true y `tenant_settings.allow_customer_pick_attendant` es true. Si el plan tiene `staff_limit = 1` y hay un solo staff reservable, la UI no muestra un selector: usa ese staff. La API igual acepta el UUID o el modo cualquiera, y el resultado es ese único staff.

Nombre que se guarda en `attendant_name` y se envía por WhatsApp:

- solo staff: `staff.display_name`
- solo recurso: `resource.name`
- ambos: `"{staff.display_name} · {resource.name}"`

La etiqueta de pantalla sale de `tenant_settings.attendant_label` ("Te atiende", "Box", "Mesa", "Profesional", "Puesto").

### 3.1 A quién se puede asignar

Un candidato staff entra si `bookable = true` y, para el modo cualquiera, `accepts_any = true`. Igual el recurso. Tiene que pertenecer al tenant.

Si el recurso tiene `seats` y el request trae `party_size`, el recurso entra solo si `party_size <= seats`. Sin `seats`, `party_size` no filtra recursos.

### 3.2 Orden de elección automática

Entre los candidatos libres para ese intervalo exacto:

1. Menos minutos ya confirmados ese día local (`service` overlap con el día, status `confirmed`).
2. `sort_order` ascendente.
3. `id` ascendente.

Se elige el primero que siga libre **después** de tomar el lock.

## 4. Jornada del día

Para un dueño (tenant, staff o recurso) y una `local_date`:

1. Si hay `schedule_exceptions` de ese dueño en esa fecha, manda la excepción: `closed` → sin jornada; `custom_hours` → ese único tramo.
2. Si no, si el dueño tiene filas en `schedules`, se usa la fila de ese `weekday`.
3. Si no tiene filas y el dueño no es el tenant, se hereda el horario del tenant (pasos 1 y 2 aplicados al tenant).
4. Se restan `breaks`.

La jornada es una lista de intervalos locales `[start, end)`. Esos intervalos se convierten a `timestamptz` con la zona del tenant. Los días sin fila no tienen jornada: no hay slots.

No hay horarios que crucen medianoche en la v1 (`end_local > start_local` está en el check).

## 5. Generar slots

Para el día pedido, el paso es `service.slot_step_minutes` o, si es null, `tenant_settings.slot_step_minutes`.

Los inicios candidatos son la grilla local: desde el inicio de cada tramo, cada `paso` minutos, mientras `serviceEnd` siga dentro del tramo. El buffer previo y el posterior también tienen que caer dentro de algún tramo de la misma jornada (el mismo tramo, no "cosiendo" dos tramos separados por un break).

Se descarta un candidato si:

- `serviceStart` ya pasó, o es anterior a `now + min_lead_minutes`
- la fecha está a más de `max_advance_days`
- el intervalo ocupado `[busyStart, busyEnd)` se solapa con un turno `confirmed` del staff o no entra en la `capacity` del recurso
- el staff o el recurso no tienen jornada ese día

Para "cualquiera", el slot se muestra si **al menos un** candidato completo (la pareja, si el modo pide staff y recurso) está libre. La respuesta no promete quién será. La asignación definitiva ocurre al confirmar.

Si el plan tiene `browse_by_time` y el request manda `start` (instante ISO) en lugar de pedir solo la grilla del día, la respuesta lista los profesionales y recursos libres en ese inicio, con la misma duración calculada. Básico no ofrece esa consulta: el cliente elige primero quién atiende, o usa el único candidato del plan.

En reserva asistida el listado de horarios sigue disponible como preferencia. El `POST` público crea `requested` y no exige que el horario siga libre al confirmar el pedido. El bloqueo ocurre cuando admin o staff confirman y asignan.

Respuesta de `GET .../availability`:

```json
{
  "durationMinutes": 65,
  "priceMinor": 1000000,
  "currency": "ARS",
  "attendantLabel": "Box",
  "slots": [
    { "start": "2026-12-11T19:00:00.000Z", "label": "16:00" }
  ]
}
```

`label` es la hora de `serviceStart` en la zona del tenant, `HH:mm`, 24 horas. `start` es el instante UTC de `serviceStart`.

El listado no toma locks. Puede quedar viejo si otro cliente confirma en el medio. Confirmar es la operación que decide.

## 6. Confirmar, en una transacción

Aislamiento: `READ COMMITTED`. La corrección sale de los locks y del exclusion constraint, no de `SERIALIZABLE`.

Orden, para evitar deadlocks:

1. Abrir transacción y setear `app.tenant_id` local a la transacción.
2. Verificar tenant `active`, licencia que permite reserva nueva (no gracia, no vencida, no suspendida, `public_booking_enabled`, entitlement `public_booking`).
3. Recalcular duración y precio.
4. Resolver candidatos.
5. Si el cliente eligió ids concretos, tomar lock solo de esos ids. Si eligió cualquiera, ordenar candidatos con la sección 3.2 y probar de a uno.
6. Locks, siempre en este orden y por `id` ascendente cuando hay varios:
   1. filas de `staff_profiles` `FOR UPDATE`
   2. filas de `resources` `FOR UPDATE`
7. Con el lock tomado, volver a leer solapamientos y capacidad. Si ese candidato ya no sirve y el modo es cualquiera, soltar la intención (el lock se suelta al terminar la transacción; por eso se prueban candidatos dentro de la misma transacción, lockeando solo el que se está probando, en orden de `id` global si staff y recurso se lockean juntos).
8. Si ninguno sirve → `409 SLOT_TAKEN` y rollback.
9. Insertar o reutilizar `customers` por `(tenant_id, phone_e164)`. Si `public_blocked` y la acción de no-show del plan es `block_public` y el origen es `public_link` → `403 CUSTOMER_BLOCKED`.
10. Insertar `appointments` en `confirmed` con las fotos de nombre, precio, atributos y buffers.
11. Insertar `idempotency_keys` si vino key.
12. Insertar `appointment_events` `created`.
13. Insertar los `notification_jobs` que correspondan (spec `04`) en la misma transacción.
14. Commit.

Si el exclusion constraint o el trigger disparan, se hace rollback y se responde `409 SLOT_TAKEN`.

Carrera de "cualquiera": la transacción lockea al candidato elegido, revalida y, si perdió la carrera, pasa al siguiente candidato **dentro de la misma transacción** solo después de haber lockeado en orden de `id`. Implementación obligatoria para no invertir el orden de locks:

- Calcular la lista ordenada por preferencia.
- Recorrerla.
- Antes de lockear al elegido, lockear por `id` ascendente únicamente ese staff y/o ese recurso (como mucho una fila de cada tipo). No se lockean dos staff en la misma transacción en la v1: se prueba uno, y si no sirve se hace rollback y el caller reintenta el siguiente en una transacción nueva, hasta agotar candidatos. Así nunca hay dos locks de staff ni un orden cruzado.

Ese retry externo está acotado a la cantidad de candidatos (el plan `plus` tiene tope 5; `full` recorre solo los que están de jornada ese día, con un máximo de 30 intentos y después `409 SLOT_TAKEN`).

### 6.1 Idempotencia

`POST` público de alta exige header `Idempotency-Key` de 8 a 80 caracteres `[A-Za-z0-9_-]`.

- Misma key y mismo `request_hash`: se devuelve el turno ya creado, `200`, sin segundo insert y sin segundo WhatsApp.
- Misma key y otro hash: `409 IDEMPOTENCY_CONFLICT`.
- Sin header: `400 VALIDATION_ERROR`.

El alta hecha por `admin` o `staff` también acepta la key. Si no viene, el panel igual genera una en el cliente por cada intento de envío.

## 7. Cancelar

En una transacción:

1. Lock del turno `FOR UPDATE`, del mismo tenant.
2. Si no está `confirmed` → `409 APPOINTMENT_NOT_ACTIVE`.
3. Si el actor es `customer` y `now > service_starts_at - cancel_min_lead_minutes` → `422 CANCEL_WINDOW_CLOSED`. `admin` y `staff` cancelan igual fuera de ventana. `super_admin` en sesión de soporte también.
4. Pasar a `cancelled`, completar `cancelled_at` y `cancelled_by`.
5. Evento `cancelled`.
6. Marcar `cancelled` los jobs `pending` o `sending` de recordatorio y de post-turno de ese appointment. No se toca un job ya `sent`.
7. Encolar el job `cancellation` (offset 0) si la regla está enabled.
8. Commit. El rango deja de bloquear porque el exclusion y el trigger solo miran `confirmed`.

## 8. Reprogramar

En una transacción, con el mismo lock del turno y después los locks del nuevo staff/recurso (turno primero por `appointments.id`, luego staff, luego recurso; si ese orden pudiera cruzarse con un alta, el alta no lockea appointments ajenos, así que el único cruce es dos reprogramaciones. Dos reprogramaciones lockean primero su propio turno, que son filas distintas. Luego lockean staff por id. Orden válido).

1. El turno está `confirmed`.
2. Ventana: el cliente solo reprograma si `now <= service_starts_at - reschedule_min_lead_minutes`. Staff y admin, siempre, mientras el nuevo horario sea futuro y cumpla `min_lead_minutes` salvo que el actor sea admin (el admin puede agendar más cerca, incluso con lead 0, pero no en el pasado).
3. Recalcular duración. Si cambian atributos, recalcular precio. Si solo cambia la hora o quién atiende, el `price_minor` se mantiene.
4. Validar el nuevo intervalo con los locks.
5. Actualizar la misma fila: tiempos, staff, recurso, fotos de nombres si cambiaron, `schedule_generation = schedule_generation + 1`.
6. Cancelar jobs `pending` de `reminder` y `post_appointment` de la generación anterior.
7. Encolar recordatorios de la nueva generación y un job `reschedule` inmediato.
8. Evento `rescheduled` con el intervalo anterior y el nuevo en el payload.
9. Commit.

No se borra la fila. El historial conserva el mismo `appointment.id`.

## 9. Completar y no-show

Solo `admin` y `staff`.

- `complete`: de `confirmed` a `completed`. No borra historial. Libera el bloqueo (deja de estar `confirmed`).
- `no_show`: de `confirmed` a `no_show`, `customers.no_show_count = no_show_count + 1`. Si el plan tiene `noshow_policies` y `noshow_action = block_public` y el conteo llega a `noshow_threshold`, `public_blocked = true`.

Si el plan no tiene `noshow_policies`, el conteo igual se incrementa y `public_blocked` no se enciende solo. El admin con plan `full` puede apagar `public_blocked` y poner el conteo en 0.

## 10. Ejemplos que la implementación tiene que reproducir

Zona del tenant: `America/Argentina/Buenos_Aires`. Paso de 15 minutos. Jornada 09:00–18:00 sin breaks. `min_lead_minutes = 0` en los ejemplos de grilla (los tests fijan el reloj).

### 10.1 Barbería, modo `simple`

Corte, base 30 min, sin atributos, un staff, turno ya `confirmed` 09:00–09:30.

Slots de ese staff ese día empiezan en 09:30, 09:45, 10:00… El de las 09:00 no está. Un segundo `POST` concurrente sobre 09:30 produce un solo `confirmed` y un `409 SLOT_TAKEN`.

### 10.2 Lavadero, modo `params`

Base 30 min, precio base `800000` (ARS 8000.00).

| Opción | Delta minutos | Delta precio |
| --- | --- | --- |
| `vehicle_type=sedan` | 0 | 0 |
| `vehicle_type=suv` | 15 | 200000 |
| `vehicle_type=pickup` | 20 | 250000 |
| `engine_wash=true` | 20 | 300000 |

`suv` + motor → 65 min y precio `1300000`. Un inicio 17:00 no sale en la grilla: 17:00 + 65 min = 18:05, fuera de la jornada. El inicio 16:00 sí: termina 17:05.

### 10.3 Lavadero, modo `advanced`, buffers

Además del ejemplo anterior, buffer posterior de 10 min en el servicio, plan con buffers. `pickup` sin motor: servicio 50 min. `busyEnd = serviceEnd + 10`. Un inicio 17:00 no entra (17:50 de servicio + 10 de buffer = 18:00 exacto sería válido porque `busyEnd` es exclusivo y la jornada termina a las 18:00; 17:00 + 50 + 10 = 18:00, así que **sí entra**). Un inicio 17:15 no entra (17:15 + 50 + 10 = 18:15).

Regla advanced de ejemplo, priority 10: si `vehicle_type = pickup` y `engine_wash = true`, `set_minutes = 80`. Esa regla corre después de los deltas y deja la duración en 80, no en 30+20+20.

### 10.4 Restaurante

Recurso Mesa 4 con `capacity = 1`, `seats = 4`. Servicio 90 min. `party_size = 5` no ofrece esa mesa. `party_size = 4` la ofrece si no hay un `confirmed` solapado. Una segunda reserva solapada sobre la misma mesa da `SLOT_TAKEN`.

### 10.5 Capacidad 3

Recurso con `capacity = 3`. Tres `confirmed` solapados son válidos. El cuarto, con el lock de la fila y el trigger, da `SLOT_TAKEN`.

### 10.6 Cancelar libera

Cancelar el turno de las 09:00 del ejemplo 10.1 hace que un listado posterior vuelva a mostrar 09:00.

### 10.7 Reprogramar mueve el bloqueo

Mover 09:30 → 11:00 deja libre 09:30 y ocupado 11:00. Los jobs de recordatorio de la generación anterior quedan `cancelled`. Existen jobs nuevos con `schedule_generation` incrementada. Hay un job `reschedule`.

## 11. Criterio de esta spec

Hay tests de dominio, sin UI, que cubren los siete ejemplos de la sección 10, incluyendo un test concurrente real contra PostgreSQL para 10.1 y 10.5.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-20: Fase 6 aceptada. Los siete ejemplos de la sección 10, con PostgreSQL real en 10.1 y 10.5.
- 2026-12-20: Duraciones editables, consulta por horario en Plus/Full y pedidos `requested` que no bloquean agenda.
