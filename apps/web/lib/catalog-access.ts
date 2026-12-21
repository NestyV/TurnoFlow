import { withDbContext, type DbTx } from "@turnoflow/db";
import { requireAdminAccess, type AdminAccess } from "./admin-access";
import { appSql } from "./db";
import { licenseAllowsCatalogWrite, loadEffectiveEntitlements, type PlanFeatures } from "./entitlements";
import { forbidden, licenseInactive } from "./http";

export function dbCtx(access: AdminAccess) {
  return {
    tenantId: access.tenantId,
    userId: access.session.user.id,
    platformRole: access.role === "super_admin" ? ("super_admin" as const) : null,
  };
}

export async function requireCatalogAccess(
  request: Request,
  write: boolean,
): Promise<{ access: AdminAccess; features: PlanFeatures } | Response> {
  const access = await requireAdminAccess(request);
  if (access instanceof Response) return access;
  if (write && access.role === "staff") return forbidden();

  const loaded = await withDbContext(appSql(), dbCtx(access), async (tx) => {
    const features = await loadEffectiveEntitlements(tx, access.tenantId);
    const writable = write ? await licenseAllowsCatalogWrite(tx, access.tenantId) : true;
    return { features, writable };
  });

  if (!loaded.features) return licenseInactive("Este negocio todavía no tiene un plan activo.");
  if (write && !loaded.writable) return licenseInactive();
  return { access, features: loaded.features };
}

export async function withCatalogTx<T>(access: AdminAccess, fn: (tx: DbTx) => Promise<T>): Promise<T> {
  return withDbContext(appSql(), dbCtx(access), fn);
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

export function isLocalTime(value: string): boolean {
  return TIME.test(value);
}

export function timeAfter(start: string, end: string): boolean {
  return end > start;
}
