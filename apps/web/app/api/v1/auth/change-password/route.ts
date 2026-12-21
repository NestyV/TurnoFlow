import { logEvent } from "@turnoflow/config";
import { changePassword } from "@/lib/auth";
import { errorResponse } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    return await changePassword(request);
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "change_password_failed", { error: message });
    return errorResponse("INTERNAL", "No se pudo cambiar la contraseña.");
  }
}
