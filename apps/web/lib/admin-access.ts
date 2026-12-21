import { withDbContext } from "@turnoflow/db";
import { requireSession, tenantContext } from "./auth";
import { appSql } from "./db";
import { forbidden, unauthorized } from "./http";
import { listMemberships, type SessionRecord } from "./session";

export type AdminAccess = {
  session: SessionRecord;
  tenantId: string;
  role: "admin" | "staff" | "super_admin";
  supportSessionId: string | null;
};

export async function requireAdminAccess(request: Request): Promise<AdminAccess | Response> {
  const session = await requireSession(request);
  if (session instanceof Response) return session;

  if (session.portal === "admin") {
    const memberships = await listMemberships(session.user.id);
    const membership = tenantContext(session, memberships);
    if (!membership) return unauthorized();
    return {
      session,
      tenantId: membership.tenantId,
      role: membership.role,
      supportSessionId: null,
    };
  }

  if (session.portal !== "platform" || session.user.platformRole !== "super_admin") {
    return forbidden();
  }

  const supportId = request.headers.get("x-support-session");
  if (!supportId) return forbidden();

  const rows = await withDbContext(
    appSql(),
    { platformRole: "super_admin", userId: session.user.id },
    async (tx) =>
      tx<
        {
          id: string;
          tenant_id: string;
          actor_user_id: string;
          expires_at: Date;
          ended_at: Date | null;
        }[]
      >`
        select id, tenant_id, actor_user_id, expires_at, ended_at
        from support_sessions
        where id = ${supportId}::uuid
      `,
  );
  const support = rows[0];
  if (
    !support ||
    support.actor_user_id !== session.user.id ||
    support.ended_at ||
    new Date(support.expires_at).getTime() <= Date.now()
  ) {
    return forbidden();
  }

  return {
    session,
    tenantId: support.tenant_id,
    role: "super_admin",
    supportSessionId: support.id,
  };
}

export async function writeSupportAudit(
  access: AdminAccess,
  action: string,
  entity: string,
  entityId: string | null,
  payload: Record<string, string | number | boolean | null>,
): Promise<void> {
  if (!access.supportSessionId) return;
  await withDbContext(
    appSql(),
    {
      tenantId: access.tenantId,
      userId: access.session.user.id,
      platformRole: "super_admin",
    },
    async (tx) => {
      await tx`
        insert into audit_log (
          tenant_id, actor_user_id, support_session_id, action, entity, entity_id, payload
        ) values (
          ${access.tenantId}::uuid,
          ${access.session.user.id}::uuid,
          ${access.supportSessionId}::uuid,
          ${action},
          ${entity},
          ${entityId}::uuid,
          ${tx.json(payload)}
        )
      `;
    },
  );
}
