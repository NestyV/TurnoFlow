import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const serviceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).default(""),
  baseDurationMinutes: z.number().int().min(5).max(720),
  basePriceMinor: z.number().int().min(0),
  bufferBeforeMinutes: z.number().int().min(0).max(180).default(0),
  bufferAfterMinutes: z.number().int().min(0).max(180).default(0),
  assignmentMode: z.enum(["staff", "resource", "staff_and_resource"]),
  allowAny: z.boolean().default(true),
  active: z.boolean().default(true),
  slotStepMinutes: z.number().int().min(5).max(60).nullable().optional(),
  sortOrder: z.number().int().default(0),
});

export async function GET(request: Request) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    const rows = await withCatalogTx(loaded.access, (tx) =>
      tx<
        {
          id: string;
          name: string;
          base_duration_minutes: number;
          base_price_minor: number;
          assignment_mode: string;
          active: boolean;
        }[]
      >`
        select id, name, base_duration_minutes, base_price_minor, assignment_mode, active
        from services
        order by sort_order, name
      `,
    );
    return Response.json({
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        baseDurationMinutes: row.base_duration_minutes,
        basePriceMinor: row.base_price_minor,
        assignmentMode: row.assignment_mode,
        active: row.active,
      })),
    });
  } catch (error) {
    logEvent("web", "error", "services_list_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer los servicios.", details: {} } },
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
    const parsed = serviceSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (
      !loaded.features.buffers &&
      (parsed.data.bufferBeforeMinutes !== 0 || parsed.data.bufferAfterMinutes !== 0)
    ) {
      return planLimit("El plan no permite buffers.");
    }

    const created = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        insert into services (
          tenant_id, name, description, base_duration_minutes, base_price_minor,
          buffer_before_minutes, buffer_after_minutes, assignment_mode, allow_any,
          active, slot_step_minutes, sort_order
        ) values (
          ${loaded.access.tenantId}::uuid,
          ${parsed.data.name},
          ${parsed.data.description},
          ${parsed.data.baseDurationMinutes},
          ${parsed.data.basePriceMinor},
          ${parsed.data.bufferBeforeMinutes},
          ${parsed.data.bufferAfterMinutes},
          ${parsed.data.assignmentMode},
          ${parsed.data.allowAny},
          ${parsed.data.active},
          ${parsed.data.slotStepMinutes ?? null},
          ${parsed.data.sortOrder}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) throw new Error("service_missing");
    await writeSupportAudit(loaded.access, "create", "service", created, { name: parsed.data.name });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    logEvent("web", "error", "service_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el servicio.", details: {} } },
      { status: 500 },
    );
  }
}
