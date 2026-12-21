export type DurationMode = "simple" | "params" | "advanced";
export type AttributeTier = "basic" | "plus" | "full";
export type AttributeValue = string | boolean | number;

export type CatalogAttribute = {
  key: string;
  valueType: "boolean" | "enum" | "integer";
  tier: AttributeTier;
  required: boolean;
  minInt: number | null;
  maxInt: number | null;
  options: { value: string; durationDeltaMinutes: number; priceDeltaMinor: number }[];
};

export type DurationRule = {
  id: string;
  priority: number;
  condition: { all: { attr: string; eq: AttributeValue }[] };
  effect: "add_minutes" | "set_minutes";
  minutes: number;
};

export type DurationInput = {
  baseDurationMinutes: number;
  basePriceMinor: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  durationMode: DurationMode;
  buffersEnabled: boolean;
  attributes: CatalogAttribute[];
  rules: DurationRule[];
  values: Record<string, AttributeValue>;
};

export type DurationResult =
  | {
      ok: true;
      minutes: number;
      priceMinor: number;
      bufferBeforeMinutes: number;
      bufferAfterMinutes: number;
      values: Record<string, AttributeValue>;
    }
  | { ok: false; code: "VALIDATION_ERROR" | "DURATION_INVALID" | "PRICE_INVALID"; message: string };

export function attributeAllowed(tier: AttributeTier, mode: DurationMode): boolean {
  if (tier === "basic") return true;
  if (tier === "plus") return mode === "params" || mode === "advanced";
  return mode === "advanced";
}

export function computeDurationPrice(input: DurationInput): DurationResult {
  const allowed = input.attributes.filter((attr) => attributeAllowed(attr.tier, input.durationMode));
  const allowedKeys = new Set(allowed.map((attr) => attr.key));

  for (const key of Object.keys(input.values)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, code: "VALIDATION_ERROR", message: "Hay un atributo que este plan no admite." };
    }
  }

  const normalized: Record<string, AttributeValue> = {};
  for (const attr of allowed) {
    const raw = input.values[attr.key];
    if (raw === undefined) {
      if (attr.required) {
        return { ok: false, code: "VALIDATION_ERROR", message: `Falta ${attr.key}.` };
      }
      continue;
    }
    if (attr.valueType === "boolean") {
      if (raw !== true && raw !== false) {
        return { ok: false, code: "VALIDATION_ERROR", message: `${attr.key} tiene que ser verdadero o falso.` };
      }
      normalized[attr.key] = raw;
    } else if (attr.valueType === "integer") {
      if (typeof raw !== "number" || !Number.isInteger(raw)) {
        return { ok: false, code: "VALIDATION_ERROR", message: `${attr.key} tiene que ser un entero.` };
      }
      if (attr.minInt !== null && raw < attr.minInt) {
        return { ok: false, code: "VALIDATION_ERROR", message: `${attr.key} está fuera de rango.` };
      }
      if (attr.maxInt !== null && raw > attr.maxInt) {
        return { ok: false, code: "VALIDATION_ERROR", message: `${attr.key} está fuera de rango.` };
      }
      normalized[attr.key] = raw;
    } else {
      if (typeof raw !== "string" || !attr.options.some((option) => option.value === raw)) {
        return { ok: false, code: "VALIDATION_ERROR", message: `${attr.key} no es una opción válida.` };
      }
      normalized[attr.key] = raw;
    }
  }

  let minutes = input.baseDurationMinutes;
  let priceMinor = input.basePriceMinor;

  for (const attr of allowed) {
    const value = normalized[attr.key];
    if (value === undefined) continue;
    if (input.durationMode === "simple" && attr.tier !== "basic") continue;
    const optionValue =
      attr.valueType === "boolean" ? (value === true ? "true" : null) : String(value);
    if (!optionValue) continue;
    const option = attr.options.find((item) => item.value === optionValue);
    if (!option) continue;
    minutes += option.durationDeltaMinutes;
    priceMinor += option.priceDeltaMinor;
  }

  if (input.durationMode === "advanced") {
    const rules = [...input.rules].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
    for (const rule of rules) {
      const matches = rule.condition.all.every((clause) => normalized[clause.attr] === clause.eq);
      if (!matches) continue;
      if (rule.effect === "add_minutes") minutes += rule.minutes;
      if (rule.effect === "set_minutes") minutes = rule.minutes;
    }
  }

  if (minutes < 5 || minutes > 720) {
    return { ok: false, code: "DURATION_INVALID", message: "La duración quedó fuera de 5 a 720 minutos." };
  }
  if (priceMinor < 0) {
    return { ok: false, code: "PRICE_INVALID", message: "El precio no puede ser negativo." };
  }

  return {
    ok: true,
    minutes,
    priceMinor,
    bufferBeforeMinutes: input.buffersEnabled ? input.bufferBeforeMinutes : 0,
    bufferAfterMinutes: input.buffersEnabled ? input.bufferAfterMinutes : 0,
    values: normalized,
  };
}
