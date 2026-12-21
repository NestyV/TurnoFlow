import { DateTime } from "luxon";

export type LocalWindow = { start: string; end: string };
export type BusyRange = { start: Date; end: Date };

export type DayScheduleInput = {
  weekday: number;
  exception: { kind: "closed" | "custom_hours"; start: string | null; end: string | null } | null;
  ownRows: { weekday: number; start: string; end: string; breaks: LocalWindow[] }[];
  tenantException: { kind: "closed" | "custom_hours"; start: string | null; end: string | null } | null;
  tenantRows: { weekday: number; start: string; end: string; breaks: LocalWindow[] }[];
  isTenant: boolean;
};

function parseHm(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function formatHm(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function subtractBreaks(window: LocalWindow, breaks: LocalWindow[]): LocalWindow[] {
  let parts = [{ start: parseHm(window.start), end: parseHm(window.end) }];
  for (const br of breaks) {
    const bStart = parseHm(br.start);
    const bEnd = parseHm(br.end);
    const next: { start: number; end: number }[] = [];
    for (const part of parts) {
      if (bEnd <= part.start || bStart >= part.end) {
        next.push(part);
        continue;
      }
      if (bStart > part.start) next.push({ start: part.start, end: bStart });
      if (bEnd < part.end) next.push({ start: bEnd, end: part.end });
    }
    parts = next;
  }
  return parts.filter((part) => part.end > part.start).map((part) => ({
    start: formatHm(part.start),
    end: formatHm(part.end),
  }));
}

function windowsFromRows(
  rows: { weekday: number; start: string; end: string; breaks: LocalWindow[] }[],
  weekday: number,
): LocalWindow[] {
  return rows
    .filter((row) => row.weekday === weekday)
    .flatMap((row) => subtractBreaks({ start: row.start.slice(0, 5), end: row.end.slice(0, 5) }, row.breaks));
}

export function dayWindows(input: DayScheduleInput): LocalWindow[] {
  if (input.exception) {
    if (input.exception.kind === "closed") return [];
    if (input.exception.start && input.exception.end) {
      return [{ start: input.exception.start.slice(0, 5), end: input.exception.end.slice(0, 5) }];
    }
    return [];
  }
  if (input.ownRows.length > 0) {
    return windowsFromRows(input.ownRows, input.weekday);
  }
  if (input.isTenant) return [];
  if (input.tenantException) {
    if (input.tenantException.kind === "closed") return [];
    if (input.tenantException.start && input.tenantException.end) {
      return [
        {
          start: input.tenantException.start.slice(0, 5),
          end: input.tenantException.end.slice(0, 5),
        },
      ];
    }
    return [];
  }
  return windowsFromRows(input.tenantRows, input.weekday);
}

export function localToUtc(date: string, hm: string, zone: string): Date {
  return DateTime.fromISO(`${date}T${hm}`, { zone }).toUTC().toJSDate();
}

export function utcToLocalLabel(instant: Date, zone: string): string {
  return DateTime.fromJSDate(instant, { zone: "utc" }).setZone(zone).toFormat("HH:mm");
}

export function rangesOverlap(a: BusyRange, b: BusyRange): boolean {
  return a.start < b.end && b.start < a.end;
}

export function fitsWindows(
  busyStart: Date,
  busyEnd: Date,
  date: string,
  zone: string,
  windows: LocalWindow[],
): boolean {
  return windows.some((window) => {
    const start = localToUtc(date, window.start, zone);
    const end = localToUtc(date, window.end, zone);
    return busyStart >= start && busyEnd <= end;
  });
}

export type SlotCandidate = {
  start: Date;
  label: string;
  serviceEnd: Date;
  busyStart: Date;
  busyEnd: Date;
};

export function buildDaySlots(input: {
  date: string;
  zone: string;
  windows: LocalWindow[];
  stepMinutes: number;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
}): SlotCandidate[] {
  const slots: SlotCandidate[] = [];
  for (const window of input.windows) {
    let cursor = parseHm(window.start);
    const windowEnd = parseHm(window.end);
    while (cursor + input.durationMinutes <= windowEnd) {
      const label = formatHm(cursor);
      const start = localToUtc(input.date, label, input.zone);
      const serviceEnd = new Date(start.getTime() + input.durationMinutes * 60_000);
      const busyStart = new Date(start.getTime() - input.bufferBeforeMinutes * 60_000);
      const busyEnd = new Date(serviceEnd.getTime() + input.bufferAfterMinutes * 60_000);
      if (fitsWindows(busyStart, busyEnd, input.date, input.zone, [window])) {
        slots.push({ start, label, serviceEnd, busyStart, busyEnd });
      }
      cursor += input.stepMinutes;
    }
  }
  return slots;
}

export function slotIsOpen(input: {
  slot: SlotCandidate;
  now: Date;
  minLeadMinutes: number;
  busy: BusyRange[];
  capacity: number;
}): boolean {
  const lead = new Date(input.now.getTime() + input.minLeadMinutes * 60_000);
  if (input.slot.start < lead) return false;
  const overlapping = input.busy.filter((range) =>
    rangesOverlap(range, { start: input.slot.busyStart, end: input.slot.busyEnd }),
  ).length;
  return overlapping < input.capacity;
}
