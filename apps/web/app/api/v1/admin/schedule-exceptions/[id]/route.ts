import { logEvent } from "@turnoflow/config";
import { writeSupportAudit } from "@/lib/admin-access";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { notFound } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        delete from schedule_exceptions where id = ${id}::uuid returning id
      `;
      return rows[0] ?? null;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "schedule_exception", id, { id });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "exception_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar la excepción.", details: {} } },
      { status: 500 },
    );
  }
}
