import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { KECAMATAN_LIST, getKecamatanBySlug } from '../config/kecamatan';
import { getMasterPrisma, getPrismaForTenant } from '../lib/prisma';
import { TENANT_COOKIE_NAME } from '../lib/tenantContext';
import {
  AbsensiPublicMode,
  TENANT_FEATURES,
  getTenantFeatures,
  getTenantSettings,
  saveFeaturesForAllTenants,
  saveTenantFeatures,
} from '../services/tenantFeatureService';

export function requireCentralAdmin(req: Request, res: Response, next: () => void) {
  const centralUser = (req as any).session?.centralUser;
  if (!centralUser) {
    if ((req as any).session) {
      (req as any).session.pusatError = 'Silakan masuk terlebih dahulu.';
    }
    return res.redirect('/pusat/login');
  }
  res.locals.centralUser = centralUser;
  next();
}

function parseFeaturesFromBody(body: Record<string, any>): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const f of TENANT_FEATURES) {
    result[f.key] = body[`feat_${f.key}`] === 'on' || body[`feat_${f.key}`] === 'true';
  }
  return result;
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
      title: 'SIMPEG Pusat',
      error,
    });
  },

  login: async (req: Request, res: Response) => {
    try {
      const { username, password } = req.body;
      const identifier = (username || '').trim();

      if (!identifier || !password) {
        (req as any).session.pusatError = 'Username dan kata sandi wajib diisi.';
        return res.redirect('/pusat/login');
      }

      const master = getMasterPrisma();
      const admin = await master.adminUser.findFirst({
        where: {
          OR: [{ username: identifier }, { email: identifier }],
        },
      });

      if (!admin || !admin.isActive) {
        (req as any).session.pusatError = 'Akun tidak ditemukan atau nonaktif.';
        return res.redirect('/pusat/login');
      }

      const valid = await bcrypt.compare(password, admin.passwordHash);
      if (!valid) {
        (req as any).session.pusatError = 'Username atau kata sandi salah.';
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
        (req as any).session.pusatError = 'Gagal memproses login.';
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
            const [units, employees, admins, features] = await Promise.all([
              db.unit.count(),
              db.employee.count({ where: { aktif: true } }),
              db.adminUser.count(),
              getTenantFeatures(kec.slug),
            ]);
            const enabledCount = TENANT_FEATURES.filter((f) => features[f.key] !== false).length;
            return { ...kec, units, employees, admins, enabledCount, totalFeatures: TENANT_FEATURES.length, ready: true };
          } catch {
            return { ...kec, units: 0, employees: 0, admins: 0, enabledCount: 0, totalFeatures: TENANT_FEATURES.length, ready: false };
          }
        })
      );
      kecStats.push(...batchResults);
    }

    res.render('pusat/dashboard', {
      title: 'SIMPEG Pusat · 23 Kecamatan',
      centralUser,
      kecStats,
      toast,
    });
  },

  showFeatures: async (req: Request, res: Response) => {
    const centralUser = (req as any).session?.centralUser;
    const toast = (req as any).session?.pusatToast || null;
    if ((req as any).session) {
      delete (req as any).session.pusatToast;
    }

    const requestedSlug = (req.params.slug || req.query.kec || 'all').toString().toLowerCase();
    const isAllMode = requestedSlug === 'all';
    const selectedKec = isAllMode ? null : getKecamatanBySlug(requestedSlug) || KECAMATAN_LIST[0];

    const targetSlug = selectedKec ? selectedKec.slug : KECAMATAN_LIST[0].slug;
    const activeSettings = await getTenantSettings(targetSlug);

    const summaries = await Promise.all(
      KECAMATAN_LIST.map(async (k) => {
        const st = await getTenantSettings(k.slug);
        const count = TENANT_FEATURES.filter((f) => st.features[f.key] !== false).length;
        return { slug: k.slug, nama: k.nama, enabledCount: count, absensiPublicMode: st.absensiPublicMode };
      })
    );

    res.render('pusat/fitur', {
      title: 'Kontrol Fitur · SIMPEG Pusat',
      centralUser,
      isAllMode,
      selectedKec,
      kecamatanList: KECAMATAN_LIST,
      summaries,
      publicFeatures: TENANT_FEATURES.filter((f) => f.group === 'public'),
      adminFeatures: TENANT_FEATURES.filter((f) => f.group === 'admin'),
      totalFeatures: TENANT_FEATURES.length,
      featureMap: activeSettings.features,
      absensiPublicMode: activeSettings.absensiPublicMode,
      ncrPerPegawaiEnabled: activeSettings.ncrPerPegawaiEnabled,
      ncrPerSekolahEnabled: activeSettings.ncrPerSekolahEnabled,
      toast,
    });
  },

  saveFeatures: async (req: Request, res: Response) => {
    const target = (req.params.slug || 'all').toLowerCase();
    const features = parseFeaturesFromBody(req.body);
    const absensiPublicMode: AbsensiPublicMode =
      req.body.absensiPublicMode === 'PER_SEKOLAH' ? 'PER_SEKOLAH' : 'PER_PEGAWAI';
    const ncrPerPegawaiEnabled = Boolean(req.body.ncrPerPegawaiEnabled);
    const ncrPerSekolahEnabled = Boolean(req.body.ncrPerSekolahEnabled);
    const modeOptions = { absensiPublicMode, ncrPerPegawaiEnabled, ncrPerSekolahEnabled };

    try {
      if (target === 'all') {
        await saveFeaturesForAllTenants(features, modeOptions);
        (req as any).session.pusatToast = {
          type: 'success',
          message: 'Pengaturan menu & fitur diterapkan ke seluruh 23 kecamatan.',
        };
        return res.redirect('/pusat/fitur');
      }

      const kec = getKecamatanBySlug(target);
      if (!kec) {
        return res.status(404).send('Kecamatan tidak ditemukan.');
      }

      await saveTenantFeatures(kec.slug, features, modeOptions);
      (req as any).session.pusatToast = {
        type: 'success',
        message: `Pengaturan fitur Kecamatan ${kec.nama} disimpan.`,
      };
      return res.redirect(`/pusat/fitur/${kec.slug}`);
    } catch (err: any) {
      console.error('[Pusat] saveFeatures error:', err);
      (req as any).session.pusatToast = {
        type: 'error',
        message: err?.message || 'Gagal menyimpan pengaturan fitur.',
      };
      return res.redirect(target === 'all' ? '/pusat/fitur' : `/pusat/fitur/${target}`);
    }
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
          message: 'Username dan kata sandi wajib diisi.',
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
        message: `Admin "${cleanUser}" (${targetRole}) disimpan di Kecamatan ${kec.nama}.`,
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
