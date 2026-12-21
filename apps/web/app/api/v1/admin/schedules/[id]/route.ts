import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { validateScheduleWindow } from "@/lib/schedule-validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  weekday: z.number().int().min(1).max(7).optional(),
  startLocal: z.string().optional(),
  endLocal: z.string().optional(),
  breaks: z.array(z.object({ start: z.string(), end: z.string() })).optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const parsed = patchSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));

    const updated = await withCatalogTx(loaded.access, async (tx) => {
      const current = await tx<{ start_local: string; end_local: string; breaks: { start: string; end: string }[] }[]>`
        select start_local::text, end_local::text, breaks from schedules where id = ${id}::uuid
      `;
      if (!current[0]) return "missing";
      const start = parsed.data.startLocal ?? current[0].start_local.slice(0, 5);
      const end = parsed.data.endLocal ?? current[0].end_local.slice(0, 5);
      const breaks = parsed.data.breaks ?? current[0].breaks;
      const windowError = validateScheduleWindow(start, end, breaks);
      if (windowError) return windowError;
      const rows = await tx<{ id: string }[]>`
        update schedules set
          weekday = coalesce(${parsed.data.weekday ?? null}, weekday),
          start_local = ${start}::time,
          end_local = ${end}::time,
          breaks = ${tx.json(breaks)}
        where id = ${id}::uuid
        returning id
      `;
      return rows[0]?.id ?? "missing";
    });
    if (updated === "missing") return notFound();
    if (typeof updated === "object") return validationError(updated);
    await writeSupportAudit(loaded.access, "update", "schedule", id, { id });
    return Response.json({ id });
  } catch (error) {
    logEvent("web", "error", "schedule_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar el horario.", details: {} } },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const deleted = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`delete from schedules where id = ${id}::uuid returning id`;
      return rows[0] ?? null;
    });
    if (!deleted) return notFound();
    await writeSupportAudit(loaded.access, "delete", "schedule", id, { id });
    return Response.json({ ok: true });
  } catch (error) {
    logEvent("web", "error", "schedule_delete_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo borrar el horario.", details: {} } },
      { status: 500 },
    );
  }
}
