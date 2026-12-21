# 00 — Visión y alcance

Estado: **Fase 0 confirmada** el 2026-12-10, con D11 (PgBouncer) pedida en esa misma revisión.  
Proyecto: **TurnoFlow**  
Ruta: `/home/ryzenpc/projects/TurnoFlow`  
Fecha: 2026-12-10

Este archivo es el contrato de producto. Los identificadores técnicos (tablas, roles, claves de plan, rutas) se escriben en inglés. Los textos que ve el usuario final van en español (`es-AR`).

Si una decisión de este documento cambia, se actualiza este archivo antes de modificar código.

## 1. Qué es TurnoFlow

TurnoFlow es una aplicación web SaaS multi-tenant de turnos y reservas. Una sola base de código atiende a muchos negocios. Cada negocio es un **tenant**. Toda la información operativa de un negocio lleva `tenant_id` y no puede leerse ni escribirse desde otro tenant.

El producto sirve a cualquier negocio que reserve tiempo y/o un recurso: lavaderos de autos, clínicas, laboratorios, barberías, restaurantes y otros rubros. El rubro no crea un motor distinto. Elige una plantilla inicial de servicios, atributos y etiquetas. Después el negocio edita esos datos. Las reglas de duración, solapamiento, licencia y WhatsApp son las mismas para todos.

El cliente entra casi siempre desde un enlace en la bio de Instagram o en el WhatsApp del negocio, en el navegador del celular, sin instalar nada.

## 2. Roles

Hay cuatro roles. No se agregan roles nuevos sin actualizar este archivo y `06-seguridad-y-conectividad.md`.

| Rol | Quién es | Dónde entra | Alcance |
| --- | --- | --- | --- |
| `super_admin` | Operador de la plataforma (Sebastian) | `/plataforma` | Todos los tenants. Alta asistida, licencias, restores asistidos, auditoría. |
| `admin` | Dueño o encargado del negocio | `/ingresar` y `/panel` | Un tenant. Configura lo que el plan habilita. |
| `staff` | Profesional u operador | `/ingresar` y `/panel` | Un tenant. Agenda y turnos. No configura plan, backups ni reglas de WhatsApp. |
| `customer` | Cliente final de ese negocio | `/t/{slug}` y el enlace firmado del turno | Solo sus turnos de ese tenant. En la v1 no tiene contraseña. |

Un mismo humano puede ser `admin` de un negocio y `customer` de otro. La membresía (`admin` o `staff`) siempre está atada a un `tenant_id`. `super_admin` no es miembro de un negocio: es un usuario de plataforma.

`customer` en la v1 es un perfil por tenant (`customers`, único por `tenant_id` + teléfono E.164) más un token firmado. No hay usuario con contraseña para el cliente final en la v1.

## 3. Portales

| Portal | Ruta | Quién |
| --- | --- | --- |
| Reserva pública | `/t/{slug}` | Cualquiera con el enlace |
| Gestión de un turno | `/t/{slug}/cita/{token}` | Quien tenga el enlace firmado del turno |
| Ingreso del negocio | `/ingresar` | `admin` y `staff` |
| Panel del negocio | `/panel` | `admin` y `staff` |
| Alta autoservicio | `/alta` | Dueño que se registra solo |
| Plataforma | `/plataforma` | `super_admin` |

El enlace que el negocio publica en Instagram y WhatsApp es:

```text
{APP_BASE_URL}/t/{slug}
```

Ese enlace abre la reserva. No pide cuenta. Muestra servicios, parámetros, quién atiende (si el plan y el negocio lo permiten), horarios reales y el precio calculado. Al confirmar, el turno queda grabado aunque el WhatsApp de confirmación falle. La pantalla siempre muestra servicio, quién atiende, fecha, hora y precio. El mensaje de WhatsApp repite esos mismos datos.

El enlace para cancelar o reprogramar viaja en el WhatsApp y apunta a `/t/{slug}/cita/{token}`.

## 4. Flujos de acceso

### 4.1 Cliente desde Instagram o WhatsApp

