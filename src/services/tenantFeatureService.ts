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
  { key: 'pub_surat_generator', label: 'Generate Surat / Formulir', route: '/surat', group: 'public' },
  { key: 'pub_live_chat', label: 'Live Chat Pegawai', route: 'Widget Chat', group: 'public' },

  // Admin menus
  { key: 'adm_klarifikasi', label: 'Klarifikasi Absensi', route: '/admin/klarifikasi', group: 'admin', adminMenuId: 'klarifikasi' },
  { key: 'adm_ekinerja', label: 'Review E-Kinerja', route: '/admin/ekinerja-review', group: 'admin', adminMenuId: 'ekinerja' },
  { key: 'adm_upload_absensi', label: 'Upload Rekap Absensi', route: '/admin/upload-absensi', group: 'admin', adminMenuId: 'upload_absensi' },
  { key: 'adm_ncr_gaji', label: 'Kelola NCR Gaji', route: '/admin/ncr-gaji', group: 'admin', adminMenuId: 'ncr_gaji' },
  { key: 'adm_forms', label: 'Form & Smart Sheets', route: '/admin/forms', group: 'admin', adminMenuId: 'forms' },
  { key: 'adm_surat_generator', label: 'Generator Surat (.docx)', route: '/admin/surat-generator', group: 'admin', adminMenuId: 'surat_generator' },
  { key: 'adm_cuti', label: 'Rekap Cuti Pegawai', route: '/admin/cuti', group: 'admin', adminMenuId: 'cuti' },
  { key: 'adm_live_chat', label: 'Live Chat Admin', route: '/admin/live-chat', group: 'admin', adminMenuId: 'live_chat' },
  { key: 'adm_pegawai', label: 'Data Pegawai', route: '/admin/pegawai', group: 'admin', adminMenuId: 'pegawai' },
  { key: 'adm_unit_kerja', label: 'Data Unit Kerja', route: '/admin/unit-kerja', group: 'admin', adminMenuId: 'unit_kerja' },
  { key: 'adm_cms', label: 'CMS Dashboard', route: '/admin/cms', group: 'admin', adminMenuId: 'cms' },
  { key: 'adm_users', label: 'Kelola Admin', route: '/admin/users', group: 'admin', adminMenuId: 'users' },
  { key: 'adm_files', label: 'Manajemen Berkas', route: '/admin/files', group: 'admin', adminMenuId: 'files' },
];

export type TenantFeatureMap = Record<string, boolean>;
export type AbsensiPublicMode = 'PER_PEGAWAI' | 'PER_SEKOLAH';

export interface TenantSettings {
  features: TenantFeatureMap;
  absensiPublicMode: AbsensiPublicMode;
  ncrPerPegawaiEnabled: boolean;
  ncrPerSekolahEnabled: boolean;
}

export interface TenantModeOptions {
  absensiPublicMode?: AbsensiPublicMode;
  ncrPerPegawaiEnabled?: boolean;
  ncrPerSekolahEnabled?: boolean;
}

const FEATURE_TTL_MS = 60 * 1000;
const settingsCache = new Map<string, { data: TenantSettings; expiresAt: number }>();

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
    settingsCache.delete(slug);
  } else {
    settingsCache.clear();
  }
}

export async function getTenantSettings(slug: string): Promise<TenantSettings> {
  const now = Date.now();
  const cached = settingsCache.get(slug);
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

    const features = normalizeFeatureMap(parsed);
    const rawMode = parsed?.__absensiPublicMode;
    const absensiPublicMode: AbsensiPublicMode =
      rawMode === 'PER_SEKOLAH' ? 'PER_SEKOLAH' : 'PER_PEGAWAI';
    const ncrPerPegawaiEnabled =
      typeof parsed?.__ncrPerPegawaiEnabled === 'boolean' ? parsed.__ncrPerPegawaiEnabled : true;
    const ncrPerSekolahEnabled =
      typeof parsed?.__ncrPerSekolahEnabled === 'boolean' ? parsed.__ncrPerSekolahEnabled : true;

    const result: TenantSettings = {
      features,
      absensiPublicMode,
      ncrPerPegawaiEnabled,
      ncrPerSekolahEnabled,
    };
    settingsCache.set(slug, { data: result, expiresAt: now + FEATURE_TTL_MS });
    return result;
  } catch (err) {
    console.error(`[TenantFeatures] Failed loading features for ${slug}:`, err);
    return {
      features: getDefaultTenantFeatures(),
      absensiPublicMode: 'PER_PEGAWAI',
      ncrPerPegawaiEnabled: true,
      ncrPerSekolahEnabled: true,
    };
  }
}

export async function getTenantFeatures(slug: string): Promise<TenantFeatureMap> {
  const settings = await getTenantSettings(slug);
  return settings.features;
}

export async function getTenantAbsensiMode(slug: string): Promise<AbsensiPublicMode> {
  const settings = await getTenantSettings(slug);
  return settings.absensiPublicMode;
}

export async function saveTenantFeatures(
  slug: string,
  rawFeatures: Record<string, boolean>,
  modes?: TenantModeOptions
): Promise<TenantFeatureMap> {
  const normalized = normalizeFeatureMap(rawFeatures);
  const existing = await getTenantSettings(slug);
  const payload = {
    ...normalized,
    __absensiPublicMode: modes?.absensiPublicMode || existing.absensiPublicMode,
    __ncrPerPegawaiEnabled:
      typeof modes?.ncrPerPegawaiEnabled === 'boolean' ? modes.ncrPerPegawaiEnabled : existing.ncrPerPegawaiEnabled,
    __ncrPerSekolahEnabled:
      typeof modes?.ncrPerSekolahEnabled === 'boolean' ? modes.ncrPerSekolahEnabled : existing.ncrPerSekolahEnabled,
  };
  const master = getMasterPrisma();

  await master.cmsConfig.upsert({
    where: { id: `features:${slug}` },
    update: { roleMenuPermissions: JSON.stringify(payload) },
    create: {
      id: `features:${slug}`,
      roleMenuPermissions: JSON.stringify(payload),
    },
  });

  invalidateTenantFeaturesCache(slug);
  return normalized;
}

export async function saveFeaturesForAllTenants(
  rawFeatures: Record<string, boolean>,
  modes: TenantModeOptions = {}
): Promise<void> {
  const normalized = normalizeFeatureMap(rawFeatures);
  const json = JSON.stringify({
    ...normalized,
    __absensiPublicMode: modes.absensiPublicMode || 'PER_PEGAWAI',
    __ncrPerPegawaiEnabled: typeof modes.ncrPerPegawaiEnabled === 'boolean' ? modes.ncrPerPegawaiEnabled : true,
    __ncrPerSekolahEnabled: typeof modes.ncrPerSekolahEnabled === 'boolean' ? modes.ncrPerSekolahEnabled : true,
  });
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
