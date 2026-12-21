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
  displayName: z.string().trim().min(1).max(120).optional(),
  bookable: z.boolean().optional(),
  acceptsAny: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const rows = await withCatalogTx(loaded.access, (tx) =>
      tx<{ id: string; display_name: string; bookable: boolean; accepts_any: boolean; sort_order: number }[]>`
        select id, display_name, bookable, accepts_any, sort_order
        from staff_profiles where id = ${id}::uuid
      `,
    );
    const row = rows[0];
    if (!row) return notFound();
    return Response.json({
      id: row.id,
      displayName: row.display_name,
      bookable: row.bookable,
      acceptsAny: row.accepts_any,
      sortOrder: row.sort_order,
    });
  } catch (error) {
    logEvent("web", "error", "staff_get_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el staff.", details: {} } },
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

    if (parsed.data.bookable === true && loaded.features.staff_limit !== null) {
      const blocked = await withCatalogTx(loaded.access, async (tx) => {
        const current = await tx<{ bookable: boolean }[]>`
          select bookable from staff_profiles where id = ${id}::uuid
        `;
        if (!current[0] || current[0].bookable) return false;
        const count = await tx<{ n: number }[]>`
          select count(*)::int as n from staff_profiles where bookable = true
        `;
        return (count[0]?.n ?? 0) >= loaded.features.staff_limit!;
      });
      if (blocked) return planLimit("El plan no permite más profesionales reservables.");
    }

    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        update staff_profiles set
          display_name = coalesce(${parsed.data.displayName ?? null}, display_name),
          bookable = coalesce(${parsed.data.bookable ?? null}, bookable),
          accepts_any = coalesce(${parsed.data.acceptsAny ?? null}, accepts_any),
          sort_order = coalesce(${parsed.data.sortOrder ?? null}, sort_order)
        where id = ${id}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!updated) return notFound();
    await writeSupportAudit(loaded.access, "update", "staff", id, { id });
    return Response.json({ id });
  } catch (error) {
    logEvent("web", "error", "staff_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar el staff.", details: {} } },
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
      const rows = await tx<{ membership_id: string }[]>`
        delete from staff_profiles where id = ${id}::uuid returning membership_id
      `;
      if (!rows[0]) return false;
      await tx`
        update memberships set status = 'disabled' where id = ${rows[0].membership_id}::uuid
      `;
      return true;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "staff", id, { id });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "staff_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar el staff.", details: {} } },
      { status: 500 },
    );
  }
}
