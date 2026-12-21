import { logEvent } from "@turnoflow/config";
import { bookingErrorResponse } from "@/lib/booking-http";
import { getPublicCatalog } from "@/lib/booking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    return Response.json(await getPublicCatalog(slug));
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "public_catalog_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el catálogo.", details: {} } },
      { status: 500 },
    );
  }
}
