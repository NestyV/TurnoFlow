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
  capacity: z.number().int().min(1).optional(),
  seats: z.number().int().min(1).nullable().optional(),
  bookable: z.boolean().optional(),
  acceptsAny: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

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
    if (parsed.data.bookable === true && loaded.features.resource_limit !== null) {
      const blocked = await withCatalogTx(loaded.access, async (tx) => {
        const current = await tx<{ bookable: boolean }[]>`select bookable from resources where id = ${id}::uuid`;
        if (!current[0] || current[0].bookable) return false;
        const count = await tx<{ n: number }[]>`select count(*)::int as n from resources where bookable = true`;
        return (count[0]?.n ?? 0) >= loaded.features.resource_limit!;
      });
      if (blocked) return planLimit("El plan no permite más recursos reservables.");
    }
    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        update resources set
          name = coalesce(${parsed.data.name ?? null}, name),
          capacity = coalesce(${parsed.data.capacity ?? null}, capacity),
          seats = case when ${parsed.data.seats !== undefined} then ${parsed.data.seats ?? null} else seats end,
          bookable = coalesce(${parsed.data.bookable ?? null}, bookable),
          accepts_any = coalesce(${parsed.data.acceptsAny ?? null}, accepts_any),
          sort_order = coalesce(${parsed.data.sortOrder ?? null}, sort_order)
        where id = ${id}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!updated) return notFound();
    await writeSupportAudit(loaded.access, "update", "resource", id, { id });
    return Response.json({ id });
  } catch (error) {
    logEvent("web", "error", "resource_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar el recurso.", details: {} } },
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
      const rows = await tx<{ id: string }[]>`delete from resources where id = ${id}::uuid returning id`;
      return rows[0] ?? null;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "resource", id, { id });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "resource_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar el recurso.", details: {} } },
      { status: 500 },
    );
  }
}
