import prisma from '../lib/prisma';

let cmsCache: { data: any; expiresAt: number } | null = null;
const CMS_TTL_MS = 60 * 1000; // 60 detik

let unitsCache: { data: any[]; expiresAt: number } | null = null;
const UNITS_TTL_MS = 5 * 60 * 1000; // 5 menit

export async function getCachedCmsConfig() {
  const now = Date.now();
  if (cmsCache && now < cmsCache.expiresAt) {
    return cmsCache.data;
  }

  const data = await prisma.cmsConfig.findUnique({
    where: { id: 'cms-main' }
  });

  cmsCache = {
    data,
    expiresAt: now + CMS_TTL_MS
  };
  return data;
}

export function invalidateCmsCache(): void {
  cmsCache = null;
}

export async function getCachedUnits() {
  const now = Date.now();
  if (unitsCache && now < unitsCache.expiresAt) {
    return unitsCache.data;
  }

  const data = await prisma.unit.findMany({
    orderBy: { namaUnit: 'asc' }
  });

  unitsCache = {
    data,
    expiresAt: now + UNITS_TTL_MS
  };
  return data;
}

export function invalidateUnitsCache(): void {
  unitsCache = null;
}