1. Abre `{APP_BASE_URL}/t/{slug}` en el navegador interno de Instagram o WhatsApp, o en el navegador del teléfono.
2. Ve el nombre del negocio y los servicios activos que el plan permite mostrar.
3. Elige servicio y atributos (tipo de vehículo, extra, comensales, tipo de estudio, según el servicio).
4. Elige quién atiende, o "Cualquiera disponible", si el servicio lo permite.
5. Elige un horario devuelto por el motor de disponibilidad.
6. Deja nombre y teléfono. El teléfono se normaliza a E.164.
7. Confirma. El servidor recalcula duración y precio, bloquea el rango en la misma transacción y deja el turno en `confirmed`.
8. Ve la pantalla de confirmación y recibe el WhatsApp cuando el proveedor lo entrega.
9. Desde el enlace del mensaje puede cancelar o reprogramar dentro de la ventana configurada. Eso libera el rango anterior y bloquea el nuevo.

Historial del cliente: en la v1 se consulta con un enlace de un solo uso enviado por WhatsApp al teléfono del cliente (válido 24 horas), o lo ve el negocio desde el panel. No hay login de cliente.

### 4.2 Alta autoservicio

Pensada para un dueño que puede completar un formulario corto.

1. Entra a `/alta`.
2. Indica nombre del negocio, rubro, WhatsApp del negocio, zona horaria, su nombre, email y contraseña.
3. El sistema crea el tenant en `pending_activation`, el usuario `admin`, la configuración por defecto y las reglas de notificación semilla.
4. La reserva pública permanece apagada hasta que `super_admin` asigne un plan y un plazo de licencia.
5. `super_admin` activa la licencia (`basico`, `plus` o `full`; 6 meses, 1 año u otro plazo). A partir de ahí el negocio configura servicios y horarios, o parte de una plantilla de rubro.

No hay cobro en línea en la v1. La licencia la otorga `super_admin`.

### 4.3 Alta asistida

Pensada para un dueño que escribe por WhatsApp o Instagram y no quiere configurar la herramienta.

1. El dueño le pasa a Sebastian: nombre del negocio, rubro, WhatsApp del negocio y, si los tiene, servicios, horarios y quién atiende.
2. `super_admin` crea el tenant desde `/plataforma`, con plan y vigencia ya asignados.
3. Carga servicios, horarios, staff o recursos y reglas de WhatsApp usando una **sesión de soporte** auditada sobre ese tenant.
4. Le envía al dueño dos enlaces: el de reserva pública (`/t/{slug}`) y el de ingreso al panel.
5. La sesión de soporte queda en `audit_log` (quién, cuándo, qué cambió, motivo). Dura como máximo 2 horas.

## 5. Planes y licencias (resumen)

Hay tres planes de producto: `basico`, `plus` y `full`. Los límites son datos configurables (`plan_definitions` y overrides por tenant), no ramas de código copiadas por pantalla. La matriz borrador, los estados de la licencia y los backups están en `05-planes-licencias-y-backups.md`.

Cada licencia tiene fecha de inicio, fecha de fin y un plazo (`6 meses`, `1 año` u otro definido por `super_admin`). El comportamiento ante "por vencer", gracia y vencida está fijado en ese mismo archivo.

## 6. Qué tiene que poder hacer el producto

1. Reservar desde el celular con bloqueo inmediato del horario, sin doble reserva concurrente.
2. Calcular la duración y el precio en el servidor según servicio y atributos. El cliente no impone la duración.
3. Elegir quién atiende, dejar que el sistema asigne uno disponible, o pedir un turno para que el negocio asigne después, según la modalidad.
4. Cancelar y reprogramar, liberando el rango viejo y bloqueando el nuevo, y recalculando los WhatsApp pendientes.
5. Guardar historial del cliente dentro del tenant, con la profundidad que permita el plan.
6. Confirmar por WhatsApp al reservar: servicio, quién atiende, fecha, hora y precio.
7. Recordatorios por defecto a las 24 horas y, desde `plus`, también a las 2 horas. El negocio puede ajustar las reglas dentro del tope de su plan.
8. Reintentar envíos fallidos sin duplicar el trabajo de la cola.
9. Backup automático al menos una vez por semana por negocio, más restore del tenant sin tocar a los demás.
10. Separar la experiencia del cliente y la del negocio, y permitir alta asistida.

