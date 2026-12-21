import { logEvent } from "@turnoflow/config";
import { verifyAppointmentToken } from "@/lib/appointment-token";
import { loadAppointmentPayload } from "@/lib/booking";
import { bookingErrorResponse } from "@/lib/booking-http";
import { unauthorized } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const payload = verifyAppointmentToken(decodeURIComponent(token));
    if (!payload) return unauthorized("El enlace no es válido.");
    const appointment = await loadAppointmentPayload(payload.tenantId, payload.appointmentId);
    return Response.json(appointment.body);
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "public_appointment_get_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el turno.", details: {} } },
      { status: 500 },
    );
  }
}
