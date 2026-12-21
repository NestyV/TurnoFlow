import { logEvent } from "@turnoflow/config";
import { withDbContext } from "@turnoflow/db";
import { z } from "zod";
import { requireAdminAccess, writeSupportAudit } from "@/lib/admin-access";
import { appSql } from "@/lib/db";
import { flattenZodFields, forbidden, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z
  .object({
    enabled: z.boolean().optional(),
    offsetMinutes: z.number().int().optional(),
  })
  .refine((value) => value.enabled !== undefined || value.offsetMinutes !== undefined, {
    message: "Nada para actualizar",
  });

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;

    const access = await requireAdminAccess(request);
    if (access instanceof Response) return access;
    if (access.role === "staff") return forbidden();

    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return validationError(flattenZodFields(parsed.error.issues));
    }

    const updated = await withDbContext(
      appSql(),
      {
        tenantId: access.tenantId,
        userId: access.session.user.id,
        platformRole: access.role === "super_admin" ? "super_admin" : null,
      },
      async (tx) => {
        const rows = await tx<{ id: string; enabled: boolean; offset_minutes: number }[]>`
          update notification_rules
          set
            enabled = coalesce(${parsed.data.enabled ?? null}, enabled),
            offset_minutes = coalesce(${parsed.data.offsetMinutes ?? null}, offset_minutes),
            updated_at = now()
          where id = ${id}::uuid
          returning id, enabled, offset_minutes
        `;
        return rows[0] ?? null;
      },
    );

    if (!updated) return notFound();
    await writeSupportAudit(access, "update", "notification_rule", updated.id, {
      enabled: updated.enabled,
      offsetMinutes: updated.offset_minutes,
    });
    return Response.json({
      id: updated.id,
      enabled: updated.enabled,
      offsetMinutes: updated.offset_minutes,
    });
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "notification_rule_patch_failed", { error: message });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar la regla.", details: {} } },
      { status: 500 },
    );
  }
}
