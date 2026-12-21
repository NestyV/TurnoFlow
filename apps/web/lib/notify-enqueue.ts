import { DateTime } from "luxon";
import type { DbTx } from "@turnoflow/db";

const DEFAULTS: Record<string, string> = {
  confirmation: `{{business_name}}: tu turno quedó confirmado.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}
Para cancelar o cambiarlo: {{manage_url}}`,
  reminder: `{{business_name}}: te recordamos tu turno.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}
Para cancelar o cambiarlo: {{manage_url}}`,
  cancellation: `{{business_name}}: tu turno fue cancelado.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}`,
  reschedule: `{{business_name}}: tu turno fue reprogramado.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}
Para cancelar o cambiarlo: {{manage_url}}`,
  post_appointment: `{{business_name}}: gracias por tu visita.
Servicio: {{service_name}}
Te atiende: {{attendant_name}}
Fecha: {{date}}
Hora: {{time}}
Precio: {{price}}`,
};

export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_, key: string) => vars[key] ?? "");
}

export function formatPrice(priceMinor: number, currency: string): string {
  return `${currency} ${(priceMinor / 100).toFixed(2)}`;
}

export async function enqueueAppointmentJobs(
  tx: DbTx,
  input: {
    tenantId: string;
    appointmentId: string;
    kinds: string[];
    scheduleGeneration: number;
    toPhone: string;
    maxAttempts: number;
    vars: Record<string, string>;
    serviceStartsAt: Date;
    serviceEndsAt: Date;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  const rules = await tx<
    { id: string; kind: string; offset_minutes: number; template_id: string | null }[]
  >`
    select id, kind, offset_minutes, template_id
    from notification_rules
    where tenant_id = ${input.tenantId}::uuid
      and enabled = true
      and kind in ${tx(input.kinds)}
  `;

  for (const rule of rules) {
    let due = now;
    if (rule.offset_minutes < 0) {
      due = new Date(input.serviceStartsAt.getTime() + rule.offset_minutes * 60_000);
    } else if (rule.offset_minutes > 0) {
      due = new Date(input.serviceEndsAt.getTime() + rule.offset_minutes * 60_000);
    }
    if ((rule.kind === "reminder" || rule.kind === "post_appointment") && due <= now) {
      continue;
    }

    let body = DEFAULTS[rule.kind] ?? "";
    if (rule.template_id) {
      const custom = await tx<{ body: string }[]>`
        select body from notification_templates where id = ${rule.template_id}::uuid
      `;
      if (custom[0]) body = custom[0].body;
    } else {
      const tenantTpl = await tx<{ body: string }[]>`
        select body from notification_templates
        where tenant_id = ${input.tenantId}::uuid and kind = ${rule.kind}
        order by updated_at desc
        limit 1
      `;
      if (tenantTpl[0]) body = tenantTpl[0].body;
    }

    const rendered = renderTemplate(body, input.vars);
    const dedupe = `${input.appointmentId}:${rule.kind}:${rule.offset_minutes}:${input.scheduleGeneration}`;
    await tx`
      insert into notification_jobs (
        tenant_id, appointment_id, rule_id, kind, dedupe_key, to_phone_e164, body,
        template_variables, status, max_attempts, next_attempt_at
      ) values (
        ${input.tenantId}::uuid,
        ${input.appointmentId}::uuid,
        ${rule.id}::uuid,
        ${rule.kind},
        ${dedupe},
        ${input.toPhone},
        ${rendered},
        ${tx.json(input.vars)},
        'pending',
        ${input.maxAttempts},
        ${due.toISOString()}::timestamptz
      )
      on conflict (dedupe_key) do nothing
    `;
  }
}

export function appointmentVars(input: {
  businessName: string;
  serviceName: string;
  attendantName: string;
  serviceStartsAt: Date;
  priceMinor: number;
  currency: string;
  zone: string;
  manageUrl: string;
  customerName: string;
}): Record<string, string> {
  const local = DateTime.fromJSDate(input.serviceStartsAt, { zone: "utc" }).setZone(input.zone);
  return {
    business_name: input.businessName,
    service_name: input.serviceName,
    attendant_name: input.attendantName,
    date: local.toFormat("dd/MM/yyyy"),
    time: local.toFormat("HH:mm"),
    price: formatPrice(input.priceMinor, input.currency),
    manage_url: input.manageUrl,
    customer_name: input.customerName,
  };
}
