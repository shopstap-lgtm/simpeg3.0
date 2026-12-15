import prisma from '../lib/prisma';
import { getCurrentTenantSlug } from '../lib/tenantContext';

const cmsCacheMap = new Map<string, { data: any; expiresAt: number }>();
const CMS_TTL_MS = 60 * 1000; // 60 detik

const unitsCacheMap = new Map<string, { data: any[]; expiresAt: number }>();
const UNITS_TTL_MS = 5 * 60 * 1000; // 5 menit

export async function getCachedCmsConfig() {
  const tenantSlug = getCurrentTenantSlug();
  const now = Date.now();
  const cached = cmsCacheMap.get(tenantSlug);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  const data = await prisma.cmsConfig.findUnique({
    where: { id: 'cms-main' }
  });

  cmsCacheMap.set(tenantSlug, {
    data,
    expiresAt: now + CMS_TTL_MS
  });
  return data;
}

export function invalidateCmsCache(): void {
  cmsCacheMap.delete(getCurrentTenantSlug());
}

export async function getCachedUnits() {
  const tenantSlug = getCurrentTenantSlug();
  const now = Date.now();
  const cached = unitsCacheMap.get(tenantSlug);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  const data = await prisma.unit.findMany({
    orderBy: { namaUnit: 'asc' }
  });

  unitsCacheMap.set(tenantSlug, {
    data,
    expiresAt: now + UNITS_TTL_MS
  });
  return data;
}

export function invalidateUnitsCache(): void {
  unitsCacheMap.delete(getCurrentTenantSlug());
}
