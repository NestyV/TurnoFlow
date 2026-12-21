import { logEvent } from "@turnoflow/config";
import { me } from "@/lib/auth";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    return await me(request);
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "me_failed", { error: message });
    return errorResponse("INTERNAL", "No se pudo leer la sesión.");
  }
}
