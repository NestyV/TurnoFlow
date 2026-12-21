import { logEvent } from "@turnoflow/config";
import { writeSupportAudit } from "@/lib/admin-access";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { requireMutationOrigin } from "@/lib/origin";
import { applyVerticalTemplate } from "@/lib/vertical-templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const applied = await withCatalogTx(loaded.access, (tx) =>
      applyVerticalTemplate(tx, loaded.access.tenantId, loaded.features),
    );
    if (applied) {
      await writeSupportAudit(loaded.access, "create", "vertical_template", loaded.access.tenantId, {
        applied: true,
      });
    }
    return Response.json({ applied });
  } catch (error) {
    logEvent("web", "error", "vertical_template_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo aplicar la plantilla.", details: {} } },
      { status: 500 },
    );
  }
}
