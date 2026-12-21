import { logEvent } from "@turnoflow/config";
import { z } from "zod";
import { writeSupportAudit } from "@/lib/admin-access";
import { parseJson } from "@/lib/auth";
import { requireCatalogAccess, withCatalogTx } from "@/lib/catalog-access";
import { flattenZodFields, planLimit, validationError } from "@/lib/http";
import { requireMutationOrigin } from "@/lib/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEX = /^#[0-9A-Fa-f]{6}$/;

const patchSchema = z.object({
  publicIntro: z.string().max(500).optional(),
  minLeadMinutes: z.number().int().min(0).optional(),
  maxAdvanceDays: z.number().int().min(1).max(365).optional(),
  slotStepMinutes: z.number().int().min(5).max(60).optional(),
  cancelMinLeadMinutes: z.number().int().min(0).optional(),
  rescheduleMinLeadMinutes: z.number().int().min(0).optional(),
  attendantLabel: z.string().trim().min(1).max(40).optional(),
  allowCustomerPickAttendant: z.boolean().optional(),
  bookingMode: z.enum(["self_service", "assisted"]).optional(),
  brandPrimary: z.string().regex(HEX).optional(),
  brandAccent: z.string().regex(HEX).optional(),
  brandBackground: z.string().regex(HEX).optional(),
  brandLogoUrl: z.string().max(500).optional(),
});

export async function GET(request: Request) {
  try {
    const loaded = await requireCatalogAccess(request, false);
    if (loaded instanceof Response) return loaded;
    const payload = await withCatalogTx(loaded.access, async (tx) => {
      const tenants = await tx<
        { name: string; slug: string; public_intro: string; timezone: string; currency: string; vertical: string }[]
      >`select name, slug, public_intro, timezone, currency, vertical from tenants where id = ${loaded.access.tenantId}::uuid`;
      const settings = await tx<
        {
          min_lead_minutes: number;
          max_advance_days: number;
          slot_step_minutes: number;
          cancel_min_lead_minutes: number;
          reschedule_min_lead_minutes: number;
          attendant_label: string;
          allow_customer_pick_attendant: boolean;
          booking_mode: string;
          brand_primary: string;
          brand_accent: string;
          brand_background: string;
          brand_logo_url: string;
        }[]
      >`select * from tenant_settings where tenant_id = ${loaded.access.tenantId}::uuid`;
      return { tenant: tenants[0], settings: settings[0] };
    });
    if (!payload.tenant || !payload.settings) {
      return Response.json({ error: { code: "NOT_FOUND", message: "No encontramos eso.", details: {} } }, { status: 404 });
    }
    return Response.json({
      name: payload.tenant.name,
      slug: payload.tenant.slug,
      publicIntro: payload.tenant.public_intro,
      timezone: payload.tenant.timezone,
      currency: payload.tenant.currency,
      vertical: payload.tenant.vertical,
      minLeadMinutes: payload.settings.min_lead_minutes,
      maxAdvanceDays: payload.settings.max_advance_days,
      slotStepMinutes: payload.settings.slot_step_minutes,
      cancelMinLeadMinutes: payload.settings.cancel_min_lead_minutes,
      rescheduleMinLeadMinutes: payload.settings.reschedule_min_lead_minutes,
      attendantLabel: payload.settings.attendant_label,
      allowCustomerPickAttendant: payload.settings.allow_customer_pick_attendant,
      bookingMode: payload.settings.booking_mode,
      brandPrimary: payload.settings.brand_primary,
      brandAccent: payload.settings.brand_accent,
      brandBackground: payload.settings.brand_background,
      brandLogoUrl: payload.settings.brand_logo_url,
    });
  } catch (error) {
    logEvent("web", "error", "tenant_get_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo leer el negocio.", details: {} } },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const originError = requireMutationOrigin(request);
    if (originError) return originError;
    const loaded = await requireCatalogAccess(request, true);
    if (loaded instanceof Response) return loaded;
    const parsed = patchSchema.safeParse(await parseJson(request));
    if (!parsed.success) return validationError(flattenZodFields(parsed.error.issues));
    if (parsed.data.bookingMode === "assisted" && !loaded.features.assisted_booking) {
      return planLimit("El plan no permite reserva asistida.");
    }
    if (
      (parsed.data.brandPrimary || parsed.data.brandAccent || parsed.data.brandBackground) &&
      loaded.features.branding === "basic"
    ) {
      return planLimit("El plan no permite cambiar los colores.");
    }
    if (parsed.data.brandLogoUrl !== undefined && loaded.features.branding !== "full") {
      return planLimit("El plan no permite logo propio.");
    }
    if (
      (parsed.data.cancelMinLeadMinutes !== undefined || parsed.data.rescheduleMinLeadMinutes !== undefined) &&
      !loaded.features.cancel_policy_configurable
    ) {
      return planLimit("El plan no permite cambiar la ventana de cancelación.");
    }

    await withCatalogTx(loaded.access, async (tx) => {
      if (parsed.data.publicIntro !== undefined) {
        await tx`
          update tenants set public_intro = ${parsed.data.publicIntro}, updated_at = now()
          where id = ${loaded.access.tenantId}::uuid
        `;
      }
      await tx`
        update tenant_settings set
          min_lead_minutes = coalesce(${parsed.data.minLeadMinutes ?? null}, min_lead_minutes),
          max_advance_days = coalesce(${parsed.data.maxAdvanceDays ?? null}, max_advance_days),
          slot_step_minutes = coalesce(${parsed.data.slotStepMinutes ?? null}, slot_step_minutes),
          cancel_min_lead_minutes = coalesce(${parsed.data.cancelMinLeadMinutes ?? null}, cancel_min_lead_minutes),
          reschedule_min_lead_minutes = coalesce(${parsed.data.rescheduleMinLeadMinutes ?? null}, reschedule_min_lead_minutes),
          attendant_label = coalesce(${parsed.data.attendantLabel ?? null}, attendant_label),
          allow_customer_pick_attendant = coalesce(${parsed.data.allowCustomerPickAttendant ?? null}, allow_customer_pick_attendant),
          booking_mode = coalesce(${parsed.data.bookingMode ?? null}, booking_mode),
          brand_primary = coalesce(${parsed.data.brandPrimary ?? null}, brand_primary),
          brand_accent = coalesce(${parsed.data.brandAccent ?? null}, brand_accent),
          brand_background = coalesce(${parsed.data.brandBackground ?? null}, brand_background),
          brand_logo_url = coalesce(${parsed.data.brandLogoUrl ?? null}, brand_logo_url)
        where tenant_id = ${loaded.access.tenantId}::uuid
      `;
    });
    await writeSupportAudit(loaded.access, "update", "tenant", loaded.access.tenantId, {
      bookingMode: parsed.data.bookingMode ?? null,
    });
    return GET(request);
  } catch (error) {
    logEvent("web", "error", "tenant_patch_failed", { error: error instanceof Error ? error.name : "Error" });
    return Response.json(
      { error: { code: "INTERNAL", message: "No se pudo actualizar el negocio.", details: {} } },
      { status: 500 },
    );
  }
}
