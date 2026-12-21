import { logEvent } from "@turnoflow/config";
import { hashPassword } from "@turnoflow/db";
import { z } from "zod";
import { parseJson } from "@/lib/auth";
import { appSql } from "@/lib/db";
import { flattenZodFields, validationError } from "@/lib/http";
import { clientIp } from "@/lib/session";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  isValidCurrency,
  isValidSlug,
  isValidZone,
  normalizePhone,
  VERTICALS,
} from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const signupSchema = z.object({
  businessName: z.string().trim().min(1).max(120),
  slug: z.string().trim(),
  vertical: z.enum(VERTICALS),
  phone: z.string().trim().min(1),
  timezone: z.string().trim().default("America/Argentina/Buenos_Aires"),
  currency: z.string().trim().default("ARS"),
  adminName: z.string().trim().min(1).max(120),
  email: z.string().trim().regex(/^[^\s@]+@[^\s@]+$/),
  password: z.string().min(10),
});

export async function POST(request: Request) {
  try {
    const ip = clientIp(request) ?? "unknown";
    const limited = await enforceRateLimit(`signup:${ip}`, 5, 3600);
    if (limited) return limited;

    const parsed = signupSchema.safeParse(await parseJson(request));
    if (!parsed.success) {
      return validationError(flattenZodFields(parsed.error.issues));
    }

    const fields: Record<string, string[]> = {};
    if (!isValidSlug(parsed.data.slug)) fields.slug = ["Slug inválido."];
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) fields.phone = ["Teléfono inválido."];
    if (!isValidZone(parsed.data.timezone)) fields.timezone = ["Zona horaria inválida."];
    if (!isValidCurrency(parsed.data.currency)) fields.currency = ["Moneda inválida."];
    if (Object.keys(fields).length > 0) return validationError(fields);

    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const rows = await appSql()<
        { tenant_id: string; user_id: string; slug: string }[]
      >`
        select * from create_self_service_signup(
          ${parsed.data.slug},
          ${parsed.data.businessName},
          ${parsed.data.vertical},
          ${parsed.data.timezone},
          ${parsed.data.currency},
          ${phone},
          ${parsed.data.email},
          ${passwordHash},
          ${parsed.data.adminName}
        )
      `;
      const row = rows[0];
      if (!row) {
        return Response.json(
          { error: { code: "INTERNAL", message: "No se pudo crear el alta.", details: {} } },
          { status: 500 },
        );
      }
      return Response.json(
        {
          tenantId: row.tenant_id,
          slug: row.slug,
          status: "pending_activation",
          publicBookingEnabled: false,
        },
        { status: 201 },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("tenants_slug") || message.includes("users_email") || message.includes("duplicate")) {
        return validationError({ _root: ["Ese slug o email ya está en uso."] });
      }
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "signup_failed", { error: message });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el alta.", details: {} } },
      { status: 500 },
    );
  }
}
