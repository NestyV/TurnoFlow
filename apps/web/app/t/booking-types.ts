export type PublicTenant = {
  slug: string;
  name: string;
  timezone: string;
  currency: string;
  publicIntro: string;
  publicBookingEnabled: boolean;
  status: string;
  bookingMode: "self_service" | "assisted";
  publicCta: string;
  branding: {
    level: "basic" | "plus" | "full";
    primary: string;
    accent: string;
    background: string;
    logoUrl: string;
  };
};

export type CatalogAttribute = {
  key: string;
  valueType: "boolean" | "enum" | "integer";
  required: boolean;
  minInt: number | null;
  maxInt: number | null;
  options: { value: string; durationDeltaMinutes: number; priceDeltaMinor: number }[];
};

export type PublicCatalog = {
  attendantLabel: string;
  allowCustomerPickAttendant: boolean;
  browseByTime: boolean;
  bookingMode: "self_service" | "assisted";
  maxAdvanceDays: number;
  timezone: string;
  services: {
    id: string;
    name: string;
    baseDurationMinutes: number;
    basePriceMinor: number;
    assignmentMode: "staff" | "resource" | "staff_and_resource";
    allowAny: boolean;
    attributes: CatalogAttribute[];
  }[];
  staff: { id: string; displayName: string }[];
  resources: { id: string; name: string; seats: number | null }[];
};

export type Slot = { start: string; label: string };

export type AppointmentView = {
  id: string;
  status: string;
  slug: string;
  serviceId: string;
  staffId: string | null;
  resourceId: string | null;
  serviceName: string;
  attendantName: string;
  start: string | null;
  end: string | null;
  preferredStart: string | null;
  priceMinor: number;
  currency: string;
  durationMinutes: number;
  manageToken: string;
};

export function formatPrice(priceMinor: number, currency: string): string {
  return `${currency} ${(priceMinor / 100).toFixed(2)}`;
}

export function formatWhen(iso: string | null, zone: string): { date: string; time: string } {
  if (!iso) return { date: "A confirmar", time: "" };
  const date = new Date(iso).toLocaleDateString("es-AR", {
    timeZone: zone,
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const time = new Date(iso).toLocaleTimeString("es-AR", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return { date, time };
}

export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
