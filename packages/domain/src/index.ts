import { DateTime } from "luxon";

export function utcNowIso(): string {
  return DateTime.utc().toISO() ?? new Date().toISOString();
}
