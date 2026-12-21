import { loadWebEnv } from "@turnoflow/config";
import { getSql } from "@turnoflow/db";

export function appSql() {
  const env = loadWebEnv();
  return getSql(env.DATABASE_URL, env.DATABASE_POOL_MAX);
}
