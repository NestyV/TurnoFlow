import { createHash } from "node:crypto";
import { loadWebEnv, logEvent } from "@turnoflow/config";
import { verifyAppointmentToken } from "@/lib/appointment-token";
import { cancelAppointment } from "@/lib/booking";
import { bookingErrorResponse, requirePublicOrigin } from "@/lib/booking-http";
import { unauthorized } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const env = loadWebEnv();
    const originError = requirePublicOrigin(request, new URL(env.APP_BASE_URL).origin);
    if (originError) return originError;
    const { token } = await context.params;
    const decoded = decodeURIComponent(token);
    const payload = verifyAppointmentToken(decoded);
    if (!payload) return unauthorized("El enlace no es válido.");
    const ip = clientIp(request) ?? "unknown";
    const short = createHash("sha256").update(decoded).digest("hex").slice(0, 8);
    const limited = await enforceRateLimit(`cancel:${ip}:${short}`, 10, 600);
    if (limited) return limited;
    const cancelled = await cancelAppointment({
      tenantId: payload.tenantId,
      appointmentId: payload.appointmentId,
      actor: "customer",
    });
    return Response.json(cancelled.body);
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "public_cancel_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo cancelar el turno.", details: {} } },
      { status: 500 },
    );
  }
}
