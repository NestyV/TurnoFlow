import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { isLocalTime, requireCatalogAccess, timeAfter, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  ownerType: z.enum(["tenant", "staff", "resource"]),
  ownerId: z.string().uuid().nullable().optional(),
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(["closed", "custom_hours"]),
  startLocal: z.string().nullable().optional(),
  endLocal: z.string().nullable().optional(),
  reason: z.string().max(200).default(""),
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
          local_date: string;
          kind: string;
          start_local: string | null;
          end_local: string | null;
          reason: string;
        }[]
      >`
        select id, owner_type, owner_id, local_date::text, kind, start_local::text, end_local::text, reason
        from schedule_exceptions
        order by local_date
      `,
    );
    return Response.json({
      items: rows.map((row) => ({
        id: row.id,
        ownerType: row.owner_type,
        ownerId: row.owner_id,
        localDate: row.local_date,
        kind: row.kind,
        startLocal: row.start_local ? row.start_local.slice(0, 5) : null,
        endLocal: row.end_local ? row.end_local.slice(0, 5) : null,
        reason: row.reason,
      })),
    });
  } catch (error) {
    logEvent("web", "error", "exceptions_list_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudieron leer las excepciones.", details: {} } },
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
    if (parsed.data.ownerType === "tenant" && parsed.data.ownerId) {
      return validationError({ ownerId: ["La excepción del negocio no lleva ownerId."] });
    }
    if (parsed.data.ownerType !== "tenant" && !parsed.data.ownerId) {
      return validationError({ ownerId: ["Falta el dueño de la excepción."] });
    }
    if (parsed.data.kind === "custom_hours") {
      const start = parsed.data.startLocal ?? "";
      const end = parsed.data.endLocal ?? "";
      if (!isLocalTime(start) || !isLocalTime(end) || !timeAfter(start, end)) {
        return validationError({ endLocal: ["El horario especial no puede cruzar medianoche."] });
      }
    }

    const ownerId = parsed.data.ownerId ?? null;
    const startLocal = parsed.data.kind === "custom_hours" ? (parsed.data.startLocal ?? null) : null;
    const endLocal = parsed.data.kind === "custom_hours" ? (parsed.data.endLocal ?? null) : null;
    const created = await withCatalogTx(loaded.access, async (tx) => {
      const rows = await tx<{ id: string }[]>`
        insert into schedule_exceptions (
          tenant_id, owner_type, owner_id, local_date, kind, start_local, end_local, reason
        ) values (
          ${loaded.access.tenantId}::uuid,
          ${parsed.data.ownerType},
          ${ownerId}::uuid,
          ${parsed.data.localDate}::date,
          ${parsed.data.kind},
          ${startLocal}::time,
          ${endLocal}::time,
          ${parsed.data.reason}
        )
        returning id
      `;
      return rows[0]?.id ?? null;
    });
    if (!created) throw new Error("exception_missing");
    await writeSupportAudit(loaded.access, "create", "schedule_exception", created, {
      localDate: parsed.data.localDate,
    });
    return Response.json({ id: created }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("duplicate") || message.includes("unique")) {
      return validationError({ localDate: ["Ya hay una excepción para ese día."] });
    }
    logEvent("web", "error", "exception_create_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo crear la excepción.", details: {} } },
      { status: 500 },
    );
  }
}
