import { Request, Response, NextFunction } from 'express';
import prisma from '../lib/prisma';
import { getMenuPermissions, canRoleAccessMenu } from '../services/menuPermissionService';

let sidebarCountsCache: { clarifications: number; ekinerja: number; liveChat: number; expiresAt: number } | null = null;
const SIDEBAR_COUNTS_TTL_MS = 30 * 1000; // 30 detik

export function invalidateAdminSidebarCache(): void {
  sidebarCountsCache = null;
}

async function getCachedSidebarCounts(): Promise<{ clarifications: number; ekinerja: number; liveChat: number }> {
  const now = Date.now();
  if (sidebarCountsCache && now < sidebarCountsCache.expiresAt) {
    return sidebarCountsCache;
  }

  const [clarifications, ekinerja, liveChat] = await Promise.all([
    prisma.clarification.count({ where: { statusVerifikasi: 'PENDING' } }),
    prisma.ekinerjaReport.count({ where: { statusReview: 'PENDING' } }),
    prisma.chatThread.count({ where: { unreadAdminCount: { gt: 0 } } }).catch(() => 0)
  ]);

  sidebarCountsCache = {
    clarifications,
    ekinerja,
    liveChat,
    expiresAt: now + SIDEBAR_COUNTS_TTL_MS
  };
  return sidebarCountsCache;
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!user) {
    if ((req as any).session) {
      (req as any).session.loginError = 'Silakan masuk terlebih dahulu untuk mengakses menu admin.';
    }
    return res.redirect('/admin/login');
  }

  // Invalidate sidebar badge cache only when mutations affect klarifikasi / ekinerja counts
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.path.includes('klarifikasi') || req.path.includes('ekinerja')) {
      res.on('finish', () => {
        sidebarCountsCache = null;
      });
    }
    return next();
  }

  // Skip sidebar DB queries on lightweight JSON/API polling endpoints
  if (req.path.startsWith('/api/')) {
    return next();
  }

  // Populate badge notification counters and dynamic menu permissions for admin sidebar
  try {
    const [counts, menuPermissions] = await Promise.all([
      getCachedSidebarCounts(),
      getMenuPermissions()
    ]);
    res.locals.pendingClarificationsCount = counts.clarifications;
    res.locals.pendingEkinerjaCount = counts.ekinerja;
    res.locals.unreadLiveChatCount = counts.liveChat;
    res.locals.menuPermissions = menuPermissions;
    res.locals.canAccessMenu = (menuId: string) => canRoleAccessMenu(menuPermissions, user.role, menuId);
  } catch (err) {
    res.locals.pendingClarificationsCount = 0;
    res.locals.pendingEkinerjaCount = 0;
    res.locals.unreadLiveChatCount = 0;
    res.locals.menuPermissions = {};
    res.locals.canAccessMenu = (menuId: string) => user.role === 'SUPER_ADMIN';
  }

  next();
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!user) {
    if ((req as any).session) {
      (req as any).session.loginError = 'Silakan masuk terlebih dahulu.';
    }
    return res.redirect('/admin/login');
  }

  if (user.role !== 'SUPER_ADMIN') {
    return res.status(403).render('partials/404', {
      title: 'Akses Ditolak (403) - SIMPEG Korwil Cibitung',
      page: '403',
      user
    });
  }

  next();
}

export function requireSuperAdminOrDinas(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).session?.user;
  if (!user) {
    if ((req as any).session) {
      (req as any).session.loginError = 'Silakan masuk terlebih dahulu.';
    }
    return res.redirect('/admin/login');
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


