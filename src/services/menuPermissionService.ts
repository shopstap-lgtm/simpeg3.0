import prisma from '../lib/prisma';
import { getCurrentTenantSlug } from '../lib/tenantContext';

export interface AdminMenuItem {
  id: string;
  label: string;
  route: string;
  icon: string;
  group: 'operasional' | 'master';
  defaultRoles: string[];
}

export const ADMIN_MENU_CONFIG: AdminMenuItem[] = [
  { 
    id: 'klarifikasi', 
    label: 'Klarifikasi Absensi', 
    route: '/admin/klarifikasi', 
    icon: 'check-square', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL', 'ADMIN_DINAS'] 
  },
  { 
    id: 'ekinerja', 
    label: 'Review E-Kinerja', 
    route: '/admin/ekinerja-review', 
    icon: 'file-check-2', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL'] 
  },
  { 
    id: 'upload_absensi', 
    label: 'Upload Rekap Absensi', 
    route: '/admin/upload-absensi', 
    icon: 'file-spreadsheet', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_DINAS'] 
  },
  { 
    id: 'ncr_gaji', 
    label: 'Kelola NCR Gaji', 
    route: '/admin/ncr-gaji', 
    icon: 'banknote', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL'] 
  },
  { 
    id: 'forms', 
    label: 'Form Builder', 
    route: '/admin/forms', 
    icon: 'form-input', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL'] 
  },
  { 
    id: 'surat_generator', 
    label: 'Generator Surat', 
    route: '/admin/surat-generator', 
    icon: 'file-signature', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL'] 
  },
  { 
    id: 'cuti', 
    label: 'Rekap Cuti Pegawai', 
    route: '/admin/cuti', 
    icon: 'calendar-days', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL', 'ADMIN_DINAS'] 
  },
  { 
    id: 'live_chat', 
    label: 'Live Chat Pegawai', 
    route: '/admin/live-chat', 
    icon: 'message-circle', 
    group: 'operasional', 
    defaultRoles: ['SUPER_ADMIN', 'ADMIN_KORWIL'] 
  },
  { 
    id: 'pegawai', 
    label: 'Data Pegawai', 
    route: '/admin/pegawai', 
    icon: 'contact', 
    group: 'master', 
    defaultRoles: ['SUPER_ADMIN'] 
  },
  { 
    id: 'unit_kerja', 
    label: 'Data Unit Kerja', 
    route: '/admin/unit-kerja', 
    icon: 'building-2', 
    group: 'master', 
    defaultRoles: ['SUPER_ADMIN'] 
  },
  { 
    id: 'cms', 
    label: 'CMS Dashboard', 
    route: '/admin/cms', 
    icon: 'sliders', 
    group: 'master', 
    defaultRoles: ['SUPER_ADMIN'] 
  },
  { 
    id: 'users', 
    label: 'Kelola Admin & Hak Akses', 
    route: '/admin/users', 
    icon: 'users', 
    group: 'master', 
    defaultRoles: ['SUPER_ADMIN'] 
  },
  { 
    id: 'files', 
    label: 'Manajemen Berkas', 
    route: '/admin/files', 
    icon: 'folder-archive', 
    group: 'master', 
    defaultRoles: ['SUPER_ADMIN'] 
  }
];

export const ALL_ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN_KORWIL', 'ADMIN_DINAS'] as const;
export type AdminRole = typeof ALL_ADMIN_ROLES[number];

export function getDefaultMenuPermissions(): Record<string, string[]> {
  const result: Record<string, string[]> = {
    SUPER_ADMIN: [],
    ADMIN_KORWIL: [],
    ADMIN_DINAS: []
  };

  for (const item of ADMIN_MENU_CONFIG) {
    for (const role of item.defaultRoles) {
      if (!result[role]) result[role] = [];
      result[role].push(item.id);
    }
  }

  return result;
}

const menuPermissionsCacheMap = new Map<string, { data: Record<string, string[]>; expiresAt: number }>();
const MENU_PERMISSIONS_TTL_MS = 5 * 60 * 1000; // 5 menit

