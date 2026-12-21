import { logEvent } from "@turnoflow/config";
import { bookingErrorResponse, parseAttributes } from "@/lib/booking-http";
import { listAvailability } from "@/lib/booking";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    const ip = clientIp(request) ?? "unknown";
    const limited = await enforceRateLimit(`availability:${ip}:${slug}`, 60, 60);
    if (limited) return limited;
    const url = new URL(request.url);
    const serviceId = url.searchParams.get("serviceId") ?? "";
    const date = url.searchParams.get("date") ?? "";
    const staffId = url.searchParams.get("staffId");
    const resourceId = url.searchParams.get("resourceId");
    const start = url.searchParams.get("start");
    let attributes = {};
    const raw = url.searchParams.get("attributes");
    if (raw) {
      try {
        attributes = parseAttributes(JSON.parse(raw));
      } catch {
        attributes = {};
      }
    }
    const payload = await listAvailability({
      slug,
      serviceId,
      date,
      attributes,
      staffId,
      resourceId,
      start,
    });
    return Response.json(payload);
  } catch (error) {
    const mapped = bookingErrorResponse(error);
    if (mapped) return mapped;
    logEvent("web", "error", "availability_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer los horarios.", details: {} } },
      { status: 500 },
    );
  }
}
