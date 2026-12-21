import postgres, { type Sql, type TransactionSql } from "postgres";

const pools = new Map<string, Sql>();

export type DbSql = Sql;
export type DbTx = TransactionSql;

export type DbContext = {
  tenantId?: string | null;
  userId?: string | null;
  platformRole?: "super_admin" | null;
  actor?: string | null;
};

export function getSql(
  databaseUrl: string,
  max: number,
  onnotice?: (notice: unknown) => void,
): Sql {
  const existing = pools.get(databaseUrl);
  if (existing) return existing;
  const sql = postgres(databaseUrl, {
    max,
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 10,
    ...(onnotice ? { onnotice } : {}),
    connection: {
      application_name: "turnoflow",
    },
  });
  pools.set(databaseUrl, sql);
  return sql;
}

export async function checkDatabase(databaseUrl: string, max: number): Promise<boolean> {
  const sql = getSql(databaseUrl, max);
  const rows = await sql<{ ok: number }[]>`select 1 as ok`;
  return rows[0]?.ok === 1;
}

export async function applyDbContext(tx: TransactionSql, ctx: DbContext): Promise<void> {
  if (ctx.tenantId) {
    await tx`select set_config('app.tenant_id', ${ctx.tenantId}, true)`;
  }
  if (ctx.userId) {
    await tx`select set_config('app.user_id', ${ctx.userId}, true)`;
  }
  if (ctx.platformRole) {
    await tx`select set_config('app.platform_role', ${ctx.platformRole}, true)`;
  }
  if (ctx.actor) {
    await tx`select set_config('app.actor', ${ctx.actor}, true)`;
  }
}

export async function withDbContext<T>(
  sql: Sql,
  ctx: DbContext,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  const result = await sql.begin(async (tx) => {
    await applyDbContext(tx, ctx);
    return fn(tx);
  });
  return result as T;
}

export async function closePools(): Promise<void> {
  await Promise.all([...pools.values()].map((sql) => sql.end({ timeout: 5 })));
  pools.clear();
}

export { hashPassword, verifyPassword } from "./password.js";
