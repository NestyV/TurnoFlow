import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { attributeTierAllowed } from "@/lib/entitlements";
import { flattenZodFields, notFound, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,40}$/),
  label: z.string().trim().min(1).max(80),
  valueType: z.enum(["boolean", "enum", "integer"]),
  tier: z.enum(["basic", "plus", "full"]),
  required: z.boolean().default(false),
  minInt: z.number().int().nullable().optional(),
  maxInt: z.number().int().nullable().optional(),
  sortOrder: z.number().int().default(0),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (!attributeTierAllowed(parsed.data.tier, loaded.features.duration_mode)) {
      return planLimit("El plan no permite ese tipo de atributo.");
    }
    const created = await withCatalogTx(loaded.access, async (tx) => {
      const service = await tx<{ id: string }[]>`select id from services where id = ${id}::uuid`;
      if (!service[0]) return null;
      const rows = await tx<{ id: string }[]>`
        insert into service_attributes (
          tenant_id, service_id, key, label, value_type, tier, required, min_int, max_int, sort_order
        ) values (
          ${loaded.access.tenantId}::uuid,
          ${id}::uuid,
          ${parsed.data.key},
          ${parsed.data.label},
          ${parsed.data.valueType},
          ${parsed.data.tier},
          ${parsed.data.required},
          ${parsed.data.minInt ?? null},
          ${parsed.data.maxInt ?? null},
          ${parsed.data.sortOrder}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) return notFound();
    await writeSupportAudit(loaded.access, "create", "service_attribute", created, { key: parsed.data.key });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("duplicate") || message.includes("unique")) {
      return validationError({ key: ["Esa clave ya existe en el servicio."] });
    }
    logEvent("web", "error", "attribute_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el atributo.", details: {} } },
      { status: 500 },
    );
  }
}
