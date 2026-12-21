import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { attributeTierAllowed } from "@/lib/entitlements";
import { flattenZodFields, notFound, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  required: z.boolean().optional(),
  tier: z.enum(["basic", "plus", "full"]).optional(),
  minInt: z.number().int().nullable().optional(),
  maxInt: z.number().int().nullable().optional(),
  sortOrder: z.number().int().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; attributeId: string }> },
) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id, attributeId } = await context.params;
    if (!isUuid(id) || !isUuid(attributeId)) return notFound();
    const parsed = patchSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (parsed.data.tier && !attributeTierAllowed(parsed.data.tier, loaded.features.duration_mode)) {
      return planLimit("El plan no permite ese tipo de atributo.");
    }
    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        update service_attributes set
          label = coalesce(${parsed.data.label ?? null}, label),
          required = coalesce(${parsed.data.required ?? null}, required),
          tier = coalesce(${parsed.data.tier ?? null}, tier),
          min_int = case when ${parsed.data.minInt !== undefined} then ${parsed.data.minInt ?? null} else min_int end,
          max_int = case when ${parsed.data.maxInt !== undefined} then ${parsed.data.maxInt ?? null} else max_int end,
          sort_order = coalesce(${parsed.data.sortOrder ?? null}, sort_order)
        where id = ${attributeId}::uuid and service_id = ${id}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!updated) return notFound();
    await writeSupportAudit(loaded.access, "update", "service_attribute", attributeId, { id: attributeId });
    return Response.json({ id: attributeId });
  } catch (error) {
    logEvent("web", "error", "attribute_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar el atributo.", details: {} } },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; attributeId: string }> },
) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id, attributeId } = await context.params;
    if (!isUuid(id) || !isUuid(attributeId)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const exists = await tx<{ id: string }[]>`
        select id from service_attributes where id = ${attributeId}::uuid and service_id = ${id}::uuid
      `;
      if (!exists[0]) return false;
      await tx`delete from service_attribute_options where attribute_id = ${attributeId}::uuid`;
      await tx`delete from service_attributes where id = ${attributeId}::uuid`;
      return true;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "service_attribute", attributeId, { id: attributeId });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "attribute_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar el atributo.", details: {} } },
      { status: 500 },
    );
  }
}
