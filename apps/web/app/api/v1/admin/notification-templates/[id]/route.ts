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
  body: z.string().trim().min(1).max(2000),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    if (!loaded.features.whatsapp_templates_custom) {
      return planLimit("El plan no permite plantillas propias.");
    }
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const parsed = patchSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        update notification_templates
        set body = ${parsed.data.body}, updated_at = now()
        where id = ${id}::uuid and tenant_id = ${loaded.access.tenantId}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!updated) return notFound();
    await writeSupportAudit(loaded.access, "update", "notification_template", id, { id });
    return Response.json({ id });
  } catch (error) {
    logEvent("web", "error", "template_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar la plantilla.", details: {} } },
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
    if (!loaded.features.whatsapp_templates_custom) {
      return planLimit("El plan no permite plantillas propias.");
    }
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        delete from notification_templates
        where id = ${id}::uuid and tenant_id = ${loaded.access.tenantId}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "notification_template", id, { id });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "template_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar la plantilla.", details: {} } },
      { status: 500 },
    );
  }
}
