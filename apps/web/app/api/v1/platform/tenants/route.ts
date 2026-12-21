import { logEvent } from "@turnoflow/config";
import { hashPassword, withDbContext } from "@turnoflow/db";
import { z } from "zod";
import { parseJson } from "@/lib/auth";
import { appSql } from "@/lib/db";
import { flattenZodFields, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { requirePlatform } from "@/lib/platform";
import { grantSubscription, tenantLicensePayload } from "@/lib/subscription";
import {
  isValidCurrency,
  isValidSlug,
  isValidZone,
  normalizePhone,
  VERTICALS,
} from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  businessName: z.string().trim().min(1).max(120),
  slug: z.string().trim(),
  vertical: z.enum(VERTICALS),
  phone: z.string().trim().min(1),
  timezone: z.string().trim().default("America/Argentina/Buenos_Aires"),
  currency: z.string().trim().default("ARS"),
  adminName: z.string().trim().min(1).max(120),
  email: z.string().trim().regex(/^[^\s@]+@[^\s@]+$/),
  password: z.string().min(10),
  planCode: z.enum(["basico", "plus", "full"]).optional(),
  termCode: z.enum(["m6", "m12", "custom"]).optional(),
  endsAt: z.string().datetime().optional(),
});

export async function POST(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const session = await requirePlatform(request);
    if (session instanceof Response) return session;

    const parsed = createSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));

    const fields: Record<string, string[]> = {};
    if (!isValidSlug(parsed.data.slug)) fields.slug = ["Slug inválido."];
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) fields.phone = ["Teléfono inválido."];
    if (!isValidZone(parsed.data.timezone)) fields.timezone = ["Zona horaria inválida."];
    if (!isValidCurrency(parsed.data.currency)) fields.currency = ["Moneda inválida."];
    if (parsed.data.planCode && !parsed.data.termCode) fields.termCode = ["Falta el plazo."];
    if (Object.keys(fields).length > 0) return validationError(fields);

    const passwordHash = await hashPassword(parsed.data.password);
    const created = await withDbContext(
      appSql(),
      { platformRole: "super_admin", userId: session.user.id },
      async (tx) => {
        const tenants = await tx<{ id: string }[]>`
          insert into tenants (
            slug, name, vertical, timezone, currency, phone_e164,
            public_booking_enabled, status, onboarding_source, created_by
          ) values (
            ${parsed.data.slug},
            ${parsed.data.businessName},
            ${parsed.data.vertical},
            ${parsed.data.timezone},
            ${parsed.data.currency},
            ${phone},
            false,
            'draft',
            'assisted',
            ${session.user.id}::uuid
          )
          returning id
        `;
        const tenantId = tenants[0]?.id;
        if (!tenantId) throw new Error("tenant_missing");
        const users = await tx<{ id: string }[]>`
          insert into users (email, password_hash, name)
          values (${parsed.data.email}, ${passwordHash}, ${parsed.data.adminName})
          returning id
        `;
        const userId = users[0]?.id;
        if (!userId) throw new Error("user_missing");
        await tx`
          insert into memberships (tenant_id, user_id, role, status)
          values (${tenantId}::uuid, ${userId}::uuid, 'admin', 'active')
        `;
        await tx`select seed_tenant_defaults(${tenantId}::uuid, false)`;
        return tenantId;
      },
    );

    if (parsed.data.planCode && parsed.data.termCode) {
      await grantSubscription({
        tenantId: created,
        actorUserId: session.user.id,
        planCode: parsed.data.planCode,
        termCode: parsed.data.termCode,
        endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
      });
    }

    const payload = await tenantLicensePayload(created);
    return Response.json(payload, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("duplicate") || message.includes("unique")) {
      return validationError({ _root: ["Ese slug o email ya está en uso."] });
    }
    logEvent("web", "error", "assisted_signup_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el negocio.", details: {} } },
      { status: 500 },
    );
  }
}
