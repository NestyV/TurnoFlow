import { logEvent } from "@turnoflow/config";
import { requireCatalogAccess } from "@/lib/catalog-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    return Response.json({ features: loaded.features });
  } catch (error) {
    logEvent("web", "error", "entitlements_get_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer los entitlements.", details: {} } },
      { status: 500 },
    );
  }
}
