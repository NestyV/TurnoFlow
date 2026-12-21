# 04 — Motor de notificaciones WhatsApp

Estado: **borrador Fase 0**, pendiente de revisión.  
Depende de: `02`, `03`, `05`  
Fecha: 2026-12-10

El dominio arma el mensaje y la fila de cola. Un adaptador `WhatsAppProvider` lo entrega. Cambiar de proveedor no cambia turnos, planes ni textos de negocio.

## 1. Qué se envía

En todos los planes, al confirmar un turno, se encola una confirmación inmediata con:

- servicio contratado (nombre fotografiado)
- quién atiende (`attendant_name`)
- fecha y hora de `service_starts_at` en la zona del tenant
- precio formateado con la moneda del turno

Los recordatorios salen antes de `service_starts_at`. La cancelación y la reprogramación generan un mensaje inmediato y rearman los recordatorios (spec `03`, secciones 7 y 8).

El turno ya está confirmado cuando el job se encola. Si el proveedor falla, el turno no se revierte. La pantalla de reserva muestra los mismos datos aunque el job siga en `pending` o pase a `failed`.

Un pedido `requested` de reserva asistida no encola confirmación ni recordatorios. Esos jobs nacen cuando admin o staff confirman el pedido y el turno pasa a `confirmed`.

## 2. Reglas por negocio

Tabla `notification_rules`. Semilla al crear el tenant (spec `02`, sección 12):

| kind | offset_minutes | Cuándo corre | Semilla |
| --- | --- | --- | --- |
| `confirmation` | `0` | Al confirmar, en la misma transacción | enabled |
| `reminder` | `-1440` | 24 h antes de `service_starts_at` | enabled |
| `reminder` | `-120` | 2 h antes | fila creada; enabled solo si `reminder_rules_max >= 2` |
| `cancellation` | `0` | Al cancelar | enabled |
| `reschedule` | `0` | Al reprogramar | enabled |
| `post_appointment` | `60` | 60 min después de `service_ends_at` | no se crea sola; solo si el plan tiene `whatsapp_post_appointment` |

`offset_minutes < 0` se mide desde `service_starts_at`.  
`offset_minutes > 0` se mide desde `service_ends_at`.  
`offset_minutes = 0` significa "ya", `next_attempt_at = now()`.

El negocio puede agregar, editar offset, habilitar o deshabilitar reglas dentro del tope del plan:

- cantidad de reglas `kind = reminder` con `enabled = true` ≤ `reminder_rules_max`
- `null` en ese tope significa sin límite (`full`)
- una regla `post_appointment` solo se guarda si `whatsapp_post_appointment` es true
- no se puede borrar la regla `confirmation`; sí se puede dejar un texto, no apagarla: la confirmación es obligatoria en los tres planes
- `cancellation` y `reschedule` se pueden deshabilitar

Si al bajar de plan quedan más recordatorios activos que el tope, se deshabilitan los de offset más lejano (el -1440 se conserva antes que uno de -2880) hasta entrar en el tope. No se borran filas.

`subscription_notice` no la edita el negocio. La encola el worker de licencias (spec `05`).

## 3. Plantillas y placeholders

El texto se renderiza en el servidor al crear el job y se guarda en `notification_jobs.body`. Los placeholders:

| Placeholder | Valor |
| --- | --- |
| `{{business_name}}` | `tenants.name` |
| `{{service_name}}` | foto del turno |
| `{{attendant_name}}` | foto del turno |
| `{{date}}` | fecha local `dd/MM/yyyy` |
| `{{time}}` | hora local `HH:mm` |
| `{{price}}` | monto con 2 decimales y código de moneda, por ejemplo `ARS 8000.00` |
| `{{manage_url}}` | `{APP_BASE_URL}/t/{slug}/cita/{token}` |
| `{{customer_name}}` | nombre del cliente |

No hay placeholders libres ni HTML. Un placeholder desconocido en un template que guarda el negocio se rechaza con `422 VALIDATION_ERROR`.

