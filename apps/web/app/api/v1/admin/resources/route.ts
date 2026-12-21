import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  capacity: z.number().int().min(1).default(1),
  seats: z.number().int().min(1).nullable().optional(),
  bookable: z.boolean().default(true),
  acceptsAny: z.boolean().default(true),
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
          capacity: number;
          seats: number | null;
          bookable: boolean;
          accepts_any: boolean;
          sort_order: number;
        }[]
      >`select id, name, capacity, seats, bookable, accepts_any, sort_order from resources order by sort_order, name`,
    );
    return Response.json({
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        capacity: row.capacity,
        seats: row.seats,
        bookable: row.bookable,
        acceptsAny: row.accepts_any,
        sortOrder: row.sort_order,
      })),
    });
  } catch (error) {
    logEvent("web", "error", "resources_list_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer los recursos.", details: {} } },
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
    if (parsed.data.bookable && loaded.features.resource_limit !== null) {
      const count = await withCatalogTx(loaded.access, async (tx) => {
        const rows = await tx<{ n: number }[]>`
          select count(*)::int as n from resources where bookable = true
        `;
        return rows[0]?.n ?? 0;
      });
      if (count >= loaded.features.resource_limit) {
        return planLimit("El plan no permite más recursos reservables.");
      }
    }
    const created = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        insert into resources (tenant_id, name, capacity, seats, bookable, accepts_any, sort_order)
        values (
          ${loaded.access.tenantId}::uuid,
          ${parsed.data.name},
          ${parsed.data.capacity},
          ${parsed.data.seats ?? null},
          ${parsed.data.bookable},
          ${parsed.data.acceptsAny},
          ${parsed.data.sortOrder}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) throw new Error("resource_missing");
    await writeSupportAudit(loaded.access, "create", "resource", created, { name: parsed.data.name });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    logEvent("web", "error", "resource_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el recurso.", details: {} } },
      { status: 500 },
    );
  }
}
