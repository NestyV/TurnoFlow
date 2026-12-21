import { effectiveLicenseStatus } from "@turnoflow/domain";
import type { DbTx } from "@turnoflow/db";
import { z } from "zod";

export const planFeaturesSchema = z.object({
  public_booking: z.boolean(),
  duration_mode: z.enum(["simple", "params", "advanced"]),
  buffers: z.boolean(),
  staff_limit: z.number().int().nullable(),
  resource_limit: z.number().int().nullable(),
  cancel_reschedule: z.boolean(),
  cancel_policy_configurable: z.boolean(),
  customer_history: z.enum(["basic", "full"]),
  customer_notes: z.boolean(),
  customer_tags_export: z.boolean(),
  whatsapp_confirmation: z.boolean(),
  whatsapp_templates_custom: z.boolean(),
  reminder_rules_max: z.number().int().nullable(),
  whatsapp_post_appointment: z.boolean(),
  whatsapp_retry_max_attempts: z.number().int(),
  metrics: z.enum(["basic", "plus", "full"]),
  noshow_policies: z.boolean(),
  backup_weekly: z.boolean(),
  backup_manual: z.boolean(),
  backup_download: z.boolean(),
  restore_mode: z.enum(["assisted", "self_service"]),
  backup_restore_history: z.boolean(),
  priority_support: z.boolean(),
  browse_by_time: z.boolean(),
  assisted_booking: z.boolean(),
  branding: z.enum(["basic", "plus", "full"]),
});

export type PlanFeatures = z.infer<typeof planFeaturesSchema>;

export async function loadEffectiveEntitlements(tx: DbTx, tenantId: string): Promise<PlanFeatures | null> {
  const plans = await tx<{ features: unknown }[]>`
    select p.features
    from subscriptions s
    join plan_definitions p on p.code = s.plan_code
    where s.tenant_id = ${tenantId}::uuid
  `;
  if (!plans[0]) return null;
  const parsed = planFeaturesSchema.parse(plans[0].features);
  const overrides = await tx<{ key: string; value: unknown }[]>`
    select key, value from tenant_entitlement_overrides where tenant_id = ${tenantId}::uuid
  `;
  const merged: Record<string, unknown> = { ...parsed };
  for (const row of overrides) {
    merged[row.key] = row.value;
  }
  return planFeaturesSchema.parse(merged);
}

export async function licenseAllowsCatalogWrite(tx: DbTx, tenantId: string): Promise<boolean> {
  const tenants = await tx<{ status: string }[]>`
    select status from tenants where id = ${tenantId}::uuid
  `;
  const subs = await tx<
    { status: string; starts_at: Date; ends_at: Date; grace_ends_at: Date }[]
  >`
    select status, starts_at, ends_at, grace_ends_at
    from subscriptions
    where tenant_id = ${tenantId}::uuid
  `;
  const tenant = tenants[0];
  const sub = subs[0];
  if (!tenant) return false;
  const status = effectiveLicenseStatus({
    tenantStatus: tenant.status,
    subscriptionStatus: sub?.status ?? null,
    startsAt: sub ? new Date(sub.starts_at) : null,
    endsAt: sub ? new Date(sub.ends_at) : null,
    graceEndsAt: sub ? new Date(sub.grace_ends_at) : null,
  });
  return status === "operativa" || status === "por_vencer" || status === "en_gracia";
}

export function attributeTierAllowed(tier: string, mode: PlanFeatures["duration_mode"]): boolean {
  if (tier === "basic") return true;
  if (tier === "plus") return mode === "params" || mode === "advanced";
  if (tier === "full") return mode === "advanced";
  return false;
}