## 7. Fuera de alcance de la v1

Estas cosas no se diseñan como si ya existieran. Si más adelante entran, se escribe primero el spec.

- Cobro en línea, facturación electrónica y pasarela de pago.
- Aplicaciones nativas iOS/Android.
- Dominio propio por negocio.
- Varios idiomas de interfaz. La v1 está en español (`es-AR`).
- Correo transaccional y servidor SMTP.
- WhatsApp entrante (bot que conversa). La v1 solo envía mensajes salientes.
- Proveedores no oficiales de WhatsApp (clientes tipo Baileys / Evolution API) como opción por defecto.
- Varias sucursales por tenant. Un negocio = un tenant = una zona horaria = una moneda.
- Pagos de seña o señas para reservar.

## 8. Plantillas de rubro

Son datos iniciales opcionales, editables después del alta. No hay código especial por rubro.

| Rubro | Servicio semilla | Asignación | Atributos semilla | Etiqueta de quién atiende |
| --- | --- | --- | --- | --- |
| `barberia` | Corte, 30 min | `staff` | ninguno | Te atiende |
| `lavadero` | Lavado exterior, 30 min | `resource` | tipo de vehículo, lavado de motor | Box |
| `clinica` | Consulta, 20 min | `staff` | ninguno | Profesional |
| `laboratorio` | Extracción, 15 min | `resource` | tipo de estudio | Puesto |
| `restaurante` | Mesa, 90 min | `resource` | cantidad de comensales | Mesa |
| `otro` | Turno, 30 min | `staff` | ninguno | Te atiende |

Los deltas de duración y precio de cada atributo se cargan en el alta y el admin los edita después. Los ejemplos numéricos de `03` (un SUV con motor = 65 min) son fixtures de prueba y valores semilla, no constantes del producto. El motor siempre propone el horario con la duración vigente del catálogo.

Un turno de barbería o consultorio lo atiende un solo profesional. Un lavadero u otro rubro con líneas de producción usa recursos con `capacity` editable: capacidad 2 permite dos turnos en el mismo periodo. Los 2 o 3 empleados que intervienen en la operación no ocupan cada uno un `staff_id` distinto en el mismo turno. El turno guarda a lo sumo un profesional y un recurso.

## 8.1 Datos que el negocio adapta

El recambio de personal en una pyme es alto. El admin, o `super_admin` en sesión de soporte, puede cambiar en cualquier momento, con la licencia operativa, en gracia o por vencer:

- servicios, duración base, precio, buffers y reglas de duración
- altas, bajas y nombres de staff y recursos; un staff que se va se desactiva (`bookable = false`) y se puede cargar otro
- horario de cada día de la semana, incluidos sábado y domingo
- feriados, cierres y horarios especiales por fecha
- settings de anticipación, ventana de cancelación (si el plan lo permite) y modalidad de reserva

La API de catálogo y horarios ya existe desde la Fase 5. `GET` y `PATCH /api/v1/admin/tenant` editan settings, modalidad y marca. El panel de la Fase 8 expone esas mismas operaciones.

## 8.2 Modalidades de reserva

| Modalidad | Código | Quién elige horario y quién atiende | Texto del botón público |
| --- | --- | --- | --- |
| Autogestión de turnos | `self_service` | El cliente final | Reservar turno |
| Reserva asistida | `assisted` | Un admin o staff del negocio, después del pedido | Solicitar turno |

Básico opera solo en autogestión. Plus y Full eligen la modalidad en settings. En asistida el pedido queda `requested` y no bloquea agenda. El negocio confirma asignando profesional, recurso y horario. Recién ahí el turno pasa a `confirmed` y bloquea el rango.

## 8.3 Marca de la página pública

`/t/{slug}` se ve como la página del negocio, no como un formulario genérico de TurnoFlow. El nombre, el texto de presentación y la paleta salen del tenant.

