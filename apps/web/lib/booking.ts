import { createHash } from "node:crypto";
import { loadWebEnv } from "@turnoflow/config";
import { withDbContext, type DbTx } from "@turnoflow/db";
import {
  buildDaySlots,
  computeDurationPrice,
  dayWindows,
  effectiveLicenseStatus,
  fitsWindows,
  slotIsOpen,
  utcToLocalLabel,
  type AttributeValue,
  type BusyRange,
  type CatalogAttribute,
  type DurationRule,
  type LocalWindow,
} from "@turnoflow/domain";
import { DateTime } from "luxon";
import { signAppointmentToken } from "./appointment-token";
import { appSql } from "./db";
import { loadEffectiveEntitlements, type PlanFeatures } from "./entitlements";
import { appointmentVars, enqueueAppointmentJobs } from "./notify-enqueue";
import { normalizePhone } from "./validate";

export class BookingError extends Error {
  constructor(
    public code:
      | "VALIDATION_ERROR"
      | "NOT_FOUND"
      | "SLOT_TAKEN"
      | "LICENSE_INACTIVE"
      | "TENANT_UNAVAILABLE"
      | "CUSTOMER_BLOCKED"
      | "DURATION_INVALID"
      | "PRICE_INVALID"
      | "IDEMPOTENCY_CONFLICT"
      | "APPOINTMENT_NOT_ACTIVE"
      | "CANCEL_WINDOW_CLOSED"
      | "UNAUTHORIZED"
      | "PLAN_LIMIT",
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

type TenantRow = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  currency: string;
  status: string;
  public_booking_enabled: boolean;
  public_intro: string;
};

type SettingsRow = {
  min_lead_minutes: number;
  max_advance_days: number;
  slot_step_minutes: number;
  cancel_min_lead_minutes: number;
  reschedule_min_lead_minutes: number;
  attendant_label: string;
  allow_customer_pick_attendant: boolean;
  noshow_action: string;
  booking_mode: "self_service" | "assisted";
  brand_primary: string;
  brand_accent: string;
  brand_background: string;
  brand_logo_url: string;
};

type ServiceRow = {
  id: string;
  name: string;
  base_duration_minutes: number;
  base_price_minor: number;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  assignment_mode: "staff" | "resource" | "staff_and_resource";
  allow_any: boolean;
  active: boolean;
  slot_step_minutes: number | null;
};

export function requestHash(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

async function loadTenantBySlug(tx: DbTx, slug: string): Promise<TenantRow> {
  const rows = await tx<TenantRow[]>`
    select id, slug, name, timezone, currency, status, public_booking_enabled, public_intro
    from tenants where slug = ${slug}
  `;
  if (!rows[0]) throw new BookingError("NOT_FOUND", "No encontramos eso.");
  return rows[0];
}

async function loadTenantById(tx: DbTx, id: string): Promise<TenantRow> {
  const rows = await tx<TenantRow[]>`
    select id, slug, name, timezone, currency, status, public_booking_enabled, public_intro
    from tenants where id = ${id}::uuid
  `;
  if (!rows[0]) throw new BookingError("NOT_FOUND", "No encontramos eso.");
  return rows[0];
}

async function loadLicense(tx: DbTx, tenant: TenantRow) {
  const subs = await tx<
    { status: string; starts_at: Date; ends_at: Date; grace_ends_at: Date }[]
  >`select status, starts_at, ends_at, grace_ends_at from subscriptions where tenant_id = ${tenant.id}::uuid`;
  const sub = subs[0];
  return effectiveLicenseStatus({
    tenantStatus: tenant.status,
    subscriptionStatus: sub?.status ?? null,
    startsAt: sub ? new Date(sub.starts_at) : null,
    endsAt: sub ? new Date(sub.ends_at) : null,
    graceEndsAt: sub ? new Date(sub.grace_ends_at) : null,
  });
}

function assertPublicBookable(tenant: TenantRow, license: string, features: PlanFeatures | null) {
  if (tenant.status === "draft" || tenant.status === "pending_activation" || tenant.status === "restoring") {
    throw new BookingError("TENANT_UNAVAILABLE", "Este negocio no está tomando reservas.");
  }
  if (!features || license === "vencida" || license === "suspendida" || license === "sin_licencia") {
    throw new BookingError("LICENSE_INACTIVE", "Este negocio no está tomando reservas.");
  }
  if (license === "en_gracia" || !tenant.public_booking_enabled || !features.public_booking) {
    throw new BookingError("LICENSE_INACTIVE", "Este negocio no está tomando reservas nuevas.");
  }
}

function assertAdminBookable(tenant: TenantRow, license: string) {
  if (tenant.status === "restoring") {
    throw new BookingError("TENANT_UNAVAILABLE", "Este negocio no está disponible.");
  }
  if (license !== "operativa" && license !== "por_vencer" && license !== "en_gracia") {
    throw new BookingError("LICENSE_INACTIVE", "La licencia no permite crear turnos.");
  }
}

async function loadSettings(tx: DbTx, tenantId: string): Promise<SettingsRow> {
  const rows = await tx<SettingsRow[]>`
    select min_lead_minutes, max_advance_days, slot_step_minutes, cancel_min_lead_minutes,
           reschedule_min_lead_minutes, attendant_label, allow_customer_pick_attendant, noshow_action,
           booking_mode, brand_primary, brand_accent, brand_background, brand_logo_url
    from tenant_settings where tenant_id = ${tenantId}::uuid
  `;
  if (!rows[0]) throw new BookingError("NOT_FOUND", "No encontramos eso.");
  return rows[0];
}

async function loadServiceCatalog(tx: DbTx, tenantId: string, serviceId: string, features: PlanFeatures) {
  const services = await tx<ServiceRow[]>`
    select id, name, base_duration_minutes, base_price_minor, buffer_before_minutes, buffer_after_minutes,
           assignment_mode, allow_any, active, slot_step_minutes
    from services where id = ${serviceId}::uuid and tenant_id = ${tenantId}::uuid
  `;
  const service = services[0];
  if (!service || !service.active) throw new BookingError("NOT_FOUND", "No encontramos eso.");

  const attrs = await tx<
    {
      id: string;
      key: string;
      value_type: "boolean" | "enum" | "integer";
      tier: "basic" | "plus" | "full";
      required: boolean;
      min_int: number | null;
      max_int: number | null;
    }[]
  >`
    select id, key, value_type, tier, required, min_int, max_int
    from service_attributes where service_id = ${serviceId}::uuid
  `;
  const options = await tx<
    { attribute_id: string; value: string; duration_delta_minutes: number; price_delta_minor: number }[]
  >`
    select o.attribute_id, o.value, o.duration_delta_minutes, o.price_delta_minor
    from service_attribute_options o
    join service_attributes a on a.id = o.attribute_id
    where a.service_id = ${serviceId}::uuid
  `;
  const rules = await tx<
    { id: string; priority: number; condition: DurationRule["condition"]; effect: "add_minutes" | "set_minutes"; minutes: number }[]
  >`select id, priority, condition, effect, minutes from service_duration_rules where service_id = ${serviceId}::uuid`;

  const attributes: CatalogAttribute[] = attrs.map((attr) => ({
    key: attr.key,
    valueType: attr.value_type,
    tier: attr.tier,
    required: attr.required,
    minInt: attr.min_int,
    maxInt: attr.max_int,
    options: options
      .filter((option) => option.attribute_id === attr.id)
      .map((option) => ({
        value: option.value,
        durationDeltaMinutes: option.duration_delta_minutes,
        priceDeltaMinor: option.price_delta_minor,
      })),
  }));

  const computedBase = {
    attributes,
    rules: rules.map((rule) => ({
      id: rule.id,
      priority: rule.priority,
      condition: rule.condition,
      effect: rule.effect,
      minutes: rule.minutes,
    })),
    durationMode: features.duration_mode,
    buffersEnabled: features.buffers,
  };
  return { service, ...computedBase };
}

function computeOrThrow(
  service: ServiceRow,
  catalog: Awaited<ReturnType<typeof loadServiceCatalog>>,
  values: Record<string, AttributeValue>,
) {
  const result = computeDurationPrice({
    baseDurationMinutes: service.base_duration_minutes,
    basePriceMinor: service.base_price_minor,
    bufferBeforeMinutes: service.buffer_before_minutes,
    bufferAfterMinutes: service.buffer_after_minutes,
    durationMode: catalog.durationMode,
    buffersEnabled: catalog.buffersEnabled,
    attributes: catalog.attributes,
    rules: catalog.rules,
    values,
  });
  if (!result.ok) {
    throw new BookingError(result.code, result.message, result.code === "VALIDATION_ERROR" ? 422 : undefined);
  }
  return result;
}

type OwnerSchedule = {
  ownRows: { weekday: number; start: string; end: string; breaks: LocalWindow[] }[];
  exception: { kind: "closed" | "custom_hours"; start: string | null; end: string | null } | null;
};

async function loadOwnerSchedule(
  tx: DbTx,
  tenantId: string,
  ownerType: "tenant" | "staff" | "resource",
  ownerId: string | null,
  date: string,
): Promise<OwnerSchedule> {
  const rows = await tx<{ weekday: number; start_local: string; end_local: string; breaks: LocalWindow[] }[]>`
    select weekday, start_local::text, end_local::text, breaks
    from schedules
    where tenant_id = ${tenantId}::uuid
      and owner_type = ${ownerType}
      and (${ownerId}::uuid is null and owner_id is null or owner_id = ${ownerId}::uuid)
  `;
  const exceptions = await tx<
    { kind: "closed" | "custom_hours"; start_local: string | null; end_local: string | null }[]
  >`
    select kind, start_local::text, end_local::text
    from schedule_exceptions
    where tenant_id = ${tenantId}::uuid
      and owner_type = ${ownerType}
      and local_date = ${date}::date
      and (${ownerId}::uuid is null and owner_id is null or owner_id = ${ownerId}::uuid)
  `;
  return {
    ownRows: rows.map((row) => ({
      weekday: row.weekday,
      start: row.start_local,
      end: row.end_local,
      breaks: Array.isArray(row.breaks) ? row.breaks : [],
    })),
    exception: exceptions[0]
      ? { kind: exceptions[0].kind, start: exceptions[0].start_local, end: exceptions[0].end_local }
      : null,
  };
}

async function windowsFor(
  tx: DbTx,
  tenantId: string,
  ownerType: "staff" | "resource",
  ownerId: string,
  date: string,
  weekday: number,
  tenantSchedule: OwnerSchedule,
): Promise<LocalWindow[]> {
  const own = await loadOwnerSchedule(tx, tenantId, ownerType, ownerId, date);
  return dayWindows({
    weekday,
    exception: own.exception,
    ownRows: own.ownRows,
    tenantException: tenantSchedule.exception,
    tenantRows: tenantSchedule.ownRows,
    isTenant: false,
  });
}

async function busyFor(
  tx: DbTx,
  tenantId: string,
  staffId: string | null,
  resourceId: string | null,
  ignoreAppointmentId?: string,
): Promise<{ staff: BusyRange[]; resource: BusyRange[] }> {
  const staff = staffId
    ? await tx<{ starts_at: Date; ends_at: Date }[]>`
        select starts_at, ends_at from appointments
        where tenant_id = ${tenantId}::uuid and staff_id = ${staffId}::uuid and status = 'confirmed'
          and (${ignoreAppointmentId ?? null}::uuid is null or id <> ${ignoreAppointmentId ?? null}::uuid)
      `
    : [];
  const resource = resourceId
    ? await tx<{ starts_at: Date; ends_at: Date }[]>`
        select starts_at, ends_at from appointments
        where tenant_id = ${tenantId}::uuid and resource_id = ${resourceId}::uuid and status = 'confirmed'
          and (${ignoreAppointmentId ?? null}::uuid is null or id <> ${ignoreAppointmentId ?? null}::uuid)
      `
    : [];
  return {
    staff: staff.map((row) => ({ start: new Date(row.starts_at), end: new Date(row.ends_at) })),
    resource: resource.map((row) => ({ start: new Date(row.starts_at), end: new Date(row.ends_at) })),
  };
}

type Candidate = {
  staffId: string | null;
  resourceId: string | null;
  staffName: string | null;
  resourceName: string | null;
  sortOrder: number;
  windows: LocalWindow[];
  capacity: number;
};

async function resolveCandidates(
  tx: DbTx,
  input: {
    tenant: TenantRow;
    service: ServiceRow;
    settings: SettingsRow;
    date: string;
    staffId?: string | null;
    resourceId?: string | null;
    partySize?: number;
    anyMode: boolean;
  },
): Promise<Candidate[]> {
  const weekday = DateTime.fromISO(input.date, { zone: input.tenant.timezone }).weekday;
  const tenantSchedule = await loadOwnerSchedule(tx, input.tenant.id, "tenant", null, input.date);
  const needStaff = input.service.assignment_mode !== "resource";
  const needResource = input.service.assignment_mode !== "staff";

  type StaffRow = {
    id: string;
    display_name: string;
    bookable: boolean;
    accepts_any: boolean;
    sort_order: number;
  };
  type ResourceRow = {
    id: string;
    name: string;
    capacity: number;
    seats: number | null;
    bookable: boolean;
    accepts_any: boolean;
    sort_order: number;
  };
  const staffRows: StaffRow[] = needStaff
    ? await tx<StaffRow[]>`
        select id, display_name, bookable, accepts_any, sort_order from staff_profiles
        where tenant_id = ${input.tenant.id}::uuid and bookable = true
      `
    : [];
  const resourceRows: ResourceRow[] = needResource
    ? await tx<ResourceRow[]>`
        select id, name, capacity, seats, bookable, accepts_any, sort_order from resources
        where tenant_id = ${input.tenant.id}::uuid and bookable = true
      `
    : [];

  let staff: StaffRow[] = staffRows;
  let resources: ResourceRow[] = resourceRows;
  if (input.staffId) staff = staff.filter((row) => row.id === input.staffId);
  if (input.resourceId) resources = resources.filter((row) => row.id === input.resourceId);
  if (input.anyMode) {
    if (!input.staffId) staff = staff.filter((row) => row.accepts_any);
    if (!input.resourceId) resources = resources.filter((row) => row.accepts_any);
  }
  if (input.partySize) {
    resources = resources.filter((row) => row.seats === null || input.partySize! <= row.seats);
  }
  if (needStaff && staff.length === 0) return [];
  if (needResource && resources.length === 0) return [];

  const staffList = needStaff ? staff : [null];
  const resourceList = needResource ? resources : [null];
  const candidates: Candidate[] = [];
  for (const person of staffList) {
    for (const resource of resourceList) {
      const staffWindows = person
        ? await windowsFor(tx, input.tenant.id, "staff", person.id, input.date, weekday, tenantSchedule)
        : null;
      const resourceWindows = resource
        ? await windowsFor(tx, input.tenant.id, "resource", resource.id, input.date, weekday, tenantSchedule)
        : null;
      let windows = staffWindows ?? resourceWindows ?? [];
      if (staffWindows && resourceWindows) {
        windows = staffWindows.filter((left) =>
          resourceWindows.some((right) => left.start === right.start && left.end === right.end),
        );
        if (windows.length === 0) {
          windows = intersectWindows(staffWindows, resourceWindows);
        }
      }
      candidates.push({
        staffId: person?.id ?? null,
        resourceId: resource?.id ?? null,
        staffName: person?.display_name ?? null,
        resourceName: resource?.name ?? null,
        sortOrder: (person?.sort_order ?? 0) + (resource?.sort_order ?? 0),
        windows,
        capacity: resource?.capacity ?? 1,
      });
    }
  }
  return candidates;
}

function intersectWindows(a: LocalWindow[], b: LocalWindow[]): LocalWindow[] {
  const out: LocalWindow[] = [];
  for (const left of a) {
    for (const right of b) {
      const start = left.start > right.start ? left.start : right.start;
      const end = left.end < right.end ? left.end : right.end;
      if (end > start) out.push({ start, end });
    }
  }
  return out;
}

function attendantName(candidate: Candidate): string {
  if (candidate.staffName && candidate.resourceName) return `${candidate.staffName} · ${candidate.resourceName}`;
  return candidate.staffName ?? candidate.resourceName ?? "";
}

export async function getPublicTenant(slug: string) {
  const tenant = await withDbContext(appSql(), {}, (tx) => loadTenantBySlug(tx, slug));
  return withDbContext(appSql(), { tenantId: tenant.id }, async (tx) => {
    const settings = await loadSettings(tx, tenant.id);
    const features = await loadEffectiveEntitlements(tx, tenant.id);
    const branding = features?.branding ?? "basic";
    return {
      slug: tenant.slug,
      name: tenant.name,
      timezone: tenant.timezone,
      currency: tenant.currency,
      publicIntro: tenant.public_intro,
      publicBookingEnabled: tenant.public_booking_enabled,
      status: tenant.status,
      bookingMode: settings.booking_mode,
      publicCta: settings.booking_mode === "assisted" ? "Solicitar turno" : "Reservar turno",
      branding: {
        level: branding,
        primary: settings.brand_primary,
        accent: settings.brand_accent,
        background: settings.brand_background,
        logoUrl: branding === "full" ? settings.brand_logo_url : "",
      },
    };
  });
}

export async function getPublicCatalog(slug: string) {
  const tenant = await withDbContext(appSql(), {}, (tx) => loadTenantBySlug(tx, slug));
  return withDbContext(appSql(), { tenantId: tenant.id }, async (tx) => {
    const features = await loadEffectiveEntitlements(tx, tenant.id);
    const settings = await loadSettings(tx, tenant.id);
    const services = await tx<ServiceRow[]>`
      select id, name, base_duration_minutes, base_price_minor, buffer_before_minutes, buffer_after_minutes,
             assignment_mode, allow_any, active, slot_step_minutes
      from services where tenant_id = ${tenant.id}::uuid and active = true
      order by sort_order, name
    `;
    const items = [];
    for (const service of services) {
      const catalog = features
        ? await loadServiceCatalog(tx, tenant.id, service.id, features)
        : { attributes: [] as CatalogAttribute[] };
      items.push({
        id: service.id,
        name: service.name,
        baseDurationMinutes: service.base_duration_minutes,
        basePriceMinor: service.base_price_minor,
        assignmentMode: service.assignment_mode,
        allowAny: service.allow_any,
        attributes: catalog.attributes
          .filter((attr) => features && (attr.tier === "basic" || (attr.tier === "plus" && features.duration_mode !== "simple") || (attr.tier === "full" && features.duration_mode === "advanced")))
          .map((attr) => ({
            key: attr.key,
            valueType: attr.valueType,
            required: attr.required,
            minInt: attr.minInt,
            maxInt: attr.maxInt,
            options: attr.options,
          })),
      });
    }
    const staff = await tx<{ id: string; display_name: string }[]>`
      select id, display_name from staff_profiles where bookable = true order by sort_order
    `;
    const resources = await tx<{ id: string; name: string; seats: number | null }[]>`
      select id, name, seats from resources where bookable = true order by sort_order
    `;
    return {
      attendantLabel: settings.attendant_label,
      allowCustomerPickAttendant: settings.allow_customer_pick_attendant,
      browseByTime: Boolean(features?.browse_by_time),
      bookingMode: settings.booking_mode,
      maxAdvanceDays: settings.max_advance_days,
      timezone: tenant.timezone,
      services: items,
      staff: staff.map((row) => ({ id: row.id, displayName: row.display_name })),
      resources: resources.map((row) => ({ id: row.id, name: row.name, seats: row.seats })),
    };
  });
}

export async function listAvailability(input: {
  slug: string;
  serviceId: string;
  date: string;
  attributes: Record<string, AttributeValue>;
  staffId?: string | null;
  resourceId?: string | null;
  start?: string | null;
  now?: Date;
}) {
  const tenant = await withDbContext(appSql(), {}, (tx) => loadTenantBySlug(tx, input.slug));
  return withDbContext(appSql(), { tenantId: tenant.id }, async (tx) => {
    const features = await loadEffectiveEntitlements(tx, tenant.id);
    const license = await loadLicense(tx, tenant);
    assertPublicBookable(tenant, license, features);
    const settings = await loadSettings(tx, tenant.id);
    const catalog = await loadServiceCatalog(tx, tenant.id, input.serviceId, features!);
    const computed = computeOrThrow(catalog.service, catalog, input.attributes);
    const now = input.now ?? new Date();
    const localDate = DateTime.fromISO(input.date, { zone: tenant.timezone });
    if (!localDate.isValid) throw new BookingError("VALIDATION_ERROR", "Fecha inválida.");
    const today = DateTime.fromJSDate(now, { zone: "utc" }).setZone(tenant.timezone).startOf("day");
    if (localDate.startOf("day") > today.plus({ days: settings.max_advance_days })) {
      return emptyAvailability(computed, tenant, settings);
    }

    const anyMode = !input.staffId && !input.resourceId;
    if (anyMode && (!catalog.service.allow_any || !settings.allow_customer_pick_attendant) && !features?.browse_by_time) {
      throw new BookingError("VALIDATION_ERROR", "Hay que elegir quién atiende.", 422);
    }
    const partySize = typeof computed.values.party_size === "number" ? computed.values.party_size : undefined;
    const candidates = await resolveCandidates(tx, {
      tenant,
      service: catalog.service,
      settings,
      date: input.date,
      staffId: input.staffId,
      resourceId: input.resourceId,
      partySize,
      anyMode: features?.browse_by_time ? false : anyMode,
    });
    if (input.start) {
      if (!features?.browse_by_time) {
        throw new BookingError("PLAN_LIMIT", "El plan no permite consultar por horario.", 403);
      }
      const start = new Date(input.start);
      if (Number.isNaN(start.getTime())) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");
      const attendants = [];
      for (const candidate of candidates) {
        const busy = await busyFor(tx, tenant.id, candidate.staffId, candidate.resourceId);
        const serviceEnd = new Date(start.getTime() + computed.minutes * 60_000);
        const slot = {
          start,
          label: utcToLocalLabel(start, tenant.timezone),
          serviceEnd,
          busyStart: new Date(start.getTime() - computed.bufferBeforeMinutes * 60_000),
          busyEnd: new Date(serviceEnd.getTime() + computed.bufferAfterMinutes * 60_000),
        };
        if (!fitsWindows(slot.busyStart, slot.busyEnd, input.date, tenant.timezone, candidate.windows)) continue;
        const staffOk =
          !candidate.staffId ||
          slotIsOpen({ slot, now, minLeadMinutes: settings.min_lead_minutes, busy: busy.staff, capacity: 1 });
        const resourceOk =
          !candidate.resourceId ||
          slotIsOpen({
            slot,
            now,
            minLeadMinutes: settings.min_lead_minutes,
            busy: busy.resource,
            capacity: candidate.capacity,
          });
        if (staffOk && resourceOk) {
          attendants.push({
            staffId: candidate.staffId,
            resourceId: candidate.resourceId,
            staffName: candidate.staffName,
            resourceName: candidate.resourceName,
          });
        }
      }
      return {
        durationMinutes: computed.minutes,
        priceMinor: computed.priceMinor,
        currency: tenant.currency.trim(),
        attendantLabel: settings.attendant_label,
        start: start.toISOString(),
        attendants,
        slots: [],
      };
    }
    const step = catalog.service.slot_step_minutes ?? settings.slot_step_minutes;
    const seen = new Map<string, { start: string; label: string }>();
    for (const candidate of candidates) {
      const busy = await busyFor(tx, tenant.id, candidate.staffId, candidate.resourceId);
      const slots = buildDaySlots({
        date: input.date,
        zone: tenant.timezone,
        windows: candidate.windows,
        stepMinutes: step,
        durationMinutes: computed.minutes,
        bufferBeforeMinutes: computed.bufferBeforeMinutes,
        bufferAfterMinutes: computed.bufferAfterMinutes,
      });
      for (const slot of slots) {
        const staffOk =
          !candidate.staffId ||
          slotIsOpen({ slot, now, minLeadMinutes: settings.min_lead_minutes, busy: busy.staff, capacity: 1 });
        const resourceOk =
          !candidate.resourceId ||
          slotIsOpen({
            slot,
            now,
            minLeadMinutes: settings.min_lead_minutes,
            busy: busy.resource,
            capacity: candidate.capacity,
          });
        const leadOk = slot.start >= new Date(now.getTime() + settings.min_lead_minutes * 60_000);
        if (staffOk && resourceOk && leadOk) {
          seen.set(slot.start.toISOString(), { start: slot.start.toISOString(), label: slot.label });
        }
      }
    }
    return {
      durationMinutes: computed.minutes,
      priceMinor: computed.priceMinor,
      currency: tenant.currency.trim(),
      attendantLabel: settings.attendant_label,
      slots: [...seen.values()].sort((a, b) => a.start.localeCompare(b.start)),
    };
  });
}

function emptyAvailability(
  computed: { minutes: number; priceMinor: number },
  tenant: TenantRow,
  settings: SettingsRow,
) {
  return {
    durationMinutes: computed.minutes,
    priceMinor: computed.priceMinor,
    currency: tenant.currency.trim(),
    attendantLabel: settings.attendant_label,
    slots: [] as { start: string; label: string }[],
  };
}

export async function createAppointment(input: {
  slug?: string;
  tenantId?: string;
  serviceId: string;
  attributes: Record<string, AttributeValue>;
  staffId?: string | null;
  resourceId?: string | null;
  start?: string | null;
  customerName: string;
  customerPhone: string;
  idempotencyKey: string;
  source: "public_link" | "admin" | "staff";
  actorUserId?: string | null;
  now?: Date;
}) {
  const phone = normalizePhone(input.customerPhone);
  if (!phone) throw new BookingError("VALIDATION_ERROR", "Teléfono inválido.");
  const start = input.start ? new Date(input.start) : null;
  if (input.start && (!start || Number.isNaN(start.getTime()))) {
    throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");
  }
  const hash = requestHash({
    serviceId: input.serviceId,
    attributes: input.attributes,
    staffId: input.staffId ?? null,
    resourceId: input.resourceId ?? null,
    start: start ? start.toISOString() : null,
    customerName: input.customerName,
    customerPhone: phone,
  });

  const tenant = await withDbContext(appSql(), {}, async (tx) => {
    if (input.slug) return loadTenantBySlug(tx, input.slug);
    if (input.tenantId) return loadTenantById(tx, input.tenantId);
    throw new BookingError("NOT_FOUND", "No encontramos eso.");
  });

  const existing = await withDbContext(appSql(), { tenantId: tenant.id }, async (tx) => {
    const rows = await tx<{ request_hash: string; appointment_id: string }[]>`
      select request_hash, appointment_id from idempotency_keys
      where tenant_id = ${tenant.id}::uuid and key = ${input.idempotencyKey}
    `;
    return rows[0] ?? null;
  });
  if (existing) {
    if (existing.request_hash !== hash) {
      throw new BookingError("IDEMPOTENCY_CONFLICT", "Esa clave ya se usó con otros datos.");
    }
    return loadAppointmentPayload(tenant.id, existing.appointment_id, 200);
  }

  if (input.source === "public_link") {
    const assisted = await withDbContext(appSql(), { tenantId: tenant.id }, async (tx) => {
      const settings = await loadSettings(tx, tenant.id);
      return settings.booking_mode === "assisted";
    });
    if (assisted) {
      return createRequestedAppointment({ ...input, phone, start, hash, tenantId: tenant.id });
    }
  }
  if (!start) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");
  const confirmedStart = start;

  const preview = await withDbContext(appSql(), { tenantId: tenant.id }, async (tx) => {
    const features = await loadEffectiveEntitlements(tx, tenant.id);
    const license = await loadLicense(tx, tenant);
    if (input.source === "public_link") assertPublicBookable(tenant, license, features);
    else assertAdminBookable(tenant, license);
    const settings = await loadSettings(tx, tenant.id);
    const catalog = await loadServiceCatalog(tx, tenant.id, input.serviceId, features!);
    const computed = computeOrThrow(catalog.service, catalog, input.attributes);
    const date = DateTime.fromJSDate(confirmedStart, { zone: "utc" }).setZone(tenant.timezone).toISODate();
    if (!date) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");
    const anyMode = !input.staffId && !input.resourceId;
    const partySize = typeof computed.values.party_size === "number" ? computed.values.party_size : undefined;
    const candidates = await resolveCandidates(tx, {
      tenant,
      service: catalog.service,
      settings,
      date,
      staffId: input.staffId,
      resourceId: input.resourceId,
      partySize,
      anyMode,
    });
    const dayStart = DateTime.fromISO(date, { zone: tenant.timezone }).startOf("day").toUTC().toJSDate();
    const dayEnd = DateTime.fromISO(date, { zone: tenant.timezone }).endOf("day").toUTC().toJSDate();
    const ranked = [];
    for (const candidate of candidates) {
      const minutes = await confirmedMinutes(tx, tenant.id, candidate, dayStart, dayEnd);
      ranked.push({ candidate, minutes });
    }
    ranked.sort(
      (a, b) =>
        a.minutes - b.minutes ||
        a.candidate.sortOrder - b.candidate.sortOrder ||
        (a.candidate.staffId ?? a.candidate.resourceId ?? "").localeCompare(
          b.candidate.staffId ?? b.candidate.resourceId ?? "",
        ),
    );
    return { features: features!, settings, catalog, computed, date, ranked, license };
  });

  const maxAttempts = Math.min(30, Math.max(1, preview.ranked.length));
  let lastTaken = false;
  for (let i = 0; i < maxAttempts; i += 1) {
    const chosen = preview.ranked[i]?.candidate;
    if (!chosen) break;
    try {
      const created = await withDbContext(appSql(), { tenantId: tenant.id, userId: input.actorUserId }, async (tx) => {
        if (chosen.staffId) {
          await tx`select id from staff_profiles where id = ${chosen.staffId}::uuid for update`;
        }
        if (chosen.resourceId) {
          await tx`select id from resources where id = ${chosen.resourceId}::uuid for update`;
        }
        const busyStart = new Date(confirmedStart.getTime() - preview.computed.bufferBeforeMinutes * 60_000);
        const serviceEnd = new Date(confirmedStart.getTime() + preview.computed.minutes * 60_000);
        const busyEnd = new Date(serviceEnd.getTime() + preview.computed.bufferAfterMinutes * 60_000);
        if (!fitsWindows(busyStart, busyEnd, preview.date, tenant.timezone, chosen.windows)) {
          throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
        }
        const now = input.now ?? new Date();
        const minLead = input.source === "admin" ? 0 : preview.settings.min_lead_minutes;
        if (confirmedStart < new Date(now.getTime() + minLead * 60_000) || confirmedStart < now) {
          throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
        }
        const busy = await busyFor(tx, tenant.id, chosen.staffId, chosen.resourceId);
        const slot = {
          start: confirmedStart,
          label: utcToLocalLabel(confirmedStart, tenant.timezone),
          serviceEnd,
          busyStart,
          busyEnd,
        };
        if (
          chosen.staffId &&
          !slotIsOpen({ slot, now, minLeadMinutes: minLead, busy: busy.staff, capacity: 1 })
        ) {
          throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
        }
        if (
          chosen.resourceId &&
          !slotIsOpen({
            slot,
            now,
            minLeadMinutes: minLead,
            busy: busy.resource,
            capacity: chosen.capacity,
          })
        ) {
          throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
        }

        const customers = await tx<{ id: string; public_blocked: boolean }[]>`
          insert into customers (tenant_id, phone_e164, name)
          values (${tenant.id}::uuid, ${phone}, ${input.customerName})
          on conflict (tenant_id, phone_e164) do update set name = excluded.name, updated_at = now()
          returning id, public_blocked
        `;
        const customer = customers[0];
        if (!customer) throw new Error("customer_missing");
        if (
          input.source === "public_link" &&
          customer.public_blocked &&
          preview.features.noshow_policies &&
          preview.settings.noshow_action === "block_public"
        ) {
          throw new BookingError("CUSTOMER_BLOCKED", "No se puede reservar con ese teléfono.");
        }

        const appointments = await tx<{ id: string }[]>`
          insert into appointments (
            tenant_id, customer_id, service_id, staff_id, resource_id, status,
            starts_at, ends_at, service_starts_at, service_ends_at, duration_minutes,
            buffer_before_minutes, buffer_after_minutes, price_minor, currency, attributes,
            service_name, attendant_name, source, idempotency_key, request_hash, created_by
          ) values (
            ${tenant.id}::uuid,
            ${customer.id}::uuid,
            ${input.serviceId}::uuid,
            ${chosen.staffId}::uuid,
            ${chosen.resourceId}::uuid,
            'confirmed',
            ${busyStart.toISOString()}::timestamptz,
            ${busyEnd.toISOString()}::timestamptz,
            ${confirmedStart.toISOString()}::timestamptz,
            ${serviceEnd.toISOString()}::timestamptz,
            ${preview.computed.minutes},
            ${preview.computed.bufferBeforeMinutes},
            ${preview.computed.bufferAfterMinutes},
            ${preview.computed.priceMinor},
            ${tenant.currency.trim()},
            ${tx.json(preview.computed.values)},
            ${preview.catalog.service.name},
            ${attendantName(chosen)},
            ${input.source},
            ${input.idempotencyKey},
            ${hash},
            ${input.actorUserId ?? null}::uuid
          )
          returning id
        `;
        const appointmentId = appointments[0]?.id;
        if (!appointmentId) throw new Error("appointment_missing");
        await tx`
          insert into idempotency_keys (tenant_id, key, request_hash, appointment_id)
          values (${tenant.id}::uuid, ${input.idempotencyKey}, ${hash}, ${appointmentId}::uuid)
        `;
        await tx`
          insert into appointment_events (tenant_id, appointment_id, type, actor_type, actor_user_id, payload)
          values (
            ${tenant.id}::uuid,
            ${appointmentId}::uuid,
            'created',
            ${input.source === "public_link" ? "customer" : input.source},
            ${input.actorUserId ?? null}::uuid,
            ${tx.json({ start: confirmedStart.toISOString() })}
          )
        `;
        const token = signAppointmentToken({
          appointmentId,
          tenantId: tenant.id,
          serviceEndsAt: serviceEnd,
        });
        const env = loadWebEnv();
        await enqueueAppointmentJobs(tx, {
          tenantId: tenant.id,
          appointmentId,
          kinds: ["confirmation", "reminder", "post_appointment"],
          scheduleGeneration: 1,
          toPhone: phone,
          maxAttempts: preview.features.whatsapp_retry_max_attempts,
          vars: appointmentVars({
            businessName: tenant.name,
            serviceName: preview.catalog.service.name,
            attendantName: attendantName(chosen),
            serviceStartsAt: confirmedStart,
            priceMinor: preview.computed.priceMinor,
            currency: tenant.currency.trim(),
            zone: tenant.timezone,
            manageUrl: `${env.APP_BASE_URL}/t/${tenant.slug}/cita/${token}`,
            customerName: input.customerName,
          }),
          serviceStartsAt: confirmedStart,
          serviceEndsAt: serviceEnd,
        });
        return appointmentId;
      });
      return loadAppointmentPayload(tenant.id, created, 201);
    } catch (error) {
      if (error instanceof BookingError && error.code === "SLOT_TAKEN") {
        lastTaken = true;
        if (input.staffId || input.resourceId) throw error;
        continue;
      }
      const message = error instanceof Error ? error.message : "";
      if (message.includes("capacity_exceeded") || message.includes("appointments_staff_no_overlap") || message.includes("23P01")) {
        lastTaken = true;
        if (input.staffId || input.resourceId) {
          throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
        }
        continue;
      }
      throw error;
    }
  }
  throw new BookingError("SLOT_TAKEN", lastTaken ? "Ese horario acaba de ocuparse." : "Ese horario acaba de ocuparse.");
}

async function confirmedMinutes(
  tx: DbTx,
  tenantId: string,
  candidate: Candidate,
  dayStart: Date,
  dayEnd: Date,
): Promise<number> {
  const rows = await tx<{ minutes: number }[]>`
    select coalesce(sum(duration_minutes), 0)::int as minutes
    from appointments
    where tenant_id = ${tenantId}::uuid
      and status = 'confirmed'
      and service_starts_at >= ${dayStart.toISOString()}::timestamptz
      and service_starts_at < ${dayEnd.toISOString()}::timestamptz
      and (
        (${candidate.staffId}::uuid is not null and staff_id = ${candidate.staffId}::uuid)
        or (${candidate.resourceId}::uuid is not null and resource_id = ${candidate.resourceId}::uuid)
      )
  `;
  return rows[0]?.minutes ?? 0;
}

async function createRequestedAppointment(input: {
  tenantId: string;
  serviceId: string;
  attributes: Record<string, AttributeValue>;
  staffId?: string | null;
  resourceId?: string | null;
  customerName: string;
  idempotencyKey: string;
  phone: string;
  start: Date | null;
  hash: string;
}) {
  const created = await withDbContext(appSql(), { tenantId: input.tenantId }, async (tx) => {
    const tenant = await loadTenantById(tx, input.tenantId);
    const features = await loadEffectiveEntitlements(tx, tenant.id);
    const license = await loadLicense(tx, tenant);
    assertPublicBookable(tenant, license, features);
    if (!features?.assisted_booking) {
      throw new BookingError("PLAN_LIMIT", "El plan no permite reserva asistida.", 403);
    }
    const catalog = await loadServiceCatalog(tx, tenant.id, input.serviceId, features);
    const computed = computeOrThrow(catalog.service, catalog, input.attributes);
    const customers = await tx<{ id: string; public_blocked: boolean }[]>`
      insert into customers (tenant_id, phone_e164, name)
      values (${tenant.id}::uuid, ${input.phone}, ${input.customerName})
      on conflict (tenant_id, phone_e164) do update set name = excluded.name, updated_at = now()
      returning id, public_blocked
    `;
    const customer = customers[0];
    if (!customer) throw new Error("customer_missing");
    const settings = await loadSettings(tx, tenant.id);
    if (customer.public_blocked && features.noshow_policies && settings.noshow_action === "block_public") {
      throw new BookingError("CUSTOMER_BLOCKED", "No se puede reservar con ese teléfono.");
    }
    const appointments = await tx<{ id: string }[]>`
      insert into appointments (
        tenant_id, customer_id, service_id, staff_id, resource_id, status,
        starts_at, ends_at, service_starts_at, service_ends_at, preferred_starts_at, duration_minutes,
        buffer_before_minutes, buffer_after_minutes, price_minor, currency, attributes,
        service_name, attendant_name, source, idempotency_key, request_hash
      ) values (
        ${tenant.id}::uuid,
        ${customer.id}::uuid,
        ${input.serviceId}::uuid,
        ${input.staffId ?? null}::uuid,
        ${input.resourceId ?? null}::uuid,
        'requested',
        null, null, null, null,
        ${input.start ? input.start.toISOString() : null}::timestamptz,
        ${computed.minutes},
        ${computed.bufferBeforeMinutes},
        ${computed.bufferAfterMinutes},
        ${computed.priceMinor},
        ${tenant.currency.trim()},
        ${tx.json(computed.values)},
        ${catalog.service.name},
        'A confirmar',
        'public_link',
        ${input.idempotencyKey},
        ${input.hash}
      )
      returning id
    `;
    const appointmentId = appointments[0]?.id;
    if (!appointmentId) throw new Error("appointment_missing");
    await tx`
      insert into idempotency_keys (tenant_id, key, request_hash, appointment_id)
      values (${tenant.id}::uuid, ${input.idempotencyKey}, ${input.hash}, ${appointmentId}::uuid)
    `;
    await tx`
      insert into appointment_events (tenant_id, appointment_id, type, actor_type, payload)
      values (
        ${tenant.id}::uuid,
        ${appointmentId}::uuid,
        'requested',
        'customer',
        ${tx.json({ preferredStart: input.start ? input.start.toISOString() : null })}
      )
    `;
    return appointmentId;
  });
  return loadAppointmentPayload(input.tenantId, created, 201);
}

export async function loadAppointmentPayload(tenantId: string, appointmentId: string, status = 200) {
  return withDbContext(appSql(), { tenantId }, async (tx) => {
    const rows = await tx<
      {
        id: string;
        status: string;
        service_id: string;
        staff_id: string | null;
        resource_id: string | null;
        service_name: string;
        attendant_name: string;
        service_starts_at: Date | null;
        service_ends_at: Date | null;
        preferred_starts_at: Date | null;
        price_minor: number;
        currency: string;
        duration_minutes: number;
        schedule_generation: number;
      }[]
    >`
      select id, status, service_id, staff_id, resource_id, service_name, attendant_name, service_starts_at, service_ends_at,
             preferred_starts_at, price_minor, currency, duration_minutes, schedule_generation
      from appointments where id = ${appointmentId}::uuid
    `;
    const row = rows[0];
    if (!row) throw new BookingError("NOT_FOUND", "No encontramos eso.");
    const tenant = await loadTenantById(tx, tenantId);
    const tokenEnd = row.service_ends_at
      ? new Date(row.service_ends_at)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const token = signAppointmentToken({
      appointmentId: row.id,
      tenantId,
      serviceEndsAt: tokenEnd,
    });
    return {
      httpStatus: status,
      body: {
        id: row.id,
        status: row.status,
        slug: tenant.slug,
        serviceId: row.service_id,
        staffId: row.staff_id,
        resourceId: row.resource_id,
        serviceName: row.service_name,
        attendantName: row.attendant_name,
        start: row.service_starts_at ? new Date(row.service_starts_at).toISOString() : null,
        end: row.service_ends_at ? new Date(row.service_ends_at).toISOString() : null,
        preferredStart: row.preferred_starts_at ? new Date(row.preferred_starts_at).toISOString() : null,
        priceMinor: row.price_minor,
        currency: row.currency.trim(),
        durationMinutes: row.duration_minutes,
        manageToken: token,
      },
    };
  });
}

export async function cancelAppointment(input: {
  tenantId: string;
  appointmentId: string;
  actor: "customer" | "admin" | "staff" | "super_admin";
  actorUserId?: string | null;
  now?: Date;
}) {
  await withDbContext(appSql(), { tenantId: input.tenantId, userId: input.actorUserId }, async (tx) => {
    const rows = await tx<
      {
        id: string;
        status: string;
        service_starts_at: Date | null;
        service_ends_at: Date | null;
        service_name: string;
        attendant_name: string;
        price_minor: number;
        currency: string;
        customer_id: string;
        schedule_generation: number;
      }[]
    >`select * from appointments where id = ${input.appointmentId}::uuid for update`;
    const appointment = rows[0];
    if (!appointment) throw new BookingError("NOT_FOUND", "No encontramos eso.");
    if (appointment.status !== "confirmed" && appointment.status !== "requested") {
      throw new BookingError("APPOINTMENT_NOT_ACTIVE", "Ese turno ya no está activo.");
    }
    const settings = await loadSettings(tx, input.tenantId);
    const now = input.now ?? new Date();
    if (
      appointment.status === "confirmed" &&
      input.actor === "customer" &&
      appointment.service_starts_at &&
      now > new Date(new Date(appointment.service_starts_at).getTime() - settings.cancel_min_lead_minutes * 60_000)
    ) {
      throw new BookingError("CANCEL_WINDOW_CLOSED", "Ya no se puede cancelar este turno.");
    }
    const cancelledBy = input.actor === "super_admin" ? "admin" : input.actor;
    await tx`
      update appointments
      set status = 'cancelled', cancelled_at = now(), cancelled_by = ${cancelledBy}, updated_at = now()
      where id = ${appointment.id}::uuid
    `;
    await tx`
      insert into appointment_events (tenant_id, appointment_id, type, actor_type, actor_user_id, payload)
      values (
        ${input.tenantId}::uuid,
        ${appointment.id}::uuid,
        'cancelled',
        ${input.actor},
        ${input.actorUserId ?? null}::uuid,
        ${tx.json({})}
      )
    `;
    await tx`
      update notification_jobs
      set status = 'cancelled', updated_at = now()
      where appointment_id = ${appointment.id}::uuid
        and kind in ('reminder', 'post_appointment')
        and status in ('pending', 'sending')
    `;
    if (appointment.status === "confirmed" && appointment.service_starts_at && appointment.service_ends_at) {
      const tenant = await loadTenantById(tx, input.tenantId);
      const customer = await tx<{ phone_e164: string; name: string }[]>`
        select phone_e164, name from customers where id = ${appointment.customer_id}::uuid
      `;
      const features = await loadEffectiveEntitlements(tx, input.tenantId);
      const token = signAppointmentToken({
        appointmentId: appointment.id,
        tenantId: input.tenantId,
        serviceEndsAt: new Date(appointment.service_ends_at),
      });
      const env = loadWebEnv();
      await enqueueAppointmentJobs(tx, {
        tenantId: input.tenantId,
        appointmentId: appointment.id,
        kinds: ["cancellation"],
        scheduleGeneration: appointment.schedule_generation,
        toPhone: customer[0]?.phone_e164 ?? "",
        maxAttempts: features?.whatsapp_retry_max_attempts ?? 5,
        vars: appointmentVars({
          businessName: tenant.name,
          serviceName: appointment.service_name,
          attendantName: appointment.attendant_name,
          serviceStartsAt: new Date(appointment.service_starts_at),
          priceMinor: appointment.price_minor,
          currency: appointment.currency.trim(),
          zone: tenant.timezone,
          manageUrl: `${env.APP_BASE_URL}/t/${tenant.slug}/cita/${token}`,
          customerName: customer[0]?.name ?? "",
        }),
        serviceStartsAt: new Date(appointment.service_starts_at),
        serviceEndsAt: new Date(appointment.service_ends_at),
      });
    }
  });
  return loadAppointmentPayload(input.tenantId, input.appointmentId);
}

export async function rescheduleAppointment(input: {
  tenantId: string;
  appointmentId: string;
  start: string;
  staffId?: string | null;
  resourceId?: string | null;
  attributes?: Record<string, AttributeValue>;
  actor: "customer" | "admin" | "staff" | "super_admin";
  actorUserId?: string | null;
  now?: Date;
}) {
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");

  await withDbContext(appSql(), { tenantId: input.tenantId, userId: input.actorUserId }, async (tx) => {
    const rows = await tx<
      {
        id: string;
        status: string;
        service_id: string;
        staff_id: string | null;
        resource_id: string | null;
        customer_id: string;
        attributes: Record<string, AttributeValue>;
        price_minor: number;
        service_starts_at: Date;
        service_ends_at: Date;
        schedule_generation: number;
        service_name: string;
      }[]
    >`select * from appointments where id = ${input.appointmentId}::uuid for update`;
    const appointment = rows[0];
    if (!appointment) throw new BookingError("NOT_FOUND", "No encontramos eso.");
    if (appointment.status !== "confirmed") {
      throw new BookingError("APPOINTMENT_NOT_ACTIVE", "Ese turno ya no está activo.");
    }
    const tenant = await loadTenantById(tx, input.tenantId);
    const settings = await loadSettings(tx, input.tenantId);
    const features = await loadEffectiveEntitlements(tx, input.tenantId);
    if (!features) throw new BookingError("LICENSE_INACTIVE", "La licencia no permite reprogramar.");
    const now = input.now ?? new Date();
    if (
      input.actor === "customer" &&
      now > new Date(new Date(appointment.service_starts_at).getTime() - settings.reschedule_min_lead_minutes * 60_000)
    ) {
      throw new BookingError("CANCEL_WINDOW_CLOSED", "Ya no se puede reprogramar este turno.");
    }
    if (start < now) throw new BookingError("VALIDATION_ERROR", "El nuevo horario tiene que ser futuro.");
    if (input.actor !== "admin" && input.actor !== "super_admin") {
      if (start < new Date(now.getTime() + settings.min_lead_minutes * 60_000)) {
        throw new BookingError("VALIDATION_ERROR", "El nuevo horario no respeta la anticipación mínima.");
      }
    }

    const nextAttributes = input.attributes ?? appointment.attributes;
    const catalog = await loadServiceCatalog(tx, input.tenantId, appointment.service_id, features);
    const computed = computeOrThrow(catalog.service, catalog, nextAttributes);
    const attributesChanged = JSON.stringify(nextAttributes) !== JSON.stringify(appointment.attributes);
    const priceMinor = attributesChanged ? computed.priceMinor : appointment.price_minor;
    const staffId = input.staffId === undefined ? appointment.staff_id : input.staffId;
    const resourceId = input.resourceId === undefined ? appointment.resource_id : input.resourceId;
    const date = DateTime.fromJSDate(start, { zone: "utc" }).setZone(tenant.timezone).toISODate();
    if (!date) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");
    const candidates = await resolveCandidates(tx, {
      tenant,
      service: catalog.service,
      settings,
      date,
      staffId,
      resourceId,
      anyMode: !staffId && !resourceId,
    });
    const chosen = candidates[0];
    if (!chosen) throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    if (chosen.staffId) await tx`select id from staff_profiles where id = ${chosen.staffId}::uuid for update`;
    if (chosen.resourceId) await tx`select id from resources where id = ${chosen.resourceId}::uuid for update`;

    const busyStart = new Date(start.getTime() - computed.bufferBeforeMinutes * 60_000);
    const serviceEnd = new Date(start.getTime() + computed.minutes * 60_000);
    const busyEnd = new Date(serviceEnd.getTime() + computed.bufferAfterMinutes * 60_000);
    if (!fitsWindows(busyStart, busyEnd, date, tenant.timezone, chosen.windows)) {
      throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    }
    const busy = await busyFor(tx, tenant.id, chosen.staffId, chosen.resourceId, appointment.id);
    const slot = { start, label: "", serviceEnd, busyStart, busyEnd };
    if (chosen.staffId && !slotIsOpen({ slot, now, minLeadMinutes: 0, busy: busy.staff, capacity: 1 })) {
      throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    }
    if (
      chosen.resourceId &&
      !slotIsOpen({ slot, now, minLeadMinutes: 0, busy: busy.resource, capacity: chosen.capacity })
    ) {
      throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    }

    const generation = appointment.schedule_generation + 1;
    await tx`
      update appointments set
        staff_id = ${chosen.staffId}::uuid,
        resource_id = ${chosen.resourceId}::uuid,
        starts_at = ${busyStart.toISOString()}::timestamptz,
        ends_at = ${busyEnd.toISOString()}::timestamptz,
        service_starts_at = ${start.toISOString()}::timestamptz,
        service_ends_at = ${serviceEnd.toISOString()}::timestamptz,
        duration_minutes = ${computed.minutes},
        buffer_before_minutes = ${computed.bufferBeforeMinutes},
        buffer_after_minutes = ${computed.bufferAfterMinutes},
        price_minor = ${priceMinor},
        attributes = ${tx.json(computed.values)},
        attendant_name = ${attendantName(chosen)},
        schedule_generation = ${generation},
        updated_at = now()
      where id = ${appointment.id}::uuid
    `;
    await tx`
      update notification_jobs
      set status = 'cancelled', updated_at = now()
      where appointment_id = ${appointment.id}::uuid
        and kind in ('reminder', 'post_appointment')
        and status = 'pending'
    `;
    await tx`
      insert into appointment_events (tenant_id, appointment_id, type, actor_type, actor_user_id, payload)
      values (
        ${input.tenantId}::uuid,
        ${appointment.id}::uuid,
        'rescheduled',
        ${input.actor},
        ${input.actorUserId ?? null}::uuid,
        ${tx.json({
          from: new Date(appointment.service_starts_at).toISOString(),
          to: start.toISOString(),
        })}
      )
    `;
    const customer = await tx<{ phone_e164: string; name: string }[]>`
      select phone_e164, name from customers where id = ${appointment.customer_id}::uuid
    `;
    const token = signAppointmentToken({
      appointmentId: appointment.id,
      tenantId: input.tenantId,
      serviceEndsAt: serviceEnd,
    });
    const env = loadWebEnv();
    await enqueueAppointmentJobs(tx, {
      tenantId: input.tenantId,
      appointmentId: appointment.id,
      kinds: ["reschedule", "reminder", "post_appointment"],
      scheduleGeneration: generation,
      toPhone: customer[0]?.phone_e164 ?? "",
      maxAttempts: features.whatsapp_retry_max_attempts,
      vars: appointmentVars({
        businessName: tenant.name,
        serviceName: appointment.service_name,
        attendantName: attendantName(chosen),
        serviceStartsAt: start,
        priceMinor,
        currency: tenant.currency.trim(),
        zone: tenant.timezone,
        manageUrl: `${env.APP_BASE_URL}/t/${tenant.slug}/cita/${token}`,
        customerName: customer[0]?.name ?? "",
      }),
      serviceStartsAt: start,
      serviceEndsAt: serviceEnd,
    });
  });
  return loadAppointmentPayload(input.tenantId, input.appointmentId);
}

export async function confirmRequestedAppointment(input: {
  tenantId: string;
  appointmentId: string;
  start: string;
  staffId?: string | null;
  resourceId?: string | null;
  actor: "admin" | "staff" | "super_admin";
  actorUserId?: string | null;
}) {
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");

  await withDbContext(appSql(), { tenantId: input.tenantId, userId: input.actorUserId }, async (tx) => {
    const rows = await tx<
      {
        id: string;
        status: string;
        service_id: string;
        customer_id: string;
        attributes: Record<string, AttributeValue>;
        price_minor: number;
      }[]
    >`select id, status, service_id, customer_id, attributes, price_minor from appointments where id = ${input.appointmentId}::uuid for update`;
    const appointment = rows[0];
    if (!appointment) throw new BookingError("NOT_FOUND", "No encontramos eso.");
    if (appointment.status !== "requested") {
      throw new BookingError("APPOINTMENT_NOT_ACTIVE", "Ese pedido ya no está pendiente.");
    }
    const tenant = await loadTenantById(tx, input.tenantId);
    const settings = await loadSettings(tx, input.tenantId);
    const features = await loadEffectiveEntitlements(tx, input.tenantId);
    if (!features) throw new BookingError("LICENSE_INACTIVE", "La licencia no permite confirmar.");
    const catalog = await loadServiceCatalog(tx, input.tenantId, appointment.service_id, features);
    const computed = computeOrThrow(catalog.service, catalog, appointment.attributes);
    const date = DateTime.fromJSDate(start, { zone: "utc" }).setZone(tenant.timezone).toISODate();
    if (!date) throw new BookingError("VALIDATION_ERROR", "Inicio inválido.");
    const candidates = await resolveCandidates(tx, {
      tenant,
      service: catalog.service,
      settings,
      date,
      staffId: input.staffId,
      resourceId: input.resourceId,
      anyMode: !input.staffId && !input.resourceId,
    });
    const chosen = candidates[0];
    if (!chosen) throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    if (chosen.staffId) await tx`select id from staff_profiles where id = ${chosen.staffId}::uuid for update`;
    if (chosen.resourceId) await tx`select id from resources where id = ${chosen.resourceId}::uuid for update`;
    const busyStart = new Date(start.getTime() - computed.bufferBeforeMinutes * 60_000);
    const serviceEnd = new Date(start.getTime() + computed.minutes * 60_000);
    const busyEnd = new Date(serviceEnd.getTime() + computed.bufferAfterMinutes * 60_000);
    if (!fitsWindows(busyStart, busyEnd, date, tenant.timezone, chosen.windows)) {
      throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    }
    const busy = await busyFor(tx, tenant.id, chosen.staffId, chosen.resourceId, appointment.id);
    const slot = { start, label: "", serviceEnd, busyStart, busyEnd };
    if (chosen.staffId && !slotIsOpen({ slot, now: new Date(), minLeadMinutes: 0, busy: busy.staff, capacity: 1 })) {
      throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    }
    if (
      chosen.resourceId &&
      !slotIsOpen({ slot, now: new Date(), minLeadMinutes: 0, busy: busy.resource, capacity: chosen.capacity })
    ) {
      throw new BookingError("SLOT_TAKEN", "Ese horario acaba de ocuparse.");
    }
    await tx`
      update appointments set
        status = 'confirmed',
        staff_id = ${chosen.staffId}::uuid,
        resource_id = ${chosen.resourceId}::uuid,
        starts_at = ${busyStart.toISOString()}::timestamptz,
        ends_at = ${busyEnd.toISOString()}::timestamptz,
        service_starts_at = ${start.toISOString()}::timestamptz,
        service_ends_at = ${serviceEnd.toISOString()}::timestamptz,
        duration_minutes = ${computed.minutes},
        buffer_before_minutes = ${computed.bufferBeforeMinutes},
        buffer_after_minutes = ${computed.bufferAfterMinutes},
        price_minor = ${computed.priceMinor},
        attendant_name = ${attendantName(chosen)},
        updated_at = now()
      where id = ${appointment.id}::uuid
    `;
    await tx`
      insert into appointment_events (tenant_id, appointment_id, type, actor_type, actor_user_id, payload)
      values (
        ${input.tenantId}::uuid,
        ${appointment.id}::uuid,
        'created',
        ${input.actor},
        ${input.actorUserId ?? null}::uuid,
        ${tx.json({ start: start.toISOString() })}
      )
    `;
    const customer = await tx<{ phone_e164: string; name: string }[]>`
      select phone_e164, name from customers where id = ${appointment.customer_id}::uuid
    `;
    const token = signAppointmentToken({
      appointmentId: appointment.id,
      tenantId: input.tenantId,
      serviceEndsAt: serviceEnd,
    });
    const env = loadWebEnv();
    await enqueueAppointmentJobs(tx, {
      tenantId: input.tenantId,
      appointmentId: appointment.id,
      kinds: ["confirmation", "reminder", "post_appointment"],
      scheduleGeneration: 1,
      toPhone: customer[0]?.phone_e164 ?? "",
      maxAttempts: features.whatsapp_retry_max_attempts,
      vars: appointmentVars({
        businessName: tenant.name,
        serviceName: catalog.service.name,
        attendantName: attendantName(chosen),
        serviceStartsAt: start,
        priceMinor: computed.priceMinor,
        currency: tenant.currency.trim(),
        zone: tenant.timezone,
        manageUrl: `${env.APP_BASE_URL}/t/${tenant.slug}/cita/${token}`,
        customerName: customer[0]?.name ?? "",
      }),
      serviceStartsAt: start,
      serviceEndsAt: serviceEnd,
    });
  });
  return loadAppointmentPayload(input.tenantId, input.appointmentId);
}
