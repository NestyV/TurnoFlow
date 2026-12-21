import { BookingError } from "./booking";
import { errorResponse, type ErrorCode } from "./http";

export function bookingErrorResponse(error: unknown): Response | null {
  if (!(error instanceof BookingError)) return null;
  return errorResponse(error.code as ErrorCode, error.message, {}, error.status);
}

export function requirePublicOrigin(request: Request, expected: string): Response | null {
  const origin = request.headers.get("origin");
  if (origin && origin !== expected) {
    return errorResponse("FORBIDDEN", "No tenés permiso para hacer eso.");
  }
  return null;
}

export function parseAttributes(raw: unknown): Record<string, string | boolean | number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string | boolean | number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
      out[key] = value;
    }
  }
  return out;
}
