import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logEvent, loadWebEnv } from "@turnoflow/config";
import { closePools, getSql } from "./index.js";

const env = loadWebEnv();
const sql = getSql(env.DATABASE_URL_MIGRATOR, 1, () => undefined);
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../migrations");

try {
  await sql.unsafe(`
    create table if not exists schema_migrations (
      id text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const applied = await sql<{ id: string }[]>`select id from schema_migrations`;
  const done = new Set(applied.map((row) => row.id));
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const id = file.replace(/\.sql$/, "");
    if (done.has(id)) continue;
    const body = readFileSync(join(migrationsDir, file), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`insert into schema_migrations (id) values (${id})`;
    });
    logEvent("web", "info", "migration_applied", { id });
  }

  logEvent("web", "info", "migrator_ok");
} catch (error) {
  const message = error instanceof Error ? error.message : "migration failed";
  logEvent("web", "error", "migrator_failed", { error: message.slice(0, 300) });
  process.exitCode = 1;
} finally {
  await closePools();
}
