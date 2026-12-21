import { addCalendarMonths, addDays, effectiveLicenseStatus } from "@turnoflow/domain";
import type { DbTx } from "@turnoflow/db";

export type TermCode = "m6" | "m12" | "custom";
export type PlanCode = "basico" | "plus" | "full";

export function licenseWindow(input: {
  termCode: TermCode;
  startsAt?: Date;
  endsAt?: Date;
  graceEndsAt?: Date;
}): { startsAt: Date; endsAt: Date; graceEndsAt: Date } {
  const startsAt = input.startsAt ?? new Date();
  let endsAt = input.endsAt;
  if (input.termCode === "m6") endsAt = addCalendarMonths(startsAt, 6);
  if (input.termCode === "m12") endsAt = addCalendarMonths(startsAt, 12);
  if (!endsAt || endsAt <= startsAt) {
    throw new Error("ends_at_invalid");
  }
  const graceEndsAt = input.graceEndsAt ?? addDays(endsAt, 7);
  if (graceEndsAt <= endsAt) {
    throw new Error("grace_ends_at_invalid");
  }
  return { startsAt, endsAt, graceEndsAt };
}

export async function reminder120Enabled(tx: DbTx, planCode: PlanCode): Promise<boolean> {
  const rows = await tx<{ features: { reminder_rules_max: number | null } }[]>`
    select features from plan_definitions where code = ${planCode}
  `;
  const max = rows[0]?.features.reminder_rules_max;
  return max === null || (typeof max === "number" && max >= 2);
}

export async function applyPlanRules(tx: DbTx, tenantId: string, planCode: PlanCode): Promise<void> {
  const enable120 = await reminder120Enabled(tx, planCode);
  await tx`
    update notification_rules
    set enabled = ${enable120}, updated_at = now()
    where tenant_id = ${tenantId}::uuid
      and kind = 'reminder'
      and offset_minutes = -120
  `;
  const features = await tx<{ features: { whatsapp_post_appointment: boolean } }[]>`
    select features from plan_definitions where code = ${planCode}
  `;
  if (features[0]?.features.whatsapp_post_appointment) {
    await tx`
      insert into notification_rules (tenant_id, kind, offset_minutes, enabled)
      values (${tenantId}::uuid, 'post_appointment', 60, true)
      on conflict (tenant_id, kind, offset_minutes) do update
        set enabled = true, updated_at = now()
    `;
  }
}

export { effectiveLicenseStatus };
