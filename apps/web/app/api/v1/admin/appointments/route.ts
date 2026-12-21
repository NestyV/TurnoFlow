import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { createAppointment } from "@/lib/booking";
import { bookingErrorResponse, parseAttributes } from "@/lib/booking-http";
import { flattenZodFields, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  serviceId: z.string().uuid(),
  attributes: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).default({}),
  staffId: z.string().uuid().nullable().optional(),
  resourceId: z.string().uuid().nullable().optional(),
  start: z.string().min(1),
  customerName: z.string().trim().min(1).max(120),
  customerPhone: z.string().trim().min(1),
});

export async function POST(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const access = await requireAdminAccess(request);
    if (access instanceof Response) return access;
    const key = request.headers.get("idempotency-key") ?? `admin-${crypto.randomUUID()}`;
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const created = await createAppointment({
      tenantId: access.tenantId,
      serviceId: parsed.data.serviceId,
      attributes: parseAttributes(parsed.data.attributes),
      staffId: parsed.data.staffId,
      resourceId: parsed.data.resourceId,
      start: parsed.data.start,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      idempotencyKey: key,
      source: access.role === "staff" ? "staff" : "admin",
      actorUserId: access.session.user.id,
    });
    return Response.json(created.body, { status: created.httpStatus });
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "admin_book_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el turno.", details: {} } },
      { status: 500 },
    );
  }
}
