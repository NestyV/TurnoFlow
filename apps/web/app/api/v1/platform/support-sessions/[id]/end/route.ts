import { logEvent } from "@turnoflow/config";
import { withDbContext } from "@turnoflow/db";
import { z } from "zod";
import { appSql } from "@/lib/db";
import { notFound } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { requirePlatform } from "@/lib/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const session = await requirePlatform(request);
    if (session instanceof Response) return session;
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();

    const rows = await withDbContext(
      appSql(),
      { platformRole: "super_admin", userId: session.user.id },
      async (tx) =>
        tx<{ id: string }[]>`
          update support_sessions
          set ended_at = now()
          where id = ${id}::uuid
            and ended_at is null
          returning id
        `,
    );
    if (!rows[0]) return notFound();
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "support_session_end_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo cerrar la sesión de soporte.", details: {} } },
      { status: 500 },
    );
  }
}
