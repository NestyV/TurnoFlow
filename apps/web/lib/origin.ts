import { loadWebEnv } from "@turnoflow/config";
import { forbidden } from "./http";

export function requireMutationOrigin(request: Request): Response | null {
  const env = loadWebEnv();
  const origin = request.headers.get("origin");
  const expected = new URL(env.APP_BASE_URL).origin;
  if (!origin || origin !== expected) {
    return forbidden();
  }
  return null;
}
