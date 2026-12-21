# 07 — Plan de implementación

Estado: **Fase 7 aceptada** el 2026-12-20.
Depende de: `00` a `06`  
Fecha: 2026-12-10

## 1. Regla SDD

Antes de implementar o modificar comportamiento:

1. Leer el spec del tema (`00` a `06`).
2. Si el cambio toca un contrato (tabla, columna, ruta, código de error, clave de plan, estado, env var, dependencia), actualizar ese spec en el mismo cambio.
3. No agregar librerías fuera de la lista de `01`.
4. No dar por cerrada una fase si falla alguno de sus criterios de aceptación.

El código que no está descrito en `/specs` no se escribe "de paso".

## 2. Orden

Las fases son secuenciales. No se salta una fase para adelantar UI de reservas: sin el esquema y sin el motor, la pantalla no tiene contra qué probarse.

| Fase | Nombre | Specs que manda |
| --- | --- | --- |
| 0 | Especificaciones | esta carpeta |
| 1 | Esqueleto contenerizado | `01` |
| 2 | Esquema Postgres, roles y RLS | `02` |
| 3 | Sesión, RBAC y contexto de tenant | `06` |
| 4 | Alta autoservicio, alta asistida y licencias | `00`, `05`, `06` |
| 5 | Catálogo, horarios, staff, recursos, entitlements | `02`, `05` |
| 6 | Motor de duración, disponibilidad y reserva atómica | `03` |
| 7 | Reserva pública mobile-first y gestión por token | `00`, `03`, `06` |
| 8 | Panel del negocio y historial | `05`, `06` |
| 9 | Cola de WhatsApp, reintentos y adaptadores | `04` |
| 10 | Vida de la licencia (avisos, gracia, vencida) | `05` |
| 11 | Backup semanal, manual y restore aislado | `05` |
| 12 | Métricas por plan | `05` |
| 13 | Ajuste de seguridad y prueba del flujo móvil | `01`, `06` |

## 3. Fase 0 — Especificaciones

**Hecho.** Sebastian confirmó D1–D10 y la matriz de `05` el 2026-12-10, y sumó D11 (PgBouncer).

## 4. Fase 1 — Esqueleto contenerizado

Sin tablas de negocio, sin login, sin reservas.

Incluye:

- el árbol de carpetas de `01` sección 3
- pnpm workspaces y TypeScript
- Dockerfile único, usuario uid 1000
- `docker-compose.yml` y `docker-compose.prod.yml`
- `.env.example` con exactamente las claves de `01` sección 6
- `.gitignore` de `node_modules`, `.env`, `.next`, `dist`, dumps
- servicio `pgbouncer` en modo `transaction`, con `web` y `worker` conectados a él
- `GET /api/v1/health` con `SELECT 1` a través de PgBouncer
- worker que loguea `worker_heartbeat` al arrancar y cada 60 s, y termina limpio con SIGTERM
- versiones exactas de Next.js, React, Drizzle, Zod, Luxon, Tailwind, Node, Postgres y PgBouncer anotadas al final de `01`

**Aceptación:**

1. `docker compose up --build` en WSL deja `postgres` healthy, `pgbouncer` healthy, `web` en el puerto 3000 y `worker` corriendo.
2. `GET http://localhost:${WEB_PORT:-3000}/api/v1/health` responde `200` y `{ "ok": true }`.
3. El log del worker muestra `worker_heartbeat`.
4. `docker compose -f docker-compose.yml -f docker-compose.prod.yml config` no publica 5432 ni 6432.
5. No hay dependencia fuera de la lista de `01`.

**Hecho** el 2026-12-10. `GET http://127.0.0.1:3080/api/v1/health` respondió `{ "ok": true }`, el worker logueó `worker_heartbeat` y el merge de producción no publica 5432 ni 6432. Versiones en `01` sección 13.

## 5. Fase 2 — Esquema

Migraciones SQL que cumplan `02`, incluidas extensiones, roles `turnoflow_migrator` y `turnoflow_app`, `FORCE ROW LEVEL SECURITY`, exclusion constraint de staff y trigger de capacidad.

Semilla de `plan_definitions` con la matriz de `05`.

**Aceptación:**

