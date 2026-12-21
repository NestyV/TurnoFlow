import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  durationDeltaMinutes: z.number().int().optional(),
  priceDeltaMinor: z.number().int().optional(),
  sortOrder: z.number().int().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; attributeId: string; optionId: string }> },
) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { attributeId, optionId } = await context.params;
    if (!isUuid(attributeId) || !isUuid(optionId)) return notFound();
    const parsed = patchSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        update service_attribute_options set
          label = coalesce(${parsed.data.label ?? null}, label),
          duration_delta_minutes = coalesce(${parsed.data.durationDeltaMinutes ?? null}, duration_delta_minutes),
          price_delta_minor = coalesce(${parsed.data.priceDeltaMinor ?? null}, price_delta_minor),
          sort_order = coalesce(${parsed.data.sortOrder ?? null}, sort_order)
        where id = ${optionId}::uuid and attribute_id = ${attributeId}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!updated) return notFound();
    await writeSupportAudit(loaded.access, "update", "service_attribute_option", optionId, { id: optionId });
    return Response.json({ id: optionId });
  } catch (error) {
    logEvent("web", "error", "option_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar la opción.", details: {} } },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; attributeId: string; optionId: string }> },
) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { attributeId, optionId } = await context.params;
    if (!isUuid(attributeId) || !isUuid(optionId)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        delete from service_attribute_options
        where id = ${optionId}::uuid and attribute_id = ${attributeId}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "service_attribute_option", optionId, { id: optionId });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "option_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar la opción.", details: {} } },
      { status: 500 },
    );
  }
}
