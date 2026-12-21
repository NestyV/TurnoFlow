import { withDbContext } from "@turnoflow/db";
import { requireSession } from "./auth";
import { appSql } from "./db";
import { forbidden, notFound } from "./http";
import type { SessionRecord } from "./session";

export async function requirePlatform(request: Request): Promise<SessionRecord | Response> {
  const session = await requireSession(request);
  if (session instanceof Response) return session;
  if (session.portal !== "platform" || session.user.platformRole !== "super_admin") {
    return forbidden();
  }
  return session;
}

export async function loadTenant(tenantId: string) {
  const rows = await withDbContext(
    appSql(),
    { platformRole: "super_admin" },
    async (tx) =>
      tx<
        {
          id: string;
          slug: string;
          name: string;
          status: string;
          public_booking_enabled: boolean;
          onboarding_source: string;
        }[]
      >`select id, slug, name, status, public_booking_enabled, onboarding_source from tenants where id = ${tenantId}::uuid`,
  );
  return rows[0] ?? null;
}

export async function loadSubscription(tenantId: string) {
  const rows = await withDbContext(
    appSql(),
    { platformRole: "super_admin" },
    async (tx) =>
      tx<
        {
          id: string;
          plan_code: string;
          status: string;
          term_code: string;
          starts_at: Date;
          ends_at: Date;
          grace_ends_at: Date;
        }[]
      >`
        select id, plan_code, status, term_code, starts_at, ends_at, grace_ends_at
        from subscriptions
        where tenant_id = ${tenantId}::uuid
      `,
  );
  return rows[0] ?? null;
}

export function missingTenant() {
  return notFound();
}