Texto estándar de plataforma para `confirmation` (lo usa el plan `basico` y es el default de los demás hasta que personalicen):

```text
{{business_name}}: tu turno quedó confirmado.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}
Para cancelar o cambiarlo: {{manage_url}}
```

La línea "Te atiende" usa esa frase fija en la plantilla estándar. El negocio con `whatsapp_templates_custom` puede reescribir el cuerpo, por ejemplo para decir "Box" o "Mesa". La etiqueta del panel (`attendant_label`) no sustituye sola la plantilla.

Recordatorio estándar:

```text
{{business_name}}: te recordamos tu turno.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}
Para cancelar o cambiarlo: {{manage_url}}
```

Cancelación y reprogramación estándar dicen en la primera línea "tu turno fue cancelado" o "tu turno fue reprogramado" y repiten servicio, quién atiende, fecha, hora y precio (los nuevos, si fue un cambio).

`basico` no edita plantillas: siempre el texto de plataforma. `plus` y `full` pueden guardar un `notification_templates` propio por `kind`. Si la regla no apunta a un template del tenant, se usa el de plataforma.

## 4. Cuándo se encola

Dentro de la misma transacción que confirma, cancela o reprograma:

1. Buscar reglas `enabled` del tenant que apliquen al evento.
2. Para cada una, calcular `dueAt`.
3. Si es un recordatorio o un post-turno y `dueAt` ya pasó, no se encola.
4. Insertar el job `pending` con `next_attempt_at = dueAt`, `max_attempts` copiado de `whatsapp_retry_max_attempts` del plan efectivo, `body` ya renderizado y `template_variables` con las mismas claves.
5. `dedupe_key`:

```text
{appointmentId}:{kind}:{offsetMinutes}:{scheduleGeneration}
```

Para avisos de licencia:

```text
sub:{subscriptionId}:{milestone}
```

`milestone` es `t14`, `t7`, `t1`, `t0` o `grace_started`.

La unicidad de `dedupe_key` hace que un retry de la transacción o un doble procesamiento no cree dos jobs del mismo evento. Si el insert choca con la clave, se sigue con el job que ya existe.

## 5. Estados del job

| Estado | Significado |
| --- | --- |
| `pending` | Esperando `next_attempt_at` |
| `sending` | Un worker lo tomó y todavía no registró el resultado |
| `sent` | El proveedor aceptó el mensaje y hay `provider_message_id` |
| `failed` | Error permanente, o se agotaron los intentos |
| `cancelled` | El turno se canceló o se reprogramó y este recordatorio ya no corresponde |

Transiciones válidas:

```text
pending → sending → sent
pending → sending → pending   (error transitorio, quedan intentos)
pending → sending → failed    (error permanente, o intentos agotados)
pending → cancelled
sending → pending             (lock vencido y no hay provider_message_id)
sending → sent                (lock vencido pero el id del proveedor ya se había guardado)
```

No se pasa de `sent`, `failed` o `cancelled` a `pending`.

## 6. Toma del job

Cada ciclo, el worker hace, en una transacción corta, con `app.tenant_id` todavía sin fijar y por eso esta búsqueda corre como `super_admin` de sistema (`app.platform_role = super_admin` solo para elegir el id; al procesar se vuelve a abrir transacción con el `tenant_id` del job):

```sql
UPDATE notification_jobs j
SET status = 'sending',
    locked_at = now(),
    locked_by = $worker,
    updated_at = now()
WHERE j.id = (
  SELECT id
  FROM notification_jobs
  WHERE (
      status = 'pending'
      AND next_attempt_at <= now()
    )
    OR (
      status = 'sending'
      AND locked_at < now() - interval '5 minutes'
    )
  ORDER BY next_attempt_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
RETURNING *;
```

