import { logEvent, loadWebEnv } from "@turnoflow/config";
import { closePools, getSql } from "./index.js";
import { hashPassword } from "./password.js";

const env = loadWebEnv();
const sql = getSql(env.DATABASE_URL_MIGRATOR, 1, () => undefined);

try {
  const existing = await sql<{ id: string }[]>`
    select id from users where platform_role = 'super_admin' limit 1
  `;
  if (existing[0]) {
    logEvent("web", "info", "bootstrap_skipped");
  } else {
    const email = env.PLATFORM_BOOTSTRAP_EMAIL;
    const password = env.PLATFORM_BOOTSTRAP_PASSWORD;
    if (!email || !password) {
      throw new Error("PLATFORM_BOOTSTRAP_EMAIL and PLATFORM_BOOTSTRAP_PASSWORD are required");
    }
    const passwordHash = await hashPassword(password);
    await sql`
      insert into users (email, password_hash, name, platform_role)
      values (${email}, ${passwordHash}, ${env.PLATFORM_BOOTSTRAP_NAME}, 'super_admin')
    `;
    logEvent("web", "info", "bootstrap_created");
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "bootstrap failed";
  logEvent("web", "error", "bootstrap_failed", { error: message.slice(0, 300) });
  process.exitCode = 1;
} finally {
  await closePools();
}
