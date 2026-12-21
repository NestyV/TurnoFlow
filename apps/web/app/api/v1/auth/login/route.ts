import { logEvent } from "@turnoflow/config";
import { login } from "@/lib/auth";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    return await login(request);
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "login_failed", { error: message });
    return errorResponse("INTERNAL", "No se pudo iniciar sesión.");
  }
}
