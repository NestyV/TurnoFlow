import { createHash } from "node:crypto";
import { loadWebEnv, logEvent } from "@turnoflow/config";
import { z } from "zod";
import { verifyAppointmentToken } from "@/lib/appointment-token";
import { parseJson } from "@/lib/auth";
import { rescheduleAppointment } from "@/lib/booking";
import { bookingErrorResponse, parseAttributes, requirePublicOrigin } from "@/lib/booking-http";
import { flattenZodFields, unauthorized, validationError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  start: z.string().min(1),
  staffId: z.string().uuid().nullable().optional(),
  resourceId: z.string().uuid().nullable().optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).optional(),
});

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
    const limited = await enforceRateLimit(`reschedule:${ip}:${short}`, 10, 600);
    if (limited) return limited;
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const moved = await rescheduleAppointment({
      tenantId: payload.tenantId,
      appointmentId: payload.appointmentId,
      start: parsed.data.start,
      staffId: parsed.data.staffId,
      resourceId: parsed.data.resourceId,
      attributes: parsed.data.attributes ? parseAttributes(parsed.data.attributes) : undefined,
      actor: "customer",
    });
    return Response.json(moved.body);
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "public_reschedule_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo reprogramar el turno.", details: {} } },
      { status: 500 },
    );
  }
}