Esa sentencia necesita ver todas las filas, así que el worker de despacho usa `app.platform_role = super_admin` únicamente en la transacción que reclama. La transacción siguiente, la que marca `sent` o reprograma el intento, setea `app.tenant_id` del job y no el rol de plataforma.

Lock vencido a los 5 minutos: si no hay `provider_message_id`, el job vuelve a poder tomarse. Puede existir un envío duplicado si el proceso murió después de que el proveedor aceptara y antes de guardar el id. Es entrega **al menos una vez**. El `dedupe_key` evita dos jobs; no convierte el HTTP del proveedor en exactamente una vez.

Antes de enviar, el worker relee el turno. Si el turno ya no está `confirmed` y el kind es `reminder` o `post_appointment`, marca el job `cancelled` y no envía.

## 7. Reintentos

`attempt_count` suma 1 al empezar cada envío.

Backoff entre intentos, en minutos, según el número de intento que acaba de fallar (1-based):

```text
1 → 1 minuto
2 → 5
3 → 15
4 → 60
5 → 180
6 → 180
7 → 180
```

`next_attempt_at = now() + backoff`. Si `attempt_count >= max_attempts`, el estado pasa a `failed`.

Default de `whatsapp_retry_max_attempts`: `5` en `basico` y `plus`, `8` en `full`. El número es dato del plan, editable por `super_admin`.

Clases de error:

| Clase | Ejemplos | Qué hace |
| --- | --- | --- |
| `permanent` | teléfono imposible, plantilla inexistente, destinatario rechazado por el proveedor | `failed` inmediato, sin más intentos |
| `transient` | timeout, red, HTTP 429, HTTP 5xx | reintento con el backoff |

`last_error` guarda un mensaje corto, sin el token del proveedor y sin el cuerpo completo si el proveedor lo hizo eco. `last_error_class` guarda `transient` o `permanent`.

`full` muestra en el panel la clase, el intento y el último error. `plus` muestra estado y último error. `basico` muestra un contador de confirmaciones y recordatorios fallidos de los últimos 7 días, sin el texto crudo del proveedor.

## 8. Adaptador

Contrato único. El dominio no importa un SDK de Meta.

```ts
type SendInput = {
  toE164: string
  body: string
  variables: {
    business_name: string
    service_name: string
    attendant_name: string
    date: string
    time: string
    price: string
    manage_url: string
    customer_name: string
  }
  kind: "confirmation" | "reminder" | "cancellation" | "reschedule" | "post_appointment" | "subscription_notice" | "customer_history_link"
  idempotencyKey: string
}

type SendResult = { providerMessageId: string }

interface WhatsAppProvider {
  readonly name: "log" | "meta_cloud"
  send(input: SendInput): Promise<SendResult>
}
```

Errores del adaptador: excepciones propias `PermanentWhatsAppError` y `TransientWhatsAppError`. Cualquier otra excepción se trata como transitoria.

### 8.1 Proveedor `log`

Default de desarrollo (`WHATSAPP_PROVIDER=log`). No llama a la red. Escribe el `body` en el log estructurado (`msg = whatsapp_log`) y devuelve `providerMessageId = "log_" + jobId`. Sirve para probar el flujo completo en local.

### 8.2 Proveedor `meta_cloud`

Los recordatorios y las confirmaciones los inicia el negocio. Fuera de la ventana de 24 horas de Meta no se puede mandar texto libre de sesión: hay que usar una plantilla aprobada. Por eso este adaptador **envía plantillas**, no el `body` libre.