| Plan (`branding`) | Qué puede cambiar el negocio |
| --- | --- |
| `basic` | Nombre y texto. Paleta por defecto del rubro |
| `plus` | Lo anterior, más color primario, de acento y de fondo |
| `full` | Lo anterior, más URL de logo |

La Fase 7 implementa esa página. Los colores por defecto del rubro viven en settings al crear el tenant.

## 9. Decisiones confirmadas

Sebastian confirmó D1–D10 el 2026-12-10 y pidió una capa que absorba picos de concurrencia. Esa capa es D11.

| # | Tema | Propuesta |
| --- | --- | --- |
| D1 | Nombre y ruta | `TurnoFlow` en `/home/ryzenpc/projects/TurnoFlow` |
| D2 | Stack | TypeScript, Next.js (App Router), React, Tailwind CSS, PostgreSQL 17, Drizzle ORM, Zod, Luxon, argon2id, pnpm. Detalle en `01`. |
| D3 | Cola y scheduler | Un contenedor `worker`. Cola de WhatsApp, licencias y backups sobre PostgreSQL (`FOR UPDATE SKIP LOCKED`). Sin Redis en la v1. |
| D4 | Multi-tenant | Un esquema compartido, `tenant_id` en cada tabla operativa, RLS forzado, rol de app sin `BYPASSRLS`. |
| D5 | Cliente final | Sin contraseña. Reserva abierta. Cancelar/reprogramar con token firmado. Historial con enlace de 24 h enviado por WhatsApp. |
| D6 | Pagos | Sin pasarela. `super_admin` otorga y renueva licencias. |
| D7 | WhatsApp | Adaptador `WhatsAppProvider`. Local: proveedor `log`. Producción: WhatsApp Cloud API de Meta con **plantillas aprobadas** (los recordatorios son mensajes iniciados por el negocio). Meta cobra conversaciones; eso es costo de operación, no una librería de pago. |
| D8 | Región por defecto | Zona `America/Argentina/Buenos_Aires`, moneda `ARS`, precios en centavos enteros, teléfonos E.164, interfaz `es-AR`. Cada tenant puede cambiar zona y moneda al crearse. |
| D9 | Licencia vencida | Aviso a los 14, 7 y 1 días y el día del vencimiento. Gracia de 7 días: no hay reservas públicas nuevas; la agenda existente y sus recordatorios siguen. Pasada la gracia: reserva pública apagada, recordatorios pendientes cancelados, panel en solo lectura salvo la renovación. |
| D10 | Identidad de plataforma | El primer `super_admin` se crea al arrancar si no existe, con `PLATFORM_BOOTSTRAP_EMAIL` y `PLATFORM_BOOTSTRAP_PASSWORD`. |
| D11 | Picos de concurrencia | **PgBouncer** en modo `transaction` entre `web`/`worker` y PostgreSQL. Absorbe muchas conexiones de aplicación sobre un pool chico de sesiones reales. El reparto HTTP, cuando haya más de una réplica de `web`, lo hace el reverse proxy TLS del host. |
| D12 | Datos editables | Duraciones, precios, staff, recursos, horarios semanales, sábados, domingos y feriados los edita el admin. Nada de eso queda fijo en código. |
| D13 | Ejemplos de duración | Los minutos de `03` sección 10 son fixtures. El negocio los modifica. |
| D14 | Un profesional vs líneas | Barbería y consultorio: un staff por turno. Lavadero y líneas: `resources.capacity` permite varios turnos a la vez. |
| D15 | Consulta por horario | Plus y Full: horarios sin elegir quién, y lista de quién está libre en un horario. |
| D16 | Modalidades | Autogestión (`Reservar turno`) y reserva asistida (`Solicitar turno`). Asistida desde Plus. |
| D17 | Marca pública | La página del tenant usa la identidad del negocio. Customización según `branding`. |

## 10. Cierre

D1–D11 y la matriz de `05` quedan confirmadas. Los límites de la matriz siguen siendo datos editables. El paso siguiente es la Fase 1 de `07`.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-10: D1–D10 confirmadas. D11 agrega PgBouncer.
- 2026-12-20: D12–D17. Datos editables, líneas de capacidad, consulta por horario, reserva asistida y marca pública.
