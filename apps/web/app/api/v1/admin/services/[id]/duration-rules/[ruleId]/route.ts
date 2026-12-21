import { logEvent } from "@turnoflow/config";
import { writeSupportAudit } from "@/lib/admin-access";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { notFound } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; ruleId: string }> },
) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id, ruleId } = await context.params;
    if (!isUuid(id) || !isUuid(ruleId)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        delete from service_duration_rules
        where id = ${ruleId}::uuid and service_id = ${id}::uuid
        returning id
      `;
      return rows[0] ?? null;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "service_duration_rule", ruleId, { id: ruleId });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "duration_rule_delete_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar la regla.", details: {} } },
      { status: 500 },
    );
  }
}
