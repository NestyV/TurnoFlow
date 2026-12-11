import { logEvent, loadWorkerEnv } from "@turnoflow/config";
import { checkDatabase, closePools } from "@turnoflow/db";
import { utcNowIso } from "@turnoflow/domain";

const env = loadWorkerEnv();
let stopping = false;

function heartbeat() {
  logEvent("worker", "info", "worker_heartbeat", { at: utcNowIso() });
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logEvent("worker", "info", "worker_shutdown", { signal });
  await closePools();
  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

const dbOk = await checkDatabase(env.DATABASE_URL, env.WORKER_DATABASE_POOL_MAX);
if (!dbOk) {
  logEvent("worker", "error", "database_unreachable");
  process.exit(1);
}

heartbeat();
setInterval(heartbeat, 60_000);
