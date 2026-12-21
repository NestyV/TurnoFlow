# Changelog

El versionado de TurnoFlow sigue las fases de `specs/07-plan-de-implementacion.md`. Cada cambio de contrato se anota acá y en el Historial del spec tocado.

## 2026-12-20 — Fase 7 aceptada

Páginas públicas `/t/{slug}` y `/t/{slug}/cita/{token}`. Reserva mobile-first, confirmación con servicio, quién atiende, fecha, hora y precio, cancelación por token, consulta Plus por horario y pedido asistido `requested`.

## 2026-12-20 — Aclaraciones de negocio antes de la Fase 7

### Producto

- Los datos operativos quedan editables por el admin del negocio: servicios, duración, precio, staff, recursos, horario semanal (incluye sábado y domingo), feriados y cierres, y settings.
- Los minutos de los ejemplos de `03` (por ejemplo SUV + motor = 65) son semilla o fixture. El dueño o un usuario autorizado los cambia. El motor siempre recalcula con el catálogo vigente.
- Un turno de barbería lo atiende un solo profesional. En lavadero y rubros con líneas, un recurso puede tener `capacity` mayor que 1: varios turnos en el mismo periodo, con 2 o 3 empleados interviniendo en la operación. Un turno sigue guardando a lo sumo un `staff_id`.
- Plus y Full: el cliente puede ver horarios libres sin elegir quién atiende, y consultar qué profesionales están libres en un horario.
- Plus y Full: modalidad **Autogestión de turnos** (`Reservar turno`) y **Reserva asistida** (`Solicitar turno`). En asistida, un admin o staff recibe el pedido y asigna quién y cuándo.
- La página pública se presenta como el sitio del negocio. La customización visual depende del plan: paleta del rubro en Básico, colores propios desde Plus, logo desde Full.

### Contrato

- Specs `00` a `07` actualizados. Decisiones D12 a D17.
- Migración `0005_booking_modes.sql`.
- Entitlements nuevos: `browse_by_time`, `assisted_booking`, `branding`.

## 2026-12-20 — Fase 6 aceptada

Motor de disponibilidad, alta, cancelación y reprogramación por API. Criterio: los siete ejemplos de `03` sección 10.

## 2026-12-20 — Fases 3 a 5 aceptadas

Sesión y RBAC, altas y licencias, catálogo y horarios.

## 2026-12-10 — Fases 0 a 2

Especificaciones, esqueleto contenerizado y esquema Postgres.