- Endpoint: `POST https://graph.facebook.com/{META_GRAPH_VERSION}/{META_WHATSAPP_PHONE_NUMBER_ID}/messages`
- Header `Authorization: Bearer {META_WHATSAPP_TOKEN}`
- Cuerpo de mensaje de plantilla, con `messaging_product = whatsapp`, `to` en E.164 sin el `+`, `type = template`
- El nombre de la plantilla sale de la env var del `kind` (`META_TEMPLATE_CONFIRMATION`, etc.)
- Idioma: `META_WHATSAPP_TEMPLATE_LANGUAGE` (default `es_AR`)
- Los parámetros del body de la plantilla van en este orden fijo: `business_name`, `service_name`, `attendant_name`, `date`, `time`, `price`, `manage_url`
- `customer_name` no va a la plantilla estándar. Si una plantilla futura lo necesita, se actualiza esta lista antes de cambiar el adaptador
- `providerMessageId` es el `messages[0].id` de la respuesta
- HTTP 400 por plantilla o destinatario inválido → permanente
- HTTP 429 y 5xx → transitorio
- El `body` renderizado igual se guarda en el job para auditoría y para el proveedor `log`; Meta no lo usa como texto libre

`subscription_notice` usa la plantilla `META_TEMPLATE_REMINDER` solo si no hay una plantilla específica. En la v1 el aviso de licencia usa el mismo mecanismo de variables, con `service_name` = nombre del plan, `attendant_name` = `-`, `date` = fecha de fin de licencia, `time` = `-`, `price` = `-`, `manage_url` = `{APP_BASE_URL}/ingresar`. Se documenta así para no agregar otra plantilla obligatoria el primer día. Si Sebastian carga una plantilla distinta, se agrega `META_TEMPLATE_SUBSCRIPTION` a `01` y el adaptador la prefiere.

La v1 no implementa webhook de mensajes entrantes.

Costo: Meta factura conversaciones. Eso no es una dependencia de software de pago. El local no lo necesita porque corre con `log`.

Proveedores no oficiales (bibliotecas que emulan el cliente de WhatsApp) no son un adaptador de la v1.

## 9. Token del enlace de gestión

El `manage_url` lleva un token HMAC-SHA256:

```text
base64url(json) + "." + base64url(hmac)
```

JSON: `{ "appointmentId", "tenantId", "exp" }`.  
`exp` = `service_ends_at + 30 días`, en segundos unix.  
Clave: `APPOINTMENT_TOKEN_SECRET`.

El enlace de historial es otro token, clave `CUSTOMER_LINK_SECRET`, JSON `{ "customerId", "tenantId", "exp" }`, `exp = now + 24 h`, de un solo canje: al usarse se guarda el hash en `audit_log` y un segundo canje dentro de la misma hora sigue siendo válido (para refrescar la página), pasado ese uso el token sigue válido hasta `exp` porque es un enlace de lectura. No se invalida al primer GET: el cliente abre el link, vuelve atrás y lo abre de nuevo. La protección es la expiración de 24 h y el envío solo al teléfono del cliente.

`POST /api/v1/public/tenants/{slug}/customer-link` con `{ "phone": "..." }` siempre responde `202` con el mismo mensaje genérico ("Si hay turnos con ese teléfono, te enviamos un WhatsApp"), exista o no el cliente. Si existe, encola un job `kind = customer_history_link`, `appointment_id` null, `dedupe_key = customerlink:{customerId}:{yyyy-mm-dd}` (como máximo uno por día). El `body` contiene el enlace de historial. El worker no exige un turno `confirmed` cuando el kind es `customer_history_link`.

## 10. Criterio de esta spec

Tests del worker con proveedor `log`:

1. Confirmar un turno crea un job `confirmation` y un job `reminder` a -1440, ambos `pending`, en la misma transacción. Si el insert del turno se revierte, no quedan jobs.
2. Un fallo transitorio deja el job `pending` con `next_attempt_at` según la tabla de backoff y `attempt_count` incrementado.
3. Un fallo permanente deja `failed` en el primer intento.
4. Al agotar `max_attempts` el job queda `failed`.
5. Reprogramar cancela el reminder de la generación vieja y crea uno nuevo con otra `dedupe_key`. Repetir el encolado no duplica.
6. Dos workers concurrentes no envían el mismo job dos veces (un solo `sent`), salvo el caso explícito de lock vencido.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-20: Un pedido `requested` no encola WhatsApp hasta que se confirma.