export function invalidateMenuPermissionsCache(): void {
  menuPermissionsCacheMap.delete(getCurrentTenantSlug());
}

export async function getMenuPermissions(): Promise<Record<string, string[]>> {
  const tenantSlug = getCurrentTenantSlug();
  const now = Date.now();
  const cached = menuPermissionsCacheMap.get(tenantSlug);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  try {
    const cms = await prisma.cmsConfig.findUnique({
      where: { id: 'cms-main' },
      select: { roleMenuPermissions: true }
    });

    if (cms?.roleMenuPermissions && cms.roleMenuPermissions.trim() !== '' && cms.roleMenuPermissions !== '{}') {
      const parsed = JSON.parse(cms.roleMenuPermissions);
      // Ensure all standard roles exist
      const defaults = getDefaultMenuPermissions();
      const combined: Record<string, string[]> = {
        SUPER_ADMIN: Array.isArray(parsed.SUPER_ADMIN) ? parsed.SUPER_ADMIN : defaults.SUPER_ADMIN,
        ADMIN_KORWIL: (Array.isArray(parsed.ADMIN_KORWIL) ? parsed.ADMIN_KORWIL : defaults.ADMIN_KORWIL).filter((id: string) => id !== 'users'),
        ADMIN_DINAS: (Array.isArray(parsed.ADMIN_DINAS) ? parsed.ADMIN_DINAS : defaults.ADMIN_DINAS).filter((id: string) => id !== 'users')
      };

      // Critical safety guard: SUPER_ADMIN MUST always have 'users'
      if (!combined.SUPER_ADMIN.includes('users')) {
        combined.SUPER_ADMIN.push('users');
      }

      menuPermissionsCacheMap.set(tenantSlug, {
        data: combined,
        expiresAt: now + MENU_PERMISSIONS_TTL_MS
      });
      return combined;
    }
  } catch (error) {
    console.error('Error reading roleMenuPermissions from DB, falling back to defaults:', error);
  }

  const fallback = getDefaultMenuPermissions();
  menuPermissionsCacheMap.set(tenantSlug, {
    data: fallback,
    expiresAt: now + MENU_PERMISSIONS_TTL_MS
  });
  return fallback;
}

export async function saveMenuPermissions(newPermissions: Record<string, string[]>): Promise<void> {
  // Enforce SUPER_ADMIN must have 'users' and lock 'users' out of ADMIN_KORWIL / ADMIN_DINAS
  if (!newPermissions.SUPER_ADMIN) newPermissions.SUPER_ADMIN = [];
  if (!newPermissions.SUPER_ADMIN.includes('users')) {
    newPermissions.SUPER_ADMIN.push('users');
  }
  if (Array.isArray(newPermissions.ADMIN_KORWIL)) {
    newPermissions.ADMIN_KORWIL = newPermissions.ADMIN_KORWIL.filter((id) => id !== 'users');
  }
  if (Array.isArray(newPermissions.ADMIN_DINAS)) {
    newPermissions.ADMIN_DINAS = newPermissions.ADMIN_DINAS.filter((id) => id !== 'users');
  }

  await prisma.cmsConfig.upsert({
    where: { id: 'cms-main' },
    update: {
      roleMenuPermissions: JSON.stringify(newPermissions)
    },
    create: {
      id: 'cms-main',
      roleMenuPermissions: JSON.stringify(newPermissions)
    }
  });

  invalidateMenuPermissionsCache();
}

export function canRoleAccessMenu(
  permissions: Record<string, string[]>, 
  userRole: string | undefined, 
  menuId: string
): boolean {
  if (!userRole) return false;
  // If role is SUPER_ADMIN, always has access to all menus
  if (userRole === 'SUPER_ADMIN') return true;
  // Lock Kelola Admin & Hak Akses for non-SUPER_ADMIN roles
  if (menuId === 'users') return false;

  const allowedMenus = permissions[userRole] || [];
  return allowedMenus.includes(menuId);
}
