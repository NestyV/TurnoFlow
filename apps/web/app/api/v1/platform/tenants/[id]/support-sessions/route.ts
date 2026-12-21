import { logEvent } from "@turnoflow/config";
import { withDbContext } from "@turnoflow/db";
import { z } from "zod";
import { parseJson } from "@/lib/auth";
import { appSql } from "@/lib/db";
import { flattenZodFields, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { loadTenant, requirePlatform } from "@/lib/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  reason: z.string().trim().min(8).max(500),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const session = await requirePlatform(request);
    if (session instanceof Response) return session;
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();
    const tenant = await loadTenant(id);
    if (!tenant) return notFound();
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));

    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const rows = await withDbContext(
      appSql(),
      { platformRole: "super_admin", userId: session.user.id, tenantId: id },
      async (tx) =>
        tx<{ id: string; expires_at: Date }[]>`
          insert into support_sessions (tenant_id, actor_user_id, reason, expires_at)
          values (${id}::uuid, ${session.user.id}::uuid, ${parsed.data.reason}, ${expiresAt.toISOString()}::timestamptz)
          returning id, expires_at
        `,
    );
    const row = rows[0];
    return Response.json(
      {
        id: row?.id,
        tenantId: id,
        reason: parsed.data.reason,
        expiresAt: row ? new Date(row.expires_at).toISOString() : expiresAt.toISOString(),
      },
      { status: 201 },
    );
  } catch (error) {
    logEvent("web", "error", "support_session_open_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo abrir la sesión de soporte.", details: {} } },
      { status: 500 },
    );
  }
}
