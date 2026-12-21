import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { notFound } from "@/lib/http";
import { requirePlatform } from "@/lib/platform";
import { tenantLicensePayload } from "@/lib/subscription";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePlatform(request);
    if (session instanceof Response) return session;
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();
    const payload = await tenantLicensePayload(id);
    if (!payload) return notFound();
    return Response.json(payload);
  } catch (error) {
    logEvent("web", "error", "platform_tenant_get_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el negocio.", details: {} } },
      { status: 500 },
    );
  }
}
