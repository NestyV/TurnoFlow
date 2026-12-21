import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, notFound, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  baseDurationMinutes: z.number().int().min(5).max(720).optional(),
  basePriceMinor: z.number().int().min(0).optional(),
  bufferBeforeMinutes: z.number().int().min(0).max(180).optional(),
  bufferAfterMinutes: z.number().int().min(0).max(180).optional(),
  assignmentMode: z.enum(["staff", "resource", "staff_and_resource"]).optional(),
  allowAny: z.boolean().optional(),
  active: z.boolean().optional(),
  slotStepMinutes: z.number().int().min(5).max(60).nullable().optional(),
  sortOrder: z.number().int().optional(),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const payload = await withCatalogTx(loaded.access, async (tx) => {
      const services = await tx<
        {
          id: string;
          name: string;
          description: string;
          base_duration_minutes: number;
          base_price_minor: number;
          buffer_before_minutes: number;
          buffer_after_minutes: number;
          assignment_mode: string;
          allow_any: boolean;
          active: boolean;
          slot_step_minutes: number | null;
          sort_order: number;
        }[]
      >`select * from services where id = ${id}::uuid`;
      const service = services[0];
      if (!service) return null;
      const attributes = await tx<
        {
          id: string;
          key: string;
          label: string;
          value_type: string;
          tier: string;
          required: boolean;
          min_int: number | null;
          max_int: number | null;
        }[]
      >`select id, key, label, value_type, tier, required, min_int, max_int from service_attributes where service_id = ${id}::uuid order by sort_order`;
      const options = await tx<
        {
          id: string;
          attribute_id: string;
          value: string;
          label: string;
          duration_delta_minutes: number;
          price_delta_minor: number;
        }[]
      >`
        select o.id, o.attribute_id, o.value, o.label, o.duration_delta_minutes, o.price_delta_minor
        from service_attribute_options o
        join service_attributes a on a.id = o.attribute_id
        where a.service_id = ${id}::uuid
        order by o.sort_order
      `;
      const rules = await tx<
        { id: string; priority: number; condition: unknown; effect: string; minutes: number }[]
      >`select id, priority, condition, effect, minutes from service_duration_rules where service_id = ${id}::uuid order by priority, id`;
      return {
        id: service.id,
        name: service.name,
        description: service.description,
        baseDurationMinutes: service.base_duration_minutes,
        basePriceMinor: service.base_price_minor,
        bufferBeforeMinutes: service.buffer_before_minutes,
        bufferAfterMinutes: service.buffer_after_minutes,
        assignmentMode: service.assignment_mode,
        allowAny: service.allow_any,
        active: service.active,
        slotStepMinutes: service.slot_step_minutes,
        sortOrder: service.sort_order,
        attributes: attributes.map((attr) => ({
          id: attr.id,
          key: attr.key,
          label: attr.label,
          valueType: attr.value_type,
          tier: attr.tier,
          required: attr.required,
          minInt: attr.min_int,
          maxInt: attr.max_int,
          options: options
            .filter((option) => option.attribute_id === attr.id)
            .map((option) => ({
              id: option.id,
              value: option.value,
              label: option.label,
              durationDeltaMinutes: option.duration_delta_minutes,
              priceDeltaMinor: option.price_delta_minor,
            })),
        })),
        durationRules: rules.map((rule) => ({
          id: rule.id,
          priority: rule.priority,
          condition: rule.condition,
          effect: rule.effect,
          minutes: rule.minutes,
        })),
      };
    });
    if (!payload) return notFound();
    return Response.json(payload);
  } catch (error) {
    logEvent("web", "error", "service_get_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el servicio.", details: {} } },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const parsed = patchSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (
      !loaded.features.buffers &&
      ((parsed.data.bufferBeforeMinutes ?? 0) !== 0 || (parsed.data.bufferAfterMinutes ?? 0) !== 0)
    ) {
      return planLimit("El plan no permite buffers.");
    }
    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        update services set
          name = coalesce(${parsed.data.name ?? null}, name),
          description = coalesce(${parsed.data.description ?? null}, description),
          base_duration_minutes = coalesce(${parsed.data.baseDurationMinutes ?? null}, base_duration_minutes),
          base_price_minor = coalesce(${parsed.data.basePriceMinor ?? null}, base_price_minor),
          buffer_before_minutes = coalesce(${parsed.data.bufferBeforeMinutes ?? null}, buffer_before_minutes),
          buffer_after_minutes = coalesce(${parsed.data.bufferAfterMinutes ?? null}, buffer_after_minutes),
          assignment_mode = coalesce(${parsed.data.assignmentMode ?? null}, assignment_mode),
          allow_any = coalesce(${parsed.data.allowAny ?? null}, allow_any),
          active = coalesce(${parsed.data.active ?? null}, active),
          slot_step_minutes = case when ${parsed.data.slotStepMinutes !== undefined} then ${parsed.data.slotStepMinutes ?? null} else slot_step_minutes end,
          sort_order = coalesce(${parsed.data.sortOrder ?? null}, sort_order),
          updated_at = now()
        where id = ${id}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!updated) return notFound();
    await writeSupportAudit(loaded.access, "update", "service", id, { id });
    return Response.json({ id });
  } catch (error) {
    logEvent("web", "error", "service_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar el servicio.", details: {} } },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const exists = await tx<{ id: string }[]>`select id from services where id = ${id}::uuid`;
      if (!exists[0]) return false;
      await tx`
        delete from service_attribute_options
        where attribute_id in (select id from service_attributes where service_id = ${id}::uuid)
      `;
      await tx`delete from service_attributes where service_id = ${id}::uuid`;
      await tx`delete from service_duration_rules where service_id = ${id}::uuid`;
      await tx`delete from services where id = ${id}::uuid`;
      return true;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "service", id, { id });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "service_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar el servicio.", details: {} } },
      { status: 500 },
    );
  }
}
