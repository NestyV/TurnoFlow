import { hashPassword, verifyPassword } from "@turnoflow/db";
import { flattenZodFields, unauthorized, validationError } from "./http";
import {
  activeMembership,
  buildAuthPayload,
  createSession,
  findUserByEmail,
  listMemberships,
  loadSession,
  renewAdminSession,
  sessionCookie,
  updatePasswordHash,
  type AuthPayload,
  type SessionRecord,
} from "./session";
import { z } from "zod";

const loginSchema = z.object({
  email: z.string().trim().regex(/^[^\s@]+@[^\s@]+$/),
  password: z.string().min(1),
  portal: z.enum(["admin", "platform"]),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(10),
});

let dummyHashPromise: Promise<string> | null = null;

function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword("timing-safe-dummy-password");
  return dummyHashPromise;
}

const LOGIN_FAILED = "Email o contraseña incorrectos.";

export async function parseJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function login(request: Request): Promise<Response> {
  const parsed = loginSchema.safeParse(await parseJson(request));
  if (!parsed.success) {
    return validationError(flattenZodFields(parsed.error.issues));
  }

  const { email, password, portal } = parsed.data;
  const user = await findUserByEmail(email);
  const hash = user?.password_hash ?? (await dummyHash());
  const passwordOk = await verifyPassword(hash, password);

  if (!user || !user.password_hash || !passwordOk) {
    return unauthorized(LOGIN_FAILED);
  }

  if (portal === "platform" && user.platform_role !== "super_admin") {
    return unauthorized(LOGIN_FAILED);
  }

  const memberships = await listMemberships(user.id);
  if (portal === "admin" && !activeMembership(memberships)) {
    return unauthorized(LOGIN_FAILED);
  }

  const session = await createSession({
    userId: user.id,
    portal,
    userAgent: request.headers.get("user-agent"),
    ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  });

  const payload = await buildAuthPayload({
    sessionId: "",
    portal,
    expiresAt: session.expiresAt,
    passwordHash: user.password_hash,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      platformRole: user.platform_role === "super_admin" ? "super_admin" : null,
    },
  });

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "set-cookie": sessionCookie(session.token, session.expiresAt),
    },
  });
}

export async function requireSession(request: Request): Promise<SessionRecord | Response> {
  const session = await loadSession(request);
  if (!session) return unauthorized();
  return session;
}

export async function me(request: Request): Promise<Response> {
  const session = await requireSession(request);
  if (session instanceof Response) return session;
  const payload = await buildAuthPayload(session);
  const renewed = await renewAdminSession(session);
  const headers = new Headers({ "content-type": "application/json" });
  if (renewed) {
    const token = request.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("tf_session="))
      ?.slice("tf_session=".length);
    if (token) headers.set("set-cookie", sessionCookie(token, renewed));
  }
  return new Response(JSON.stringify(payload), { status: 200, headers });
}

export async function changePassword(request: Request): Promise<Response> {
  const session = await requireSession(request);
  if (session instanceof Response) return session;
  const parsed = changePasswordSchema.safeParse(await parseJson(request));
  if (!parsed.success) {
    return validationError(flattenZodFields(parsed.error.issues));
  }
  if (!session.passwordHash || !(await verifyPassword(session.passwordHash, parsed.data.currentPassword))) {
    return unauthorized("La contraseña actual no es correcta.");
  }
  await updatePasswordHash(session.user.id, await hashPassword(parsed.data.newPassword));
  return Response.json({ ok: true });
}

export function tenantContext(session: SessionRecord, memberships: AuthPayload["memberships"]) {
  if (session.portal !== "admin") return null;
  return activeMembership(memberships);
}
