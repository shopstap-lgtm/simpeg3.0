import { Request, Response, NextFunction } from 'express';
import prisma from '../lib/prisma';
import { getCurrentTenantSlug } from '../lib/tenantContext';
import { getMenuPermissions, canRoleAccessMenu } from '../services/menuPermissionService';
import { getTenantFeatures } from '../services/tenantFeatureService';

const sidebarCountsCacheMap = new Map<string, { clarifications: number; ekinerja: number; liveChat: number; expiresAt: number }>();
const SIDEBAR_COUNTS_TTL_MS = 30 * 1000; // 30 detik

export function invalidateAdminSidebarCache(): void {
  sidebarCountsCacheMap.delete(getCurrentTenantSlug());
}

async function getCachedSidebarCounts(): Promise<{ clarifications: number; ekinerja: number; liveChat: number }> {
  const tenantSlug = getCurrentTenantSlug();
  const now = Date.now();
  const cached = sidebarCountsCacheMap.get(tenantSlug);
  if (cached && now < cached.expiresAt) {
    return cached;
  }

  const [clarifications, ekinerja, liveChat] = await Promise.all([
    prisma.clarification.count({ where: { statusVerifikasi: 'PENDING' } }),
    prisma.ekinerjaReport.count({ where: { statusReview: 'PENDING' } }),
    prisma.chatThread.count({ where: { unreadAdminCount: { gt: 0 } } }).catch(() => 0)
  ]);

  const entry = {
    clarifications,
    ekinerja,
    liveChat,
    expiresAt: now + SIDEBAR_COUNTS_TTL_MS
  };
  sidebarCountsCacheMap.set(tenantSlug, entry);
  return entry;
}

function isAuthorizedForCurrentTenant(user: any): boolean {
  if (!user) return false;
  if (user.isCentralSuperAdmin) return true;
  return user.tenantSlug === getCurrentTenantSlug();
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!isAuthorizedForCurrentTenant(user)) {
    if ((req as any).session) {
      (req as any).session.loginError = user
        ? 'Sesi admin Anda hanya berlaku untuk kecamatan lain. Silakan login kembali di kecamatan ini.'
        : 'Silakan masuk terlebih dahulu untuk mengakses menu admin.';
    }
    return res.redirect('/admin/login');
  }

  // Invalidate sidebar badge cache only when mutations affect klarifikasi / ekinerja counts
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.path.includes('klarifikasi') || req.path.includes('ekinerja')) {
      const slug = getCurrentTenantSlug();
      res.on('finish', () => {
        sidebarCountsCacheMap.delete(slug);
      });
    }
    return next();
  }

  // Skip sidebar DB queries on lightweight JSON/API polling endpoints
  if (req.path.startsWith('/api/')) {
    return next();
  }

  // Populate badge notification counters and dynamic menu permissions for admin sidebar
  const checkFeature = (menuId: string): boolean => {
    const tf = res.locals.tenantFeatures;
    return !tf || tf[`adm_${menuId}`] !== false;
  };

  try {
    const [counts, menuPermissions] = await Promise.all([
      getCachedSidebarCounts(),
      getMenuPermissions()
    ]);
    res.locals.pendingClarificationsCount = counts.clarifications;
    res.locals.pendingEkinerjaCount = counts.ekinerja;
    res.locals.unreadLiveChatCount = counts.liveChat;
    res.locals.menuPermissions = menuPermissions;
    res.locals.canAccessMenu = (menuId: string) => checkFeature(menuId) && canRoleAccessMenu(menuPermissions, user.role, menuId);
  } catch (err) {
    res.locals.pendingClarificationsCount = 0;
    res.locals.pendingEkinerjaCount = 0;
    res.locals.unreadLiveChatCount = 0;
    res.locals.menuPermissions = {};
    res.locals.canAccessMenu = (menuId: string) => checkFeature(menuId) && user.role === 'SUPER_ADMIN';
  }

  next();
}

export async function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!isAuthorizedForCurrentTenant(user)) {
    if ((req as any).session) {
      (req as any).session.loginError = 'Silakan masuk terlebih dahulu.';
    }
    return res.redirect('/admin/login');
  }

  if (req.path.startsWith('/users')) {
    const features = res.locals.tenantFeatures || await getTenantFeatures(getCurrentTenantSlug());
    if (features['adm_users'] === false) {
      return res.status(403).render('partials/404', {
        title: 'Fitur Dinonaktifkan - SIMPEG',
        page: '403',
        user
      });
    }
  }

  if (user.role !== 'SUPER_ADMIN') {
    return res.status(403).render('partials/404', {
      title: 'Akses Ditolak (403) - SIMPEG',
      page: '403',
      user
    });
  }

  next();
}

export async function requireSuperAdminOrDinas(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!isAuthorizedForCurrentTenant(user)) {
    if ((req as any).session) {
      (req as any).session.loginError = 'Silakan masuk terlebih dahulu.';
    }
    return res.redirect('/admin/login');
  }

  const features = res.locals.tenantFeatures || await getTenantFeatures(getCurrentTenantSlug());
  if (features['adm_upload_absensi'] === false) {
    return res.status(403).render('partials/404', {
      title: 'Fitur Dinonaktifkan - SIMPEG',
      page: '403',
      user
    });
  }

  if (user.role !== 'SUPER_ADMIN' && user.role !== 'ADMIN_DINAS') {
    if ((req as any).session) {
      (req as any).session.toast = {
        type: 'danger',
        message: 'Akses Ditolak: Fitur Upload Rekap Absensi hanya dapat diakses oleh Super Admin dan Admin Dinas.'
      };
    }
    return res.redirect('/admin/klarifikasi');
  }

  next();
}

export function requireNonDinas(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!user) {
    if ((req as any).session) {
      (req as any).session.loginError = 'Silakan masuk terlebih dahulu.';
    }
    return res.redirect('/admin/login');
  }

  if (user.role === 'ADMIN_DINAS') {
    if ((req as any).session) {
      (req as any).session.toast = {
        type: 'danger',
        message: 'Akses Ditolak: Menu ini tidak dapat diakses oleh Admin Dinas.'
      };
    }
    return res.redirect('/admin/klarifikasi');
  }

  next();
}

export function requireMenuAccess(menuId: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).session?.user;
    if (!user) {
      if ((req as any).session) {
        (req as any).session.loginError = 'Silakan masuk terlebih dahulu.';
      }
      return res.redirect('/admin/login');
    }

    try {
      const features = res.locals.tenantFeatures || await getTenantFeatures(getCurrentTenantSlug());
      if (features[`adm_${menuId}`] === false) {
        return res.status(403).render('partials/404', {
          title: 'Fitur Dinonaktifkan - SIMPEG',
          page: '403',
          user
        });
      }
    } catch (err) {
      console.error(`Error checking feature toggle for ${menuId}:`, err);
    }

    if (user.role === 'SUPER_ADMIN') {
      return next();
    }

    try {
      const menuPermissions = res.locals.menuPermissions || await getMenuPermissions();
      if (!canRoleAccessMenu(menuPermissions, user.role, menuId)) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'danger',
            message: 'Akses Ditolak: Anda tidak memiliki izin untuk mengakses menu ini.'
          };
        }
        return res.redirect('/admin/klarifikasi');
      }
    } catch (err) {
      console.error(`Error checking menu access for ${menuId}:`, err);
    }

    next();
  };
}


