import { appSql } from "./db";
import { rateLimited } from "./http";

export async function enforceRateLimit(
  bucketKey: string,
  limit: number,
  windowSeconds: number,
): Promise<Response | null> {
  const sql = appSql();
  const rows = await sql<{ hit_count: number; window_started_at: Date }[]>`
    insert into rate_limit_buckets (bucket_key, window_started_at, hit_count, updated_at)
    values (${bucketKey}, now(), 1, now())
    on conflict (bucket_key) do update set
      hit_count = case
        when rate_limit_buckets.window_started_at + (${windowSeconds}::int * interval '1 second') <= now()
          then 1
        else rate_limit_buckets.hit_count + 1
      end,
      window_started_at = case
        when rate_limit_buckets.window_started_at + (${windowSeconds}::int * interval '1 second') <= now()
          then now()
        else rate_limit_buckets.window_started_at
      end,
      updated_at = now()
    returning hit_count, window_started_at
  `;
  const row = rows[0];
  if (!row || row.hit_count <= limit) return null;
  const elapsed = Math.floor((Date.now() - new Date(row.window_started_at).getTime()) / 1000);
  return rateLimited(windowSeconds - elapsed);
}
