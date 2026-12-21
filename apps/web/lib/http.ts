export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "PLAN_LIMIT"
  | "LICENSE_INACTIVE"
  | "CUSTOMER_BLOCKED"
  | "TENANT_UNAVAILABLE"
  | "NOT_FOUND"
  | "SLOT_TAKEN"
  | "IDEMPOTENCY_CONFLICT"
  | "APPOINTMENT_NOT_ACTIVE"
  | "CANCEL_WINDOW_CLOSED"
  | "DURATION_INVALID"
  | "PRICE_INVALID"
  | "RATE_LIMITED"
  | "INTERNAL";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  PLAN_LIMIT: 403,
  LICENSE_INACTIVE: 403,
  CUSTOMER_BLOCKED: 403,
  TENANT_UNAVAILABLE: 403,
  NOT_FOUND: 404,
  SLOT_TAKEN: 409,
  IDEMPOTENCY_CONFLICT: 409,
  APPOINTMENT_NOT_ACTIVE: 409,
  CANCEL_WINDOW_CLOSED: 422,
  DURATION_INVALID: 422,
  PRICE_INVALID: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export function errorResponse(
  code: ErrorCode,
  message: string,
  details: Record<string, unknown> = {},
  status = STATUS[code],
): Response {
  return Response.json({ error: { code, message, details } }, { status });
}

export function validationError(fields: Record<string, string[]>): Response {
  return errorResponse("VALIDATION_ERROR", "Revisá los datos ingresados.", { fields });
}

export function unauthorized(message = "Tenés que iniciar sesión."): Response {
  return errorResponse("UNAUTHORIZED", message);
}

export function forbidden(message = "No tenés permiso para hacer eso."): Response {
  return errorResponse("FORBIDDEN", message);
}

export function notFound(message = "No encontramos eso."): Response {
  return errorResponse("NOT_FOUND", message);
}

export function planLimit(message = "El plan no permite eso."): Response {
  return errorResponse("PLAN_LIMIT", message);
}

export function licenseInactive(message = "La licencia no permite editar ahora."): Response {
  return errorResponse("LICENSE_INACTIVE", message);
}

export function rateLimited(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: "RATE_LIMITED",
        message: "Demasiados intentos. Probá de nuevo en unos minutos.",
        details: {},
      },
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(Math.max(1, retryAfterSeconds)),
      },
    },
  );
}

export function flattenZodFields(issues: { path: PropertyKey[]; message: string }[]): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join(".") : "_root";
    fields[key] ??= [];
    fields[key].push(issue.message);
  }
  return fields;
}
