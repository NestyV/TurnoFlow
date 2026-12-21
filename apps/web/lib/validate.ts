import { isValidTimeZone } from "@turnoflow/domain";
import { parsePhoneNumberFromString } from "libphonenumber-js";

const SLUG = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const E164 = /^\+[1-9]\d{7,14}$/;

const CURRENCIES = new Set([
  "ARS", "USD", "EUR", "BRL", "CLP", "UYU", "PYG", "BOB", "PEN", "COP", "MXN",
]);

export const VERTICALS = ["lavadero", "clinica", "laboratorio", "barberia", "restaurante", "otro"] as const;

export function normalizePhone(raw: string): string | null {
  const parsed = raw.trim().startsWith("+")
    ? parsePhoneNumberFromString(raw.trim())
    : parsePhoneNumberFromString(raw.trim(), "AR");
  if (!parsed || !parsed.isValid()) return null;
  const e164 = parsed.format("E.164");
  return E164.test(e164) ? e164 : null;
}

export function isValidSlug(slug: string): boolean {
  return SLUG.test(slug);
}

export function isValidCurrency(code: string): boolean {
  return CURRENCIES.has(code);
}

export function isValidZone(zone: string): boolean {
  return isValidTimeZone(zone);
}
