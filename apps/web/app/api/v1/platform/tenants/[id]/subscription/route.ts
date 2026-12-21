import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { parseJson } from "@/lib/auth";
import { flattenZodFields, notFound, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";
import { loadTenant, requirePlatform } from "@/lib/platform";
import { grantSubscription } from "@/lib/subscription";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  planCode: z.enum(["basico", "plus", "full"]),
  termCode: z.enum(["m6", "m12", "custom"]),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  graceEndsAt: z.string().datetime().optional(),
  note: z.string().max(500).optional(),
  applyVerticalTemplate: z.boolean().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const session = await requirePlatform(request);
    if (session instanceof Response) return session;
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return notFound();
    const tenant = await loadTenant(id);
    if (!tenant) return notFound();

    const parsed = schema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (parsed.data.termCode === "custom" && !parsed.data.endsAt) {
      return validationError({ endsAt: ["El plazo custom exige endsAt."] });
    }

    try {
      const payload = await grantSubscription({
        tenantId: id,
        actorUserId: session.user.id,
        planCode: parsed.data.planCode,
        termCode: parsed.data.termCode,
        startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
        endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
        graceEndsAt: parsed.data.graceEndsAt ? new Date(parsed.data.graceEndsAt) : undefined,
        note: parsed.data.note,
        applyVerticalTemplate: parsed.data.applyVerticalTemplate,
      });
      return Response.json(payload);
    } catch (error) {
      if (error instanceof Error && error.message.endsWith("_invalid")) {
        return validationError({ endsAt: ["Las fechas de la licencia no son válidas."] });
      }
      throw error;
    }
  } catch (error) {
    logEvent("web", "error", "subscription_grant_failed", {
      error: error instanceof Error ? error.name : "Error",
    });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo otorgar la licencia.", details: {} } },
      { status: 500 },
    );
  }
}
