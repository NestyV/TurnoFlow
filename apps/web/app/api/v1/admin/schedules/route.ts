import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { validateScheduleWindow } from "@/lib/schedule-validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  ownerType: z.enum(["tenant", "staff", "resource"]),
  ownerId: z.string().uuid().nullable().optional(),
  weekday: z.number().int().min(1).max(7),
  startLocal: z.string(),
  endLocal: z.string(),
  breaks: z.array(z.object({ start: z.string(), end: z.string() })).default([]),
});

export async function GET(request: Request) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    const rows = await withCatalogTx(loaded.access, (tx) =>
      tx<
        {
          id: string;
          owner_type: string;
          owner_id: string | null;
          weekday: number;
          start_local: string;
          end_local: string;
          breaks: unknown;
        }[]
      >`select id, owner_type, owner_id, weekday, start_local::text, end_local::text, breaks from schedules order by weekday, start_local`,
    );
    return Response.json({
      items: rows.map((row) => ({
        id: row.id,
        ownerType: row.owner_type,
        ownerId: row.owner_id,
        weekday: row.weekday,
        startLocal: row.start_local.slice(0, 5),
        endLocal: row.end_local.slice(0, 5),
        breaks: row.breaks,
      })),
    });
  } catch (error) {
    logEvent("web", "error", "schedules_list_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer los horarios.", details: {} } },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const windowError = validateScheduleWindow(parsed.data.startLocal, parsed.data.endLocal, parsed.data.breaks);
    if (windowError) return validationError(windowError);
    if (parsed.data.ownerType === "tenant" && parsed.data.ownerId) {
      return validationError({ ownerId: ["El horario del negocio no lleva ownerId."] });
    }
    if (parsed.data.ownerType !== "tenant" && !parsed.data.ownerId) {
      return validationError({ ownerId: ["Falta el dueño del horario."] });
    }

    const created = await withCatalogTx(loaded.access, async (tx) => {
      if (parsed.data.ownerType === "staff") {
        const owner = await tx<{ id: string }[]>`select id from staff_profiles where id = ${parsed.data.ownerId!}::uuid`;
        if (!owner[0]) return "missing";
      }
      if (parsed.data.ownerType === "resource") {
        const owner = await tx<{ id: string }[]>`select id from resources where id = ${parsed.data.ownerId!}::uuid`;
        if (!owner[0]) return "missing";
      }
      const rows = await tx<{ id: string }[]>`
        insert into schedules (tenant_id, owner_type, owner_id, weekday, start_local, end_local, breaks)
        values (
          ${loaded.access.tenantId}::uuid,
          ${parsed.data.ownerType},
          ${parsed.data.ownerId ?? null}::uuid,
          ${parsed.data.weekday},
          ${parsed.data.startLocal}::time,
          ${parsed.data.endLocal}::time,
          ${tx.json(parsed.data.breaks)}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (created === "missing" || !created) {
      return validationError({ ownerId: ["No encontramos ese dueño."] });
    }
    await writeSupportAudit(loaded.access, "create", "schedule", created, { weekday: parsed.data.weekday });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    logEvent("web", "error", "schedule_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el horario.", details: {} } },
      { status: 500 },
    );
  }
}
