import type { DbTx } from "@turnoflow/db";
import type { PlanFeatures } from "./entitlements";

type Vertical = "lavadero" | "clinica" | "laboratorio" | "barberia" | "restaurante" | "otro";

const LABELS: Record<Vertical, string> = {
  barberia: "Te atiende",
  lavadero: "Box",
  clinica: "Profesional",
  laboratorio: "Puesto",
  restaurante: "Mesa",
  otro: "Te atiende",
};

export async function applyVerticalTemplate(
  tx: DbTx,
  tenantId: string,
  features: PlanFeatures,
): Promise<boolean> {
  const existing = await tx<{ n: number }[]>`
    select count(*)::int as n from services where tenant_id = ${tenantId}::uuid
  `;
  if ((existing[0]?.n ?? 0) > 0) return false;

  const tenants = await tx<{ vertical: Vertical }[]>`
    select vertical from tenants where id = ${tenantId}::uuid
  `;
  const vertical = tenants[0]?.vertical ?? "otro";
  await tx`
    update tenant_settings set attendant_label = ${LABELS[vertical]}
    where tenant_id = ${tenantId}::uuid
  `;

  if (vertical === "barberia") {
    await insertService(tx, tenantId, "Corte", 30, 0, "staff");
  } else if (vertical === "clinica") {
    await insertService(tx, tenantId, "Consulta", 20, 0, "staff");
  } else if (vertical === "otro") {
    await insertService(tx, tenantId, "Turno", 30, 0, "staff");
  } else if (vertical === "lavadero") {
    await ensureResource(tx, tenantId, "Box 1", null);
    const serviceId = await insertService(tx, tenantId, "Lavado exterior", 30, 800000, "resource");
    if (features.duration_mode === "params" || features.duration_mode === "advanced") {
      const vehicle = await insertAttribute(tx, tenantId, serviceId, "vehicle_type", "Tipo de vehículo", "enum", "plus", true);
      await insertOption(tx, tenantId, vehicle, "sedan", "Sedán", 0, 0, 0);
      await insertOption(tx, tenantId, vehicle, "suv", "SUV", 15, 200000, 1);
      await insertOption(tx, tenantId, vehicle, "pickup", "Pickup", 20, 250000, 2);
      const engine = await insertAttribute(tx, tenantId, serviceId, "engine_wash", "Lavado de motor", "boolean", "plus", false);
      await insertOption(tx, tenantId, engine, "true", "Sí", 20, 300000, 0);
    }
  } else if (vertical === "laboratorio") {
    await ensureResource(tx, tenantId, "Puesto 1", null);
    const serviceId = await insertService(tx, tenantId, "Extracción", 15, 0, "resource");
    const attr = await insertAttribute(tx, tenantId, serviceId, "study_type", "Tipo de estudio", "enum", "basic", false);
    await insertOption(tx, tenantId, attr, "standard", "Estándar", 0, 0, 0);
  } else if (vertical === "restaurante") {
    await ensureResource(tx, tenantId, "Mesa 1", 4);
    const serviceId = await insertService(tx, tenantId, "Mesa", 90, 0, "resource");
    await tx`
      insert into service_attributes (
        tenant_id, service_id, key, label, value_type, tier, required, min_int, max_int
      ) values (
        ${tenantId}::uuid, ${serviceId}::uuid, 'party_size', 'Comensales', 'integer', 'basic', true, 1, 20
      )
    `;
  }
  return true;
}

async function insertService(
  tx: DbTx,
  tenantId: string,
  name: string,
  minutes: number,
  price: number,
  mode: string,
): Promise<string> {
  const rows = await tx<{ id: string }[]>`
    insert into services (
      tenant_id, name, base_duration_minutes, base_price_minor, assignment_mode
    ) values (
      ${tenantId}::uuid, ${name}, ${minutes}, ${price}, ${mode}
    )
    returning id
  `;
  const id = rows[0]?.id;
  if (!id) throw new Error("service_missing");
  return id;
}

async function ensureResource(tx: DbTx, tenantId: string, name: string, seats: number | null): Promise<void> {
  const rows = await tx<{ n: number }[]>`
    select count(*)::int as n from resources where tenant_id = ${tenantId}::uuid
  `;
  if ((rows[0]?.n ?? 0) > 0) return;
  await tx`
    insert into resources (tenant_id, name, seats)
    values (${tenantId}::uuid, ${name}, ${seats})
  `;
}

async function insertAttribute(
  tx: DbTx,
  tenantId: string,
  serviceId: string,
  key: string,
  label: string,
  valueType: string,
  tier: string,
  required: boolean,
): Promise<string> {
  const rows = await tx<{ id: string }[]>`
    insert into service_attributes (
      tenant_id, service_id, key, label, value_type, tier, required
    ) values (
      ${tenantId}::uuid, ${serviceId}::uuid, ${key}, ${label}, ${valueType}, ${tier}, ${required}
    )
    returning id
  `;
  const id = rows[0]?.id;
  if (!id) throw new Error("attribute_missing");
  return id;
}

async function insertOption(
  tx: DbTx,
  tenantId: string,
  attributeId: string,
  value: string,
  label: string,
  minutes: number,
  price: number,
  sort: number,
): Promise<void> {
  await tx`
    insert into service_attribute_options (
      tenant_id, attribute_id, value, label, duration_delta_minutes, price_delta_minor, sort_order
    ) values (
      ${tenantId}::uuid, ${attributeId}::uuid, ${value}, ${label}, ${minutes}, ${price}, ${sort}
    )
  `;
}
