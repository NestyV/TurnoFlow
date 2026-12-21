import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = [
  "confirmation",
  "reminder",
  "cancellation",
  "reschedule",
  "post_appointment",
  "subscription_notice",
  "customer_history_link",
] as const;

const ALLOWED = new Set([
  "business_name",
  "service_name",
  "attendant_name",
  "date",
  "time",
  "price",
  "manage_url",
  "customer_name",
]);

const schema = z.object({
  kind: z.enum(KINDS),
  body: z.string().trim().min(1).max(2000),
});

function unknownPlaceholder(body: string): boolean {
  const matches = body.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g);
  for (const match of matches) {
    if (!ALLOWED.has(match[1] ?? "")) return true;
  }
  return false;
}

export async function GET(request: Request) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    const rows = await withCatalogTx(loaded.access, (tx) =>
      tx<{ id: string; kind: string; body: string; tenant_id: string | null }[]>`
        select id, kind, body, tenant_id
        from notification_templates
        where tenant_id = ${loaded.access.tenantId}::uuid or tenant_id is null
        order by kind
      `,
    );
    return Response.json({
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        body: row.body,
        platform: row.tenant_id === null,
      })),
    });
  } catch (error) {
    logEvent("web", "error", "templates_list_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer las plantillas.", details: {} } },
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
    if (!loaded.features.whatsapp_templates_custom) {
      return planLimit("El plan no permite plantillas propias.");
    }
    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (unknownPlaceholder(parsed.data.body)) {
      return validationError({ body: ["Hay un placeholder desconocido."] });
    }
    const created = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        insert into notification_templates (tenant_id, kind, body)
        values (${loaded.access.tenantId}::uuid, ${parsed.data.kind}, ${parsed.data.body})
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) throw new Error("template_missing");
    await writeSupportAudit(loaded.access, "create", "notification_template", created, {
      kind: parsed.data.kind,
    });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    logEvent("web", "error", "template_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear la plantilla.", details: {} } },
      { status: 500 },
    );
  }
}
