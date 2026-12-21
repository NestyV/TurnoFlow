import { createHash, randomBytes } from "node:crypto";
import { loadWebEnv } from "@turnoflow/config";
import { getSql, verifyPassword, withDbContext, type DbTx } from "@turnoflow/db";

export const SESSION_COOKIE = "tf_session";

const ADMIN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ADMIN_RENEW_MS = 7 * 24 * 60 * 60 * 1000;
const PLATFORM_TTL_MS = 12 * 60 * 60 * 1000;

export type Portal = "admin" | "platform";

export type Membership = {
  tenantId: string;
  role: "admin" | "staff";
  status: "active" | "disabled";
  slug: string;
  name: string;
};

export type AuthUser = {
  id: string;
  email: string | null;
  name: string;
  platformRole: "super_admin" | null;
};

export type SessionRecord = {
  sessionId: string;
  user: AuthUser;
  portal: Portal;
  expiresAt: Date;
  passwordHash: string | null;
};

export type AuthPayload = {
  user: AuthUser;
  portal: Portal;
  mustChangePassword: boolean;
  memberships: Membership[];
};

function sql() {
  const env = loadWebEnv();
  return getSql(env.DATABASE_URL, env.DATABASE_POOL_MAX);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function cookieSecure(): boolean {
  return loadWebEnv().APP_BASE_URL.startsWith("https://");
}

export function sessionCookie(token: string, expiresAt: Date): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Expires=${expiresAt.toUTCString()}`,
  ];
  if (cookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(): string {
  const parts = [
    `${SESSION_COOKIE}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "Max-Age=0",
  ];
  if (cookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

export function readSessionToken(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      const value = rest.join("=");
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || null;
  return request.headers.get("x-real-ip");
}

export async function findUserByEmail(email: string) {
  const rows = await sql()<
    {
      id: string;
      email: string | null;
      password_hash: string | null;
      name: string;
      platform_role: string | null;
    }[]
  >`select * from auth_find_user_by_email(${email})`;
  return rows[0] ?? null;
}

export async function listMemberships(userId: string): Promise<Membership[]> {
  const rows = await sql()<
    { tenant_id: string; role: "admin" | "staff"; status: "active" | "disabled"; slug: string; name: string }[]
  >`select * from auth_list_memberships(${userId}::uuid)`;
  return rows.map((row) => ({
    tenantId: row.tenant_id,
    role: row.role,
    status: row.status,
    slug: row.slug,
    name: row.name,
  }));
}

export async function mustChangePassword(user: AuthUser, passwordHash: string | null): Promise<boolean> {
  if (user.platformRole !== "super_admin" || !passwordHash) return false;
  const bootstrap = loadWebEnv().PLATFORM_BOOTSTRAP_PASSWORD;
  if (!bootstrap) return false;
  return verifyPassword(passwordHash, bootstrap);
}

export async function buildAuthPayload(session: SessionRecord): Promise<AuthPayload> {
  return {
    user: session.user,
    portal: session.portal,
    mustChangePassword: await mustChangePassword(session.user, session.passwordHash),
    memberships: await listMemberships(session.user.id),
  };
}

export async function createSession(input: {
  userId: string;
  portal: Portal;
  userAgent: string | null;
  ip: string | null;
}): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const tokenHash = hashSessionToken(token);
  const ttl = input.portal === "platform" ? PLATFORM_TTL_MS : ADMIN_TTL_MS;
  const expiresAt = new Date(Date.now() + ttl);
  await withDbContext(sql(), { userId: input.userId }, async (tx) => {
    await tx`
      insert into sessions (user_id, token_hash, portal, expires_at, user_agent, ip)
      values (${input.userId}::uuid, ${tokenHash}, ${input.portal}, ${expiresAt.toISOString()}::timestamptz, ${input.userAgent}, ${input.ip})
    `;
  });
  return { token, expiresAt };
}

export async function loadSession(request: Request): Promise<SessionRecord | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const rows = await sql()<
    {
      session_id: string;
      user_id: string;
      portal: Portal;
      expires_at: Date;
      revoked_at: Date | null;
      email: string | null;
      password_hash: string | null;
      name: string;
      platform_role: string | null;
    }[]
  >`select * from auth_find_session(${tokenHash})`;
  const row = rows[0];
  if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now()) {
    return null;
  }
  return {
    sessionId: row.session_id,
    portal: row.portal,
    expiresAt: new Date(row.expires_at),
    passwordHash: row.password_hash,
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      platformRole: row.platform_role === "super_admin" ? "super_admin" : null,
    },
  };
}

export async function renewAdminSession(session: SessionRecord): Promise<Date | null> {
  if (session.portal !== "admin") return null;
  const remaining = session.expiresAt.getTime() - Date.now();
  if (remaining >= ADMIN_RENEW_MS) return null;
  const expiresAt = new Date(Date.now() + ADMIN_TTL_MS);
  await withDbContext(sql(), { userId: session.user.id }, async (tx) => {
    await tx`
      update sessions
      set expires_at = ${expiresAt.toISOString()}::timestamptz
      where id = ${session.sessionId}::uuid
        and revoked_at is null
    `;
  });
  return expiresAt;
}

export async function revokeSession(session: SessionRecord): Promise<void> {
  await withDbContext(sql(), { userId: session.user.id }, async (tx) => {
    await tx`
      update sessions
      set revoked_at = now()
      where id = ${session.sessionId}::uuid
        and revoked_at is null
    `;
  });
}

export async function updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
  await withDbContext(sql(), { userId }, async (tx: DbTx) => {
    await tx`
      update users
      set password_hash = ${passwordHash}, updated_at = now()
      where id = ${userId}::uuid
    `;
  });
}

export function activeMembership(memberships: Membership[]): Membership | null {
  const active = memberships.filter((item) => item.status === "active");
  return active.length === 1 ? active[0] ?? null : active[0] ?? null;
}
