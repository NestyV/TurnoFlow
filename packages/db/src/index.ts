import postgres, { type Sql } from "postgres";

const pools = new Map<string, Sql>();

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

export async function closePools(): Promise<void> {
  await Promise.all([...pools.values()].map((sql) => sql.end({ timeout: 5 })));
  pools.clear();
}
