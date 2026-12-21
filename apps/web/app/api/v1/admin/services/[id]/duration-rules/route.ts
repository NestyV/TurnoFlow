import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isUuid, requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, notFound, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const conditionSchema = z.object({
  all: z
    .array(
      z.object({
        attr: z.string().regex(/^[a-z0-9_]{1,40}$/),
        eq: z.union([z.string(), z.boolean(), z.number()]),
      }),
    )
    .min(1),
});

const schema = z.object({
  priority: z.number().int(),
  condition: conditionSchema,
  effect: z.enum(["add_minutes", "set_minutes"]),
  minutes: z.number().int(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    if (loaded.features.duration_mode !== "advanced") {
      return planLimit("El plan no permite reglas de duración compuestas.");
    }
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (parsed.data.effect === "set_minutes" && parsed.data.minutes < 5) {
      return validationError({ minutes: ["set_minutes exige al menos 5."] });
    }
    const created = await withCatalogTx(loaded.access, async (tx) => {
      const service = await tx<{ id: string }[]>`select id from services where id = ${id}::uuid`;
      if (!service[0]) return null;
      const rows = await tx<{ id: string }[]>`
        insert into service_duration_rules (tenant_id, service_id, priority, condition, effect, minutes)
        values (
          ${loaded.access.tenantId}::uuid,
          ${id}::uuid,
          ${parsed.data.priority},
          ${tx.json(parsed.data.condition)},
          ${parsed.data.effect},
          ${parsed.data.minutes}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) return notFound();
    await writeSupportAudit(loaded.access, "create", "service_duration_rule", created, {
      effect: parsed.data.effect,
    });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    logEvent("web", "error", "duration_rule_create_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear la regla.", details: {} } },
      { status: 500 },
    );
  }
}