1. Una base vacía llega al esquema con un solo comando de migración.
2. El test de RLS de `06` sección 12.1 pasa.
3. Insertar dos turnos `confirmed` solapados del mismo staff falla por el constraint.
4. El cuarto turno solapado de un recurso con `capacity = 3` falla por el trigger, con los locks que el test toma en el orden de `03`.

**Hecho** el 2026-12-10. `packages/db/migrations/0001_schema.sql` aplicada por `packages/db/src/migrate.ts` sobre una base vacía (`migration_applied` / `0001_schema`, 3 filas en `plan_definitions`). `docker/check-phase2.sql` cubre RLS, el exclusion constraint de staff y el trigger de capacidad.

## 6. Fase 3 — Sesión y RBAC

Login, logout, cookie, argon2id, bootstrap del `super_admin`, `GET /api/v1/auth/me`, cambio de contraseña, contexto transaccional `set_config`.

Sin pantallas más allá de lo mínimo para probar el login por API. La UI del panel llega en la Fase 8.

**Aceptación:** criterios 12.2 y 12.4 de `06`, más un test de que la conexión devuelta al pool no conserva `app.tenant_id`.

**Hecho** el 2026-12-20. `docker/check-phase3.sh` cubre login idéntico ante email inexistente y contraseña mala, `403` de staff en `PATCH` de una regla de WhatsApp, y que `app.tenant_id` no queda en la conexión del pool.

## 7. Fase 4 — Altas y licencia

`POST /api/v1/public/signups` por la función `SECURITY DEFINER`.  
Endpoints de plataforma para crear tenant asistido, otorgar suscripción (`m6`, `m12`, `custom`) y abrir/cerrar sesión de soporte.  
`audit_log` en las escrituras hechas con sesión de soporte.

**Aceptación:**

1. El signup deja `pending_activation`, sin reserva pública, sin poder elegir plan desde el cuerpo del request.
2. `super_admin` activa un `m6` `basico` y el estado efectivo pasa a operativo.
3. Una sesión de soporte escribe en `audit_log` y no autoriza `/api/v1/admin/**` si falta el header o si está vencida.

**Hecho** el 2026-12-20. `docker/check-phase4.sh` cubre el signup en `pending_activation` sin plan, la activación `m6` `basico` a estado operativo, y la sesión de soporte con `audit_log`, header obligatorio y vencimiento.

## 8. Fase 5 — Catálogo

CRUD de servicios, atributos, opciones, reglas de duración, staff, recursos, horarios y excepciones. Lectura de entitlements. Plantillas de rubro de `00` sección 8 como datos opcionales al activar.

**Aceptación:** el test de `05` sección 9.1 (básico rechaza atributo plus, segundo staff y plantilla custom). Los horarios que cruzan medianoche se rechazan.

**Hecho** el 2026-12-20. `docker/check-phase5.sh` cubre la matriz `basico` y el rechazo de un horario que cruza medianoche.

## 9. Fase 6 — Motor

Dominio de `03` más los endpoints de availability y de alta de turno (API, todavía sin maquetar el flujo móvil). Idempotency key. Cancelar y reprogramar por API.

**Aceptación:** los siete ejemplos de `03` sección 10, con PostgreSQL real en el caso concurrente.

## 10. Fase 7 — Reserva pública

Páginas `/t/{slug}` y `/t/{slug}/cita/{token}`. Mobile-first según `01` sección 10. Open Graph. La página usa la marca del tenant (`00` sección 8.3). En autogestión el botón dice "Reservar turno" y la confirmación muestra servicio, quién atiende, fecha, hora y precio aunque el WhatsApp siga pendiente. En reserva asistida el botón dice "Solicitar turno" y la pantalla informa que el negocio va a asignar. En esta fase el job puede quedar escrito y el envío real llega en la Fase 9; la fila de job sí se crea si el esquema ya está.

**Aceptación:**

1. En un viewport de 390×844 se puede completar una reserva sin scroll horizontal y con los datos visibles en la pantalla de confirmación.
2. El segundo cliente que toma el mismo horario ve el mensaje de `SLOT_TAKEN`.
3. El enlace del token cancela dentro de ventana y libera el horario.
4. El flujo se prueba en el navegador, no solo con un screenshot.
5. Un tenant Plus en autogestión puede listar horarios sin elegir profesional y ver quién está libre en un horario.
6. Un tenant Plus en reserva asistida crea un pedido `requested` que no saca el horario de la grilla hasta que el panel lo confirma.

