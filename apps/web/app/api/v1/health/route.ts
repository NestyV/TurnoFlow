import { logEvent, loadWebEnv } from "@turnoflow/config";
import { checkDatabase } from "@turnoflow/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const env = loadWebEnv();
    const ok = await checkDatabase(env.DATABASE_URL, env.DATABASE_POOL_MAX);
    if (!ok) {
      return Response.json({ ok: false }, { status: 503 });
    }
    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.name : "Error";
    logEvent("web", "error", "health_failed", { error: message });
    return Response.json({ ok: false }, { status: 503 });
  }
}
