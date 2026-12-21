import { DateTime } from "luxon";

export {
  attributeAllowed,
  computeDurationPrice,
  type AttributeValue,
  type CatalogAttribute,
  type DurationMode,
  type DurationRule,
} from "./duration.js";
export {
  buildDaySlots,
  dayWindows,
  fitsWindows,
  localToUtc,
  rangesOverlap,
  slotIsOpen,
  utcToLocalLabel,
  type BusyRange,
  type LocalWindow,
} from "./availability.js";

export function utcNowIso(): string {
  return DateTime.utc().toISO() ?? new Date().toISOString();
}

export function isValidTimeZone(zone: string): boolean {
  return DateTime.now().setZone(zone).isValid;
}

export function addCalendarMonths(start: Date, months: number): Date {
  return DateTime.fromJSDate(start, { zone: "utc" }).plus({ months }).toJSDate();
}

export function addDays(start: Date, days: number): Date {
  return DateTime.fromJSDate(start, { zone: "utc" }).plus({ days }).toJSDate();
}

export type EffectiveLicenseStatus =
  | "sin_licencia"
  | "operativa"
  | "por_vencer"
  | "en_gracia"
  | "vencida"
  | "suspendida";

export function effectiveLicenseStatus(input: {
  tenantStatus: string;
  subscriptionStatus: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  graceEndsAt: Date | null;
  now?: Date;
}): EffectiveLicenseStatus {
  const now = input.now ?? new Date();
  if (input.tenantStatus === "suspended" || input.subscriptionStatus === "suspended") {
    return "suspendida";
  }
  if (
    !input.subscriptionStatus ||
    !input.startsAt ||
    !input.endsAt ||
    !input.graceEndsAt ||
    input.tenantStatus === "pending_activation" ||
    input.tenantStatus === "draft"
  ) {
    return "sin_licencia";
  }
  if (input.subscriptionStatus === "expired" || now >= input.graceEndsAt) {
    return "vencida";
  }
  if (input.subscriptionStatus === "active" && now >= input.endsAt && now < input.graceEndsAt) {
    return "en_gracia";
  }
  if (input.subscriptionStatus === "active" && now >= input.startsAt && now < input.endsAt) {
    const msLeft = input.endsAt.getTime() - now.getTime();
    return msLeft <= 14 * 24 * 60 * 60 * 1000 ? "por_vencer" : "operativa";
  }
  return "sin_licencia";
}
