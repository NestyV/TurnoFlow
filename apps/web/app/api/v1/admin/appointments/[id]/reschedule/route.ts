import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { rescheduleAppointment } from "@/lib/booking";
import { bookingErrorResponse, parseAttributes } from "@/lib/booking-http";
import { flattenZodFields, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  start: z.string().min(1),
  staffId: z.string().uuid().nullable().optional(),
  resourceId: z.string().uuid().nullable().optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const access = await requireAdminAccess(request);
    if (access instanceof Response) return access;
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const moved = await rescheduleAppointment({
      tenantId: access.tenantId,
      appointmentId: id,
      start: parsed.data.start,
      staffId: parsed.data.staffId,
      resourceId: parsed.data.resourceId,
      attributes: parsed.data.attributes ? parseAttributes(parsed.data.attributes) : undefined,
      actor: access.role === "staff" ? "staff" : access.role === "super_admin" ? "super_admin" : "admin",
      actorUserId: access.session.user.id,
    });
    return Response.json(moved.body);
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "admin_reschedule_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo reprogramar el turno.", details: {} } },
      { status: 500 },
    );
  }
}
