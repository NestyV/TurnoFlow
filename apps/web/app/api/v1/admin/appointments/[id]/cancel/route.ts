import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/admin-access";
import { cancelAppointment } from "@/lib/booking";
import { bookingErrorResponse } from "@/lib/booking-http";
import { notFound } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const access = await requireAdminAccess(request);
    if (access instanceof Response) return access;
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();
    const cancelled = await cancelAppointment({
      tenantId: access.tenantId,
      appointmentId: id,
      actor: access.role === "staff" ? "staff" : access.role === "super_admin" ? "super_admin" : "admin",
      actorUserId: access.session.user.id,
    });
    return Response.json(cancelled.body);
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "admin_cancel_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo cancelar el turno.", details: {} } },
      { status: 500 },
    );
  }
}
