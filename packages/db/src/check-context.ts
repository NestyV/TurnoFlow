import { loadWebEnv } from "@turnoflow/config";
import { closePools, getSql, withDbContext } from "./index.js";

const env = loadWebEnv();
const sql = getSql(env.DATABASE_URL, 1);
const tenantId = "11111111-1111-4111-8111-111111111111";

try {
  const inside = await withDbContext(sql, { tenantId }, async (tx) => {
    const rows = await tx<{ value: string | null }[]>`
      select nullif(current_setting('app.tenant_id', true), '') as value
    `;
    return rows[0]?.value ?? null;
  });
  if (inside !== tenantId) {
    throw new Error(`context_not_applied:${inside}`);
  }

  const outside = await sql<{ value: string | null }[]>`
    select nullif(current_setting('app.tenant_id', true), '') as value
  `;
  if (outside[0]?.value) {
    throw new Error(`context_leaked:${outside[0].value}`);
  }
  console.log("pool_context_ok");
} catch (error) {
  const message = error instanceof Error ? error.message : "context check failed";
  console.error(message);
  process.exitCode = 1;
} finally {
  await closePools();
}
