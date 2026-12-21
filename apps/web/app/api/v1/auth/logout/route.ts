import { logEvent } from "@turnoflow/config";
import { requireSession } from "@/lib/auth";
import { errorResponse } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { clearSessionCookie, revokeSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const session = await requireSession(request);
    if (session instanceof Response) return session;
    await revokeSession(session);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "set-cookie": clearSessionCookie(),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "logout_failed", { error: message });
    return errorResponse("INTERNAL", "No se pudo cerrar la sesión.");
  }
}
