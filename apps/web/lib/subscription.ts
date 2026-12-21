import { withDbContext } from "@turnoflow/db";
import { effectiveLicenseStatus } from "@turnoflow/domain";
import { appSql } from "./db";
import { loadEffectiveEntitlements } from "./entitlements";
import { applyPlanRules, licenseWindow, type PlanCode, type TermCode } from "./license";
import { loadSubscription, loadTenant } from "./platform";
import { applyVerticalTemplate } from "./vertical-templates";

export async function grantSubscription(input: {
  tenantId: string;
  actorUserId: string;
  planCode: PlanCode;
  termCode: TermCode;
  startsAt?: Date;
  endsAt?: Date;
  graceEndsAt?: Date;
  note?: string;
  applyVerticalTemplate?: boolean;
}) {
  const window = licenseWindow(input);
  await withDbContext(
    appSql(),
    { platformRole: "super_admin", userId: input.actorUserId, tenantId: input.tenantId },
    async (tx) => {
      const existing = await tx<{ id: string; plan_code: string }[]>`
        select id, plan_code from subscriptions where tenant_id = ${input.tenantId}::uuid
      `;
      let subscriptionId = existing[0]?.id;
      let eventType: "plan_changed" | "extended" | "reactivated" = "reactivated";
      if (!subscriptionId) {
        const inserted = await tx<{ id: string }[]>`
          insert into subscriptions (
            tenant_id, plan_code, status, term_code, starts_at, ends_at, grace_ends_at, granted_by, note
          ) values (
            ${input.tenantId}::uuid,
            ${input.planCode},
            'active',
            ${input.termCode},
            ${window.startsAt.toISOString()}::timestamptz,
            ${window.endsAt.toISOString()}::timestamptz,
            ${window.graceEndsAt.toISOString()}::timestamptz,
            ${input.actorUserId}::uuid,
            ${input.note ?? ""}
          )
          returning id
        `;
        subscriptionId = inserted[0]?.id;
      } else {
        eventType = existing[0]?.plan_code === input.planCode ? "extended" : "plan_changed";
        await tx`
          update subscriptions
          set
            plan_code = ${input.planCode},
            status = 'active',
            term_code = ${input.termCode},
            starts_at = ${window.startsAt.toISOString()}::timestamptz,
            ends_at = ${window.endsAt.toISOString()}::timestamptz,
            grace_ends_at = ${window.graceEndsAt.toISOString()}::timestamptz,
            granted_by = ${input.actorUserId}::uuid,
            note = ${input.note ?? ""},
            updated_at = now()
          where id = ${subscriptionId}::uuid
        `;
      }
      if (!subscriptionId) throw new Error("subscription_missing");
      await tx`
        update tenants
        set status = 'active', public_booking_enabled = true, updated_at = now()
        where id = ${input.tenantId}::uuid
      `;
      await applyPlanRules(tx, input.tenantId, input.planCode);
      if (input.applyVerticalTemplate) {
        const features = await loadEffectiveEntitlements(tx, input.tenantId);
        if (features) await applyVerticalTemplate(tx, input.tenantId, features);
      }
      await tx`
        insert into subscription_events (tenant_id, subscription_id, type, actor_user_id, payload)
        values (
          ${input.tenantId}::uuid,
          ${subscriptionId}::uuid,
          ${eventType},
          ${input.actorUserId}::uuid,
          ${tx.json({ planCode: input.planCode, termCode: input.termCode })}
        )
      `;
    },
  );

  return tenantLicensePayload(input.tenantId);
}

export async function tenantLicensePayload(tenantId: string) {
  const tenant = await loadTenant(tenantId);
  if (!tenant) return null;
  const subscription = await loadSubscription(tenantId);
  const effectiveStatus = effectiveLicenseStatus({
    tenantStatus: tenant.status,
    subscriptionStatus: subscription?.status ?? null,
    startsAt: subscription ? new Date(subscription.starts_at) : null,
    endsAt: subscription ? new Date(subscription.ends_at) : null,
    graceEndsAt: subscription ? new Date(subscription.grace_ends_at) : null,
  });
  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    status: tenant.status,
    publicBookingEnabled: tenant.public_booking_enabled,
    onboardingSource: tenant.onboarding_source,
    effectiveStatus,
    subscription: subscription
      ? {
          id: subscription.id,
          planCode: subscription.plan_code,
          status: subscription.status,
          termCode: subscription.term_code,
          startsAt: new Date(subscription.starts_at).toISOString(),
          endsAt: new Date(subscription.ends_at).toISOString(),
          graceEndsAt: new Date(subscription.grace_ends_at).toISOString(),
        }
      : null,
  };
}
