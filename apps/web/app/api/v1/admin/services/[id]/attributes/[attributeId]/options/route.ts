import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  value: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(80),
  durationDeltaMinutes: z.number().int().default(0),
  priceDeltaMinor: z.number().int().default(0),
  sortOrder: z.number().int().default(0),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; attributeId: string }> },
) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id, attributeId } = await context.params;
    if (!isUuid(id) || !isUuid(attributeId)) return notFound();
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    const created = await withCatalogTx(loaded.access, async (tx) => {
      const attr = await tx<{ id: string }[]>`
        select id from service_attributes where id = ${attributeId}::uuid and service_id = ${id}::uuid
      `;
      if (!attr[0]) return null;
      const rows = await tx<{ id: string }[]>`
        insert into service_attribute_options (
          tenant_id, attribute_id, value, label, duration_delta_minutes, price_delta_minor, sort_order
        ) values (
          ${loaded.access.tenantId}::uuid,
          ${attributeId}::uuid,
          ${parsed.data.value},
          ${parsed.data.label},
          ${parsed.data.durationDeltaMinutes},
          ${parsed.data.priceDeltaMinor},
          ${parsed.data.sortOrder}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) return notFound();
    await writeSupportAudit(loaded.access, "create", "service_attribute_option", created, {
      value: parsed.data.value,
    });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    logEvent("web", "error", "option_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear la opción.", details: {} } },
      { status: 500 },
    );
  }
}
