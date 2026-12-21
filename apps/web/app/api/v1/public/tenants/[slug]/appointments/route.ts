import { loadWebEnv, logEvent } from "@turnoflow/config";
import { z } from "zod";
import { parseJson } from "@/lib/auth";
import { createAppointment } from "@/lib/booking";
import { bookingErrorResponse, parseAttributes, requirePublicOrigin } from "@/lib/booking-http";
import { flattenZodFields, validationError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  serviceId: z.string().uuid(),
  attributes: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).default({}),
  staffId: z.string().uuid().nullable().optional(),
  resourceId: z.string().uuid().nullable().optional(),
  start: z.string().min(1).optional(),
  customerName: z.string().trim().min(1).max(120),
  customerPhone: z.string().trim().min(1),
});

const KEY = /^[A-Za-z0-9_-]{8,80}$/;

export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const env = loadWebEnv();
    const originError = requirePublicOrigin(request, new URL(env.APP_BASE_URL).origin);
    if (originError) return originError;
    const { slug } = await context.params;
    const ip = clientIp(request) ?? "unknown";
    const limited = await enforceRateLimit(`book:${ip}:${slug}`, 10, 600);
    if (limited) return limited;
    const key = request.headers.get("idempotency-key") ?? "";
    if (!KEY.test(key)) return validationError({ idempotencyKey: ["Falta Idempotency-Key."] });
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const created = await createAppointment({
      slug,
      serviceId: parsed.data.serviceId,
      attributes: parseAttributes(parsed.data.attributes),
      staffId: parsed.data.staffId,
      resourceId: parsed.data.resourceId,
      start: parsed.data.start,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      idempotencyKey: key,
      source: "public_link",
    });
    return Response.json(created.body, { status: created.httpStatus });
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "public_book_failed", {
      error: error instanceof Error ? error.message.slice(0, 200) : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el turno.", details: {} } },
      { status: 500 },
    );
  }
}
