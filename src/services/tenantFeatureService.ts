import { KECAMATAN_LIST } from '../config/kecamatan';
import { getMasterPrisma } from '../lib/prisma';

export interface TenantFeatureItem {
  key: string;
  label: string;
  route: string;
  group: 'public' | 'admin';
  adminMenuId?: string;
}

export const TENANT_FEATURES: TenantFeatureItem[] = [
  // Public menus
  { key: 'pub_absensi', label: 'Rekap Absensi', route: '/absensi', group: 'public' },
  { key: 'pub_ekinerja', label: 'Laporan E-Kinerja', route: '/ekinerja', group: 'public' },
  { key: 'pub_ncr_gaji', label: 'NCR Gaji', route: '/ncr-gaji', group: 'public' },
  { key: 'pub_cuti', label: 'Rekap Cuti', route: '/cuti', group: 'public' },
  { key: 'pub_live_chat', label: 'Live Chat Pegawai', route: 'Widget Chat', group: 'public' },

  // Admin menus
  { key: 'adm_klarifikasi', label: 'Klarifikasi Absensi', route: '/admin/klarifikasi', group: 'admin', adminMenuId: 'klarifikasi' },
  { key: 'adm_ekinerja', label: 'Review E-Kinerja', route: '/admin/ekinerja-review', group: 'admin', adminMenuId: 'ekinerja' },
  { key: 'adm_upload_absensi', label: 'Upload Rekap Absensi', route: '/admin/upload-absensi', group: 'admin', adminMenuId: 'upload_absensi' },
  { key: 'adm_ncr_gaji', label: 'Kelola NCR Gaji', route: '/admin/ncr-gaji', group: 'admin', adminMenuId: 'ncr_gaji' },
  { key: 'adm_forms', label: 'Form & Smart Sheets', route: '/admin/forms', group: 'admin', adminMenuId: 'forms' },
  { key: 'adm_cuti', label: 'Rekap Cuti Pegawai', route: '/admin/cuti', group: 'admin', adminMenuId: 'cuti' },
  { key: 'adm_live_chat', label: 'Live Chat Admin', route: '/admin/live-chat', group: 'admin', adminMenuId: 'live_chat' },
  { key: 'adm_pegawai', label: 'Data Pegawai', route: '/admin/pegawai', group: 'admin', adminMenuId: 'pegawai' },
  { key: 'adm_unit_kerja', label: 'Data Unit Kerja', route: '/admin/unit-kerja', group: 'admin', adminMenuId: 'unit_kerja' },
  { key: 'adm_cms', label: 'CMS Dashboard', route: '/admin/cms', group: 'admin', adminMenuId: 'cms' },
  { key: 'adm_users', label: 'Kelola Admin', route: '/admin/users', group: 'admin', adminMenuId: 'users' },
  { key: 'adm_files', label: 'Manajemen Berkas', route: '/admin/files', group: 'admin', adminMenuId: 'files' },
];

export type TenantFeatureMap = Record<string, boolean>;

const FEATURE_TTL_MS = 60 * 1000;
const featureCache = new Map<string, { data: TenantFeatureMap; expiresAt: number }>();

export function getDefaultTenantFeatures(): TenantFeatureMap {
  const map: TenantFeatureMap = {};
  for (const f of TENANT_FEATURES) {
    map[f.key] = true;
  }
  return map;
}

function normalizeFeatureMap(raw: any): TenantFeatureMap {
  const result = getDefaultTenantFeatures();
  if (raw && typeof raw === 'object') {
    for (const f of TENANT_FEATURES) {
      if (typeof raw[f.key] === 'boolean') {
        result[f.key] = raw[f.key];
      }
    }
  }
  return result;
}

export function invalidateTenantFeaturesCache(slug?: string): void {
  if (slug) {
    featureCache.delete(slug);
  } else {
    featureCache.clear();
  }
}

export async function getTenantFeatures(slug: string): Promise<TenantFeatureMap> {
  const now = Date.now();
  const cached = featureCache.get(slug);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  try {
    const master = getMasterPrisma();
    const record = await master.cmsConfig.findUnique({
      where: { id: `features:${slug}` },
      select: { roleMenuPermissions: true },
    });

    let parsed: any = null;
    if (record?.roleMenuPermissions && record.roleMenuPermissions !== '{}') {
      parsed = JSON.parse(record.roleMenuPermissions);
    }

    const normalized = normalizeFeatureMap(parsed);
    featureCache.set(slug, { data: normalized, expiresAt: now + FEATURE_TTL_MS });
    return normalized;
  } catch (err) {
    console.error(`[TenantFeatures] Failed loading features for ${slug}:`, err);
    return getDefaultTenantFeatures();
  }
}

export async function saveTenantFeatures(slug: string, rawFeatures: Record<string, boolean>): Promise<TenantFeatureMap> {
  const normalized = normalizeFeatureMap(rawFeatures);
  const master = getMasterPrisma();

  await master.cmsConfig.upsert({
    where: { id: `features:${slug}` },
    update: { roleMenuPermissions: JSON.stringify(normalized) },
    create: {
      id: `features:${slug}`,
      roleMenuPermissions: JSON.stringify(normalized),
    },
  });

  invalidateTenantFeaturesCache(slug);
  return normalized;
}

export async function saveFeaturesForAllTenants(rawFeatures: Record<string, boolean>): Promise<void> {
  const normalized = normalizeFeatureMap(rawFeatures);
  const json = JSON.stringify(normalized);
  const master = getMasterPrisma();

  for (const kec of KECAMATAN_LIST) {
    await master.cmsConfig.upsert({
      where: { id: `features:${kec.slug}` },
      update: { roleMenuPermissions: json },
      create: {
        id: `features:${kec.slug}`,
        roleMenuPermissions: json,
      },
    });
    invalidateTenantFeaturesCache(kec.slug);
  }
}

export function getFirstEnabledAdminRoute(features: TenantFeatureMap): string {
  for (const f of TENANT_FEATURES) {
    if (f.group === 'admin' && features[f.key] !== false) {
      return f.route;
    }
  }
  return '/admin/login';
}
