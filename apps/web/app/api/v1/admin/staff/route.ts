import { logEvent } from "@turnoflow/config";
import { hashPassword } from "@turnoflow/db";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().regex(/^[^\s@]+@[^\s@]+$/),
  password: z.string().min(10),
  name: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(120),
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
          display_name: string;
          bookable: boolean;
          accepts_any: boolean;
          sort_order: number;
          email: string | null;
          name: string;
        }[]
      >`
        select s.id, s.display_name, s.bookable, s.accepts_any, s.sort_order, u.email, u.name
        from staff_profiles s
        join memberships m on m.id = s.membership_id
        join users u on u.id = m.user_id
        order by s.sort_order, s.display_name
      `,
    );
    return Response.json({
      items: rows.map((row) => ({
        id: row.id,
        displayName: row.display_name,
        bookable: row.bookable,
        acceptsAny: row.accepts_any,
        sortOrder: row.sort_order,
        email: row.email,
        name: row.name,
      })),
    });
  } catch (error) {
    logEvent("web", "error", "staff_list_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el staff.", details: {} } },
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

    if (parsed.data.bookable && loaded.features.staff_limit !== null) {
      const count = await withCatalogTx(loaded.access, async (tx) => {
        const rows = await tx<{ n: number }[]>`
          select count(*)::int as n from staff_profiles where bookable = true
        `;
        return rows[0]?.n ?? 0;
      });
      if (count >= loaded.features.staff_limit) {
        return planLimit("El plan no permite más profesionales reservables.");
      }
    }

    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const created = await withCatalogTx(loaded.access, async (tx) => {
        const rows = await tx<{ create_tenant_staff: string }[]>`
          select create_tenant_staff(
            ${loaded.access.tenantId}::uuid,
            ${parsed.data.email},
            ${passwordHash},
            ${parsed.data.name},
            ${parsed.data.displayName},
            ${parsed.data.bookable},
            ${parsed.data.acceptsAny},
            ${parsed.data.sortOrder}
          )
        `;
        return rows[0]?.create_tenant_staff ?? null;
      });
      if (!created) throw new Error("staff_missing");
      await writeSupportAudit(loaded.access, "create", "staff", created, { email: parsed.data.email });
      return Response.json({ id: created }, { status: 201 });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("duplicate") || message.includes("unique")) {
        return validationError({ email: ["Ese email ya está en uso."] });
      }
      throw error;
    }
  } catch (error) {
    logEvent("web", "error", "staff_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear el staff.", details: {} } },
      { status: 500 },
    );
  }
}
