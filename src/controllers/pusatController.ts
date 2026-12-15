import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { KECAMATAN_LIST, getKecamatanBySlug } from '../config/kecamatan';
import { getMasterPrisma, getPrismaForTenant } from '../lib/prisma';
import { TENANT_COOKIE_NAME } from '../lib/tenantContext';

export function requireCentralAdmin(req: Request, res: Response, next: () => void) {
  const centralUser = (req as any).session?.centralUser;
  if (!centralUser) {
    if ((req as any).session) {
      (req as any).session.pusatError = 'Silakan masuk sebagai Superadmin Pusat terlebih dahulu.';
    }
    return res.redirect('/pusat/login');
  }
  res.locals.centralUser = centralUser;
  next();
}

export const pusatController = {
  showLogin: (req: Request, res: Response) => {
    const centralUser = (req as any).session?.centralUser;
    if (centralUser) {
      return res.redirect('/pusat');
    }

    const error = (req as any).session?.pusatError || null;
    if ((req as any).session) {
      delete (req as any).session.pusatError;
    }

    res.render('pusat/login', {
      title: 'Login Superadmin Pusat - SIMPEG 23 Kecamatan',
      error,
    });
  },

  login: async (req: Request, res: Response) => {
    try {
      const { username, password } = req.body;
      const identifier = (username || '').trim();

      if (!identifier || !password) {
        (req as any).session.pusatError = 'Username dan password wajib diisi.';
        return res.redirect('/pusat/login');
      }

      const master = getMasterPrisma();
      const admin = await master.adminUser.findFirst({
        where: {
          OR: [{ username: identifier }, { email: identifier }],
        },
      });

      if (!admin || !admin.isActive) {
        (req as any).session.pusatError = 'Akun Superadmin Pusat tidak ditemukan atau nonaktif.';
        return res.redirect('/pusat/login');
      }

      const valid = await bcrypt.compare(password, admin.passwordHash);
      if (!valid) {
        (req as any).session.pusatError = 'Username atau password salah.';
        return res.redirect('/pusat/login');
      }

      await master.adminUser.update({
        where: { id: admin.id },
        data: { lastLogin: new Date().toISOString().replace('T', ' ').substring(0, 16) },
      }).catch(() => {});

      (req as any).session.centralUser = {
        id: admin.id,
        username: admin.username,
        email: admin.email,
        namaLengkap: admin.namaLengkap,
        role: 'SUPER_ADMIN_PUSAT',
        isCentralSuperAdmin: true,
      };

      return (req as any).session.save(() => res.redirect('/pusat'));
    } catch (err) {
      console.error('[Pusat] Login error:', err);
      if ((req as any).session) {
        (req as any).session.pusatError = 'Terjadi kesalahan sistem saat login pusat.';
      }
      return res.redirect('/pusat/login');
    }
  },

  logout: (req: Request, res: Response) => {
    if ((req as any).session) {
      delete (req as any).session.centralUser;
      delete (req as any).session.user;
    }
    res.redirect('/pusat/login');
  },

  dashboard: async (req: Request, res: Response) => {
    const centralUser = (req as any).session?.centralUser;
    const toast = (req as any).session?.pusatToast || null;
    if ((req as any).session) {
      delete (req as any).session.pusatToast;
    }

    const kecStats = [];
    const BATCH_SIZE = 4;
    for (let i = 0; i < KECAMATAN_LIST.length; i += BATCH_SIZE) {
      const batch = KECAMATAN_LIST.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async (kec) => {
          try {
            const db = getPrismaForTenant(kec.slug);
            const [units, employees, admins] = await Promise.all([
              db.unit.count(),
              db.employee.count({ where: { aktif: true } }),
              db.adminUser.count(),
            ]);
            return { ...kec, units, employees, admins, ready: true };
          } catch {
            return { ...kec, units: 0, employees: 0, admins: 0, ready: false };
          }
        })
      );
      kecStats.push(...batchResults);
    }

    res.render('pusat/dashboard', {
      title: 'Dashboard Superadmin Pusat - 23 Kecamatan',
      centralUser,
      kecStats,
      toast,
    });
  },

  enterKecamatan: (req: Request, res: Response) => {
    const { slug } = req.params;
    const kec = getKecamatanBySlug(slug);
    if (!kec) {
      return res.status(404).send('Kecamatan tidak ditemukan.');
    }

    const centralUser = (req as any).session?.centralUser;
    const targetNext =
      typeof req.query.next === 'string' && req.query.next.startsWith('/')
        ? req.query.next
        : '/admin/klarifikasi';

    res.cookie(TENANT_COOKIE_NAME, kec.slug, {
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });

    (req as any).session.user = {
      id: centralUser.id,
      username: centralUser.username,
      email: centralUser.email,
      namaLengkap: `${centralUser.namaLengkap} (Pusat)`,
      role: 'SUPER_ADMIN',
      tenantSlug: kec.slug,
      isCentralSuperAdmin: true,
    };

    return (req as any).session.save(() => res.redirect(targetNext));
  },

  createKecamatanAdmin: async (req: Request, res: Response) => {
    const { slug } = req.params;
    const kec = getKecamatanBySlug(slug);
    if (!kec) {
      return res.status(404).send('Kecamatan tidak ditemukan.');
    }

    try {
      const { username, namaLengkap, password, role } = req.body;
      const cleanUser = (username || '').trim();
      const cleanName = (namaLengkap || '').trim() || cleanUser;
      const allowedRoles = ['SUPER_ADMIN', 'ADMIN_KORWIL', 'ADMIN_DINAS'];
      const targetRole = allowedRoles.includes(role) ? role : 'SUPER_ADMIN';

      if (!cleanUser || !password) {
        (req as any).session.pusatToast = {
          type: 'error',
          message: 'Username dan password wajib diisi.',
        };
        return res.redirect('/pusat');
      }

      const db = getPrismaForTenant(kec.slug);
      const passwordHash = await bcrypt.hash(password, 10);

      await db.adminUser.upsert({
        where: { username: cleanUser },
        update: {
          namaLengkap: cleanName,
          passwordHash,
          role: targetRole,
          isActive: true,
        },
        create: {
          username: cleanUser,
          namaLengkap: cleanName,
          passwordHash,
          role: targetRole,
          isActive: true,
        },
      });

      (req as any).session.pusatToast = {
        type: 'success',
        message: `Admin "${cleanUser}" (${targetRole}) berhasil disimpan di Kecamatan ${kec.nama}.`,
      };
    } catch (err: any) {
      console.error('[Pusat] createKecamatanAdmin error:', err);
      (req as any).session.pusatToast = {
        type: 'error',
        message: `Gagal menyimpan admin di Kecamatan ${kec.nama}: ${err?.message || 'Error'}`,
      };
    }

    return res.redirect('/pusat');
  },
};
