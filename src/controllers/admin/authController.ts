import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import prisma, { getMasterPrisma } from '../../lib/prisma';
import { getCurrentTenant, getCurrentTenantSlug } from '../../lib/tenantContext';
import { getFirstEnabledAdminRoute, getTenantFeatures } from '../../services/tenantFeatureService';

export const authController = {
  showLogin: (req: Request, res: Response) => {
    const user = (req as any).session?.user;
    const currentSlug = getCurrentTenantSlug();
    if (user && (user.isCentralSuperAdmin || user.tenantSlug === currentSlug)) {
      return res.redirect('/admin/klarifikasi');
    }

    const error = (req as any).session?.loginError || null;
    if ((req as any).session) {
      delete (req as any).session.loginError;
    }

    const tenant = getCurrentTenant();
    res.render('admin/login', {
      title: `Masuk Admin Portal - SIMPEG ${tenant ? 'Kecamatan ' + tenant.nama : ''}`,
      page: 'admin-login',
      error,
      tenant
    });
  },

  login: async (req: Request, res: Response) => {
    try {
      const { username, email, password } = req.body;
      const userIdentifier = (username || email || '').trim();
      const currentSlug = getCurrentTenantSlug();

      if (!userIdentifier || !password) {
        if ((req as any).session) {
          (req as any).session.loginError = 'Username dan kata sandi wajib diisi.';
        }
        return res.redirect('/admin/login');
      }

      let isCentralSuperAdmin = false;
      let admin = await prisma.adminUser.findFirst({
        where: {
          OR: [
            { username: userIdentifier },
            { email: userIdentifier }
          ]
        }
      });

      // Fallback: check Superadmin Pusat in simpeg_master
      if (!admin) {
        const centralAdmin = await getMasterPrisma().adminUser.findFirst({
          where: {
            OR: [
              { username: userIdentifier },
              { email: userIdentifier }
            ]
          }
        }).catch(() => null);

        if (centralAdmin) {
          admin = centralAdmin;
          isCentralSuperAdmin = true;
        }
      }

      if (!admin) {
        if ((req as any).session) {
          (req as any).session.loginError = 'Username atau kata sandi tidak valid.';
        }
        return res.redirect('/admin/login');
      }

      if (!admin.isActive) {
        if ((req as any).session) {
          (req as any).session.loginError = 'Akun Anda dinonaktifkan oleh Super Admin. Silakan hubungi koordinator.';
        }
        return res.redirect('/admin/login');
      }

      const isPasswordValid = await bcrypt.compare(password, admin.passwordHash);
      if (!isPasswordValid) {
        if ((req as any).session) {
          (req as any).session.loginError = 'Username atau kata sandi tidak valid.';
        }
        return res.redirect('/admin/login');
      }

      const targetDb = isCentralSuperAdmin ? getMasterPrisma() : prisma;
      await targetDb.adminUser.update({
        where: { id: admin.id },
        data: { lastLogin: new Date().toISOString().replace('T', ' ').substring(0, 16) }
      }).catch(() => {});

      if ((req as any).session) {
        (req as any).session.user = {
          id: admin.id,
          username: admin.username,
          email: admin.email,
          namaLengkap: admin.namaLengkap,
          role: isCentralSuperAdmin ? 'SUPER_ADMIN' : admin.role,
          tenantSlug: currentSlug,
          isCentralSuperAdmin
        };
        (req as any).session.toast = {
          type: 'success',
          message: `Selamat datang kembali, ${admin.namaLengkap}!`
        };

        return (req as any).session.save(async (saveErr: any) => {
          if (saveErr) console.error('[Auth] Session save error:', saveErr);
          const features = await getTenantFeatures(currentSlug).catch(() => null);
          const targetRoute = features ? getFirstEnabledAdminRoute(features) : '/admin/klarifikasi';
          return res.redirect(targetRoute);
        });
      }

      return res.redirect('/admin/klarifikasi');
    } catch (error) {
      console.error('Login error:', error);
      if ((req as any).session) {
        (req as any).session.loginError = 'Terjadi kesalahan sistem saat proses login.';
        return (req as any).session.save(() => res.redirect('/admin/login'));
      }
      return res.redirect('/admin/login');
    }
  },

  logout: (req: Request, res: Response) => {
    if ((req as any).session) {
      delete (req as any).session.user;
    }
    res.redirect('/admin/login');
  }
};