**Hecho** el 2026-12-20. En 390×844 se completó una reserva de `p7-barber` sin scroll horizontal y la confirmación mostró servicio, quién atiende, fecha, hora y precio. Un segundo cliente vio `Ese horario acaba de ocuparse.` El enlace del token canceló el turno y liberó el horario. Plus listó horarios sin elegir profesional y mostró quién estaba libre. El pedido asistido quedó `requested` y el horario siguió en la grilla hasta la confirmación del panel.

## 11. Fase 8 — Panel

`/ingresar` y `/panel`: agenda, alta manual, clientes según el plan, configuración de servicios y horarios. El staff no ve las pantallas de configuración.

**Aceptación:** un admin `basico` ve historial básico y no ve notas. Un admin `plus` carga una nota y la vuelve a leer. Un staff recibe 403 en la API de reglas de WhatsApp y no tiene enlace de esa pantalla.

## 12. Fase 9 — WhatsApp

Worker de notificaciones, proveedor `log`, proveedor `meta_cloud` detrás de `WHATSAPP_PROVIDER`, reintentos, dedupe, recálculo al cancelar y reprogramar.

**Aceptación:** los tests de `04` sección 10. En local, con `WHATSAPP_PROVIDER=log`, una reserva deja en logs el texto con servicio, quién atiende, fecha, hora y precio.

No se exige una cuenta real de Meta para cerrar la fase. El adaptador `meta_cloud` se prueba con un servidor HTTP falso que responde 200, 400 y 429.

## 13. Fase 10 — Vida de la licencia

Worker de licencias, avisos `t14` `t7` `t1` `t0` `grace_started`, banner en el panel, corte de reserva pública, cancelación de reminders al vencer.

**Aceptación:** el test de `05` sección 9.2.

## 14. Fase 11 — Backup y restore

Worker semanal, backup manual, descarga según plan, restore asistido y restore autoservicio de `full`.

**Aceptación:** el test de aislamiento de `05` sección 9.3, ejecutado dentro de los contenedores, con el archivo escrito en el volumen `backups`.

## 15. Fase 12 — Métricas

Endpoints y vista del panel para `basic`, `plus` y `full` con las fórmulas de `05` sección 5.

**Aceptación:** un fixture con turnos conocidos produce la suma de `price_minor`, la ocupación y la comparación contra el periodo anterior que el spec define. Un plan `basico` no recibe las cifras de ocupación.

## 16. Fase 13 — Cierre de seguridad y móvil

Rate limits, headers, revisión de que `web` no recibe `META_WHATSAPP_TOKEN`, prueba Playwright del flujo de reserva en viewport de celular y una pasada de los anchos 768 y 1024.

**Aceptación:** criterios de rate limit de `06`, más el flujo de la Fase 7 automatizado en Playwright.

## 17. Siguiente paso exacto ahora

Fases 0 a 7 cerradas. El paso siguiente es la Fase 8: panel del negocio en `/ingresar` y `/panel`.

## Historial

- 2026-12-10: versión inicial Fase 0.
- 2026-12-10: Fase 0 confirmada. Fase 1 incluye PgBouncer.
- 2026-12-10: Fase 1 aceptada. Fase 2 aceptada (`0001_schema`).
- 2026-12-20: Fase 3 aceptada (`0002_auth_lookup`, sesión, RBAC y contexto de tenant).
- 2026-12-20: Fase 4 aceptada (`0003_signups`, altas, licencia y soporte).
- 2026-12-20: Fase 5 aceptada (`0004_catalog`, catálogo, horarios y entitlements).
- 2026-12-20: Fase 6 aceptada (motor de `03`, availability, alta, cancelar y reprogramar por API).
- 2026-12-20: Aclaraciones D12–D17 antes de la Fase 7. Contrato en `CHANGELOG.md`.
- 2026-12-20: Fase 7 aceptada (reserva pública mobile-first y gestión por token).
