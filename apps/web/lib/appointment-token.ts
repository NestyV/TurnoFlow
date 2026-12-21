import { createHmac, timingSafeEqual } from "node:crypto";
import { loadWebEnv } from "@turnoflow/config";

type TokenPayload = {
  appointmentId: string;
  tenantId: string;
  exp: number;
};

function b64url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input) : input;
  return buf.toString("base64url");
}

export function signAppointmentToken(input: {
  appointmentId: string;
  tenantId: string;
  serviceEndsAt: Date;
}): string {
  const env = loadWebEnv();
  const payload: TokenPayload = {
    appointmentId: input.appointmentId,
    tenantId: input.tenantId,
    exp: Math.floor(input.serviceEndsAt.getTime() / 1000) + 30 * 24 * 60 * 60,
  };
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", env.APPOINTMENT_TOKEN_SECRET).update(body).digest();
  return `${body}.${b64url(sig)}`;
}

export function verifyAppointmentToken(token: string): TokenPayload | null {
  const env = loadWebEnv();
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", env.APPOINTMENT_TOKEN_SECRET).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload;
    if (!payload.appointmentId || !payload.tenantId || typeof payload.exp !== "number") return null;
    if (payload.exp * 1000 <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
