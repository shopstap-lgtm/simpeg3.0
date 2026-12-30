import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { getKecamatanName } from '../lib/tenantContext';
import { getCachedCmsConfig, getCachedUnits } from '../services/cacheService';
import { convertMulterFileToPdf } from '../utils/pdfConverter';
import { deleteFileFromStorage } from '../lib/supabase';
const buildEkinerjaRedirectUrl = (req: Request, fallbackBulan?: number, fallbackTahun?: number) => {
  const unit = (req.body?.filterUnit || req.query?.unit || '') as string;
  const bulan = req.body?.bulan || req.body?.filterBulan || req.query?.bulan || fallbackBulan || '';
  const tahun = req.body?.tahun || req.body?.filterTahun || req.query?.tahun || fallbackTahun || '';
  const search = (req.body?.filterSearch || req.query?.search || '') as string;
  const status = (req.body?.filterStatus || req.query?.status || '') as string;
  const page = (req.body?.filterPage || req.query?.page || '') as string;

  const params = new URLSearchParams();
  if (unit && unit !== 'unit-all') params.set('unit', unit);
  if (bulan) params.set('bulan', String(bulan));
  if (tahun) params.set('tahun', String(tahun));
  if (search && search.trim()) params.set('search', search.trim());
  if (status && status.toLowerCase() !== 'all') params.set('status', status);
  if (page && String(page) !== '1') params.set('page', String(page));

  const qs = params.toString();
  return qs ? `/ekinerja?${qs}` : '/ekinerja';
};

export const ekinerjaController = {
  show: async (req: Request, res: Response) => {
    try {
      const cms = await getCachedCmsConfig();
      const activeDefaultMonth = cms?.selectedMonthEkinerja || cms?.selectedMonth || 7;
      const activeDefaultYear = cms?.selectedYear || 2026;

      const isAdmin = !!(req as any).session?.user;
      const bulan = parseInt(req.query.bulan as string) || activeDefaultMonth;
      const tahun = parseInt(req.query.tahun as string) || activeDefaultYear;
      const selectedUnit = (req.query.unit as string) || 'unit-all';
      const search = (req.query.search as string) || '';

      // Global CMS Filters configured by Admin in CMS Dashboard
      const cmsStatusFilter = (cms?.ekinerjaFilterStatus || 'ALL').toUpperCase();
      const rawKepegawaian = cms?.ekinerjaFilterKepegawaian || 'PNS,PPPK,PPPK_PW';
      const allowedKepegawaian = rawKepegawaian.split(',').map((s: string) => s.trim()).filter(Boolean);

      // Status filter: reflects what Admin configured in CMS (admin can preview via query if needed)
      const selectedStatus = (isAdmin && req.query.status) 
        ? ((req.query.status as string) || 'all').toLowerCase() 
        : cmsStatusFilter.toLowerCase();

      // Pagination setup: Default 50 baris, atau tampilkan semua baris jika unit kerja dipilih tanpa pagination default
      const isUnitFiltered = !!(selectedUnit && selectedUnit !== 'unit-all');
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limitQuery = req.query.limit as string | undefined;

      let limit: number;
      let effectiveLimitLabel: string | number;

      if (limitQuery === 'all') {
        limit = 999999;
        effectiveLimitLabel = 'all';
      } else if (limitQuery && !isNaN(parseInt(limitQuery))) {
        limit = parseInt(limitQuery);
        effectiveLimitLabel = limit;
      } else if (isUnitFiltered) {
        // Jika filter unit kerja dipilih, tampilkan semua pegawai di unit kerja tersebut tanpa pagination default
        limit = 999999;
        effectiveLimitLabel = 'all';
      } else {
        // Default pagination: 50 baris
        limit = 50;
        effectiveLimitLabel = 50;
      }

      // Base clauses for all employees in scope (unit, search & statusKepegawaian set by Admin)
      const baseAndClauses: any[] = [{ aktif: true }];
      if (allowedKepegawaian.length > 0) {
        baseAndClauses.push({ statusKepegawaian: { in: allowedKepegawaian } });
      }
      if (selectedUnit && selectedUnit !== 'unit-all') {
        baseAndClauses.push({ unitId: selectedUnit });
      }
      if (search) {
        baseAndClauses.push({
          OR: [
            { nama: { contains: search, mode: 'insensitive' } },
            { nip: { contains: search } }
          ]
        });
      }
      const baseWhereEmp: any = { AND: baseAndClauses };

      // Table-specific clauses (includes status filter determined by Admin)
      const tableAndClauses: any[] = [...baseAndClauses];
      if (selectedStatus === 'belum_kirim' || selectedStatus === 'belum-kirim' || selectedStatus === 'not_submitted') {
        tableAndClauses.push({
          OR: [
            { ekinerjaReports: { none: { bulan, tahun } } },
            { ekinerjaReports: { some: { bulan, tahun, statusReview: 'REJECTED' } } }
          ]
        });
      } else if (selectedStatus === 'approved') {
        tableAndClauses.push({
          ekinerjaReports: { some: { bulan, tahun, statusReview: 'APPROVED' } }
        });
      } else if (selectedStatus === 'pending') {
        tableAndClauses.push({
          ekinerjaReports: { some: { bulan, tahun, statusReview: 'PENDING' } }
        });
      }
      const tableWhereEmp: any = { AND: tableAndClauses };

      const [allUnits, totalScopeEmployees, totalFilteredEmployees, employees, reportStatusGroups] = await Promise.all([
        getCachedUnits(),
        prisma.employee.count({ where: baseWhereEmp }),
        prisma.employee.count({ where: tableWhereEmp }),
        prisma.employee.findMany({
          where: tableWhereEmp,
          include: { unit: true },
          orderBy: [
            { unit: { namaUnit: 'asc' } },
            { nama: 'asc' }
          ],
          skip: limit === 999999 ? 0 : (page - 1) * limit,
          take: limit
        }),
        prisma.ekinerjaReport.groupBy({
          by: ['statusReview'],
          where: { bulan, tahun, employee: baseWhereEmp },
          _count: { _all: true }
        })
      ]);

      const pageReports = employees.length > 0
        ? await prisma.ekinerjaReport.findMany({
            where: {
              bulan,
              tahun,
              employeeId: { in: employees.map(e => e.id) }
            }
          })
        : [];

      // Calculate global stats across ALL employees in scope (not just current page pagination):
      let countApproved = 0;
      let countPending = 0;

      for (const row of reportStatusGroups) {
        if (row.statusReview === 'APPROVED') countApproved += row._count._all;
        else if (row.statusReview === 'PENDING') countPending += row._count._all;
      }

      const countBelumKirim = Math.max(0, totalScopeEmployees - countApproved - countPending);

      const stats = {
        total: totalScopeEmployees,
        approved: countApproved,
        pending: countPending,
        belumKirim: countBelumKirim
      };

      const reportsMap = new Map<string, any>();
      pageReports.forEach(r => reportsMap.set(r.employeeId, r));

      const list = employees.map(emp => {
        const report = reportsMap.get(emp.id);
        const canUpload = !report || report.statusReview === 'REJECTED';
        return {
          employee: {
            id: emp.id,
            nip: emp.nip,
            nama: emp.nama,
            jabatan: emp.jabatan || 'Guru',
            statusKepegawaian: emp.statusKepegawaian,
            unitId: emp.unitId,
            unitNama: emp.unit.namaUnit
          },
          report: report ? {
            id: report.id,
            employeeId: report.employeeId,
            bulan: report.bulan,
            tahun: report.tahun,
            fileHarianUrl: report.fileHarianUrl,
            fileHarianName: report.fileHarianName,
            fileBulananUrl: report.fileBulananUrl,
            fileBulananName: report.fileBulananName,
            nilaiHarian: report.nilaiHarian,
            nilaiBulanan: report.nilaiBulanan,
            statusReview: report.statusReview,
            catatanAdmin: report.catatanAdmin,
            reviewedBy: report.reviewedBy,
            reviewedAt: report.reviewedAt,
            updatedAtTimestamp: report.updatedAt ? new Date(report.updatedAt).getTime() : Date.now()
          } : undefined,
          canUpload
        };
      });

      const units = [
        { id: 'unit-all', namaUnit: 'Semua Unit Kerja' },
        ...allUnits
      ];

      const toast = (req as any).session?.toast || null;
      if ((req as any).session) {
        delete (req as any).session.toast;
      }

      const totalPages = limit === 999999 ? 1 : (Math.ceil(totalFilteredEmployees / limit) || 1);
      const pagination = {
        page,
        limit: effectiveLimitLabel,
        defaultLimit: isUnitFiltered ? 'all' : 50,
        isUnitFilter: isUnitFiltered,
        totalItems: totalFilteredEmployees,
        totalPages,
        from: totalFilteredEmployees === 0 ? 0 : ((page - 1) * (limit === 999999 ? totalFilteredEmployees : limit)) + 1,
        to: limit === 999999 ? totalFilteredEmployees : Math.min(page * limit, totalFilteredEmployees)
      };

      res.render('ekinerja', {
        title: `Laporan E-Kinerja Pegawai - Korwil ${getKecamatanName()}`,
        page: 'ekinerja',
        list,
        stats,
        units,
        employees: [],
        bulan,
        tahun,
        activeDefaultMonth,
        activeDefaultYear,
        selectedUnit,
        selectedStatus,
        currentStatus: selectedStatus,
        search,
        pagination,
        toast,
        user: (req as any).session?.user || null,
        isAdmin,
        isDefaultPeriod: (bulan === activeDefaultMonth && tahun === activeDefaultYear),
        cmsStatusFilter,
        allowedKepegawaian
      });
    } catch (error) {
      console.error('Error in ekinerjaController.show:', error);
      res.status(500).send('Terjadi kesalahan saat memuat data e-kinerja.');
    }
  },

  submitLaporan: async (req: Request, res: Response) => {
    try {
      const { employeeId, bulan, tahun } = req.body;
      const files = req.files as { [fieldname: string]: Express.Multer.File[] };

      if (!employeeId || !bulan || !tahun) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: 'Silakan pilih pegawai dan periode laporan.'
          };
        }
        return res.redirect('/ekinerja');
      }

      const b = parseInt(bulan);
      const t = parseInt(tahun);

      let fileHarian = files?.fileHarian?.[0];
      let fileBulanan = files?.fileBulanan?.[0];

      if (!fileHarian && !fileBulanan) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: 'Mohon lampirkan setidaknya salah satu berkas laporan (Harian atau Bulanan).'
          };
        }
        return res.redirect('/ekinerja');
      }

      const MAX_SIZE = 1 * 1024 * 1024; // 1MB
      if ((fileHarian && fileHarian.size > MAX_SIZE) || (fileBulanan && fileBulanan.size > MAX_SIZE)) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: 'Ukuran file laporan melebihi batas maksimal 1MB!'
          };
        }
        return res.redirect('/ekinerja');
      }

      try {
        if (fileHarian) {
          fileHarian = await convertMulterFileToPdf(fileHarian);
        }
        if (fileBulanan) {
          fileBulanan = await convertMulterFileToPdf(fileBulanan);
        }
      } catch (convErr: any) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: convErr?.message || 'Format berkas tidak valid atau gagal dikonversi ke PDF.'
          };
        }
        return res.redirect(buildEkinerjaRedirectUrl(req, b, t));
      }

      // Fetch employee + unit info for filename generation
      const employee = await prisma.employee.findUnique({
        where: { id: employeeId },
        include: { unit: true }
      });

      if (!employee) {
        if ((req as any).session) {
          (req as any).session.toast = { type: 'warning', message: 'Data pegawai tidak ditemukan.' };
        }
        return res.redirect('/ekinerja');
      }

      // Import storage helpers
      const { uploadToStorage, generateEkinerjaFilename, deleteFileFromStorage } = await import('../lib/supabase');
      const folder = `${t}/${b < 10 ? '0' + b : b}`; // e.g. "2026/07"

      // Cek apakah sudah ada laporan sebelumnya untuk membersihkan file lama saat revisi
      const existingReport = await prisma.ekinerjaReport.findUnique({
        where: {
          employeeId_bulan_tahun: {
            employeeId,
            bulan: b,
            tahun: t
          }
        }
      });

      let fileHarianUrl: string | undefined;
      let fileHarianName: string | undefined;
      let fileBulananUrl: string | undefined;
      let fileBulananName: string | undefined;

      if (fileHarian) {
        if (existingReport?.fileHarianUrl) {
          await deleteFileFromStorage(existingReport.fileHarianUrl);
        }

        const ext = fileHarian.originalname.includes('.') 
          ? '.' + fileHarian.originalname.split('.').pop()!.toLowerCase() 
          : '.pdf';
        const autoName = generateEkinerjaFilename(b, t, employee.unit.namaUnit, employee.nama, 'Harian', ext);
        
        const result = await uploadToStorage('ekinerja', fileHarian.buffer, fileHarian.mimetype, folder, autoName);
        if (result) {
          fileHarianUrl = result.url;
          fileHarianName = result.path || autoName;
        } else {
          // Fallback to Base64 if Supabase upload fails
          console.warn('[Upload] Supabase upload failed, falling back to Base64 for fileHarian');
          fileHarianUrl = `data:${fileHarian.mimetype};base64,${fileHarian.buffer.toString('base64')}`;
          fileHarianName = fileHarian.originalname;
        }
      }

      if (fileBulanan) {
        if (existingReport?.fileBulananUrl) {
          await deleteFileFromStorage(existingReport.fileBulananUrl);
        }

        const ext = fileBulanan.originalname.includes('.')
          ? '.' + fileBulanan.originalname.split('.').pop()!.toLowerCase()
          : '.pdf';
        const autoName = generateEkinerjaFilename(b, t, employee.unit.namaUnit, employee.nama, 'Bulanan', ext);
        
        const result = await uploadToStorage('ekinerja', fileBulanan.buffer, fileBulanan.mimetype, folder, autoName);
        if (result) {
          fileBulananUrl = result.url;
          fileBulananName = result.path || autoName;
        } else {
          console.warn('[Upload] Supabase upload failed, falling back to Base64 for fileBulanan');
          fileBulananUrl = `data:${fileBulanan.mimetype};base64,${fileBulanan.buffer.toString('base64')}`;
          fileBulananName = fileBulanan.originalname;
        }
      }

      if (!existingReport && !fileHarian && !fileBulanan) {
        const redirectUrl = buildEkinerjaRedirectUrl(req, b, t);
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: 'Silakan pilih berkas PDF laporan (Harian dan/atau Bulanan) untuk diunggah.'
          };
          return (req as any).session.save(() => res.redirect(redirectUrl));
        }
        return res.redirect(redirectUrl);
      }

      await prisma.ekinerjaReport.upsert({
        where: {
          employeeId_bulan_tahun: {
            employeeId,
            bulan: b,
            tahun: t
          }
        },
        update: {
          fileHarianUrl: fileHarianUrl || undefined,
          fileHarianName: fileHarianName || undefined,
          fileBulananUrl: fileBulananUrl || undefined,
          fileBulananName: fileBulananName || undefined,
          statusReview: 'PENDING',
          catatanAdmin: null,
          reviewedBy: null,
          reviewedAt: null
        },
        create: {
          employeeId,
          bulan: b,
          tahun: t,
          fileHarianUrl: fileHarianUrl || null,
          fileHarianName: fileHarianName || null,
          fileBulananUrl: fileBulananUrl || null,
          fileBulananName: fileBulananName || null,
          statusReview: 'PENDING'
        }
      });

      // Hapus berkas versi lama jika pegawai mengunggah ulang (re-upload)
      if (fileHarianUrl && existingReport?.fileHarianUrl && existingReport.fileHarianUrl !== fileHarianUrl) {
        await deleteFileFromStorage(existingReport.fileHarianUrl).catch((err) => {
          console.warn('[ekinerjaController] Gagal menghapus fileHarian lama:', err);
        });
      }
      if (fileBulananUrl && existingReport?.fileBulananUrl && existingReport.fileBulananUrl !== fileBulananUrl) {
        await deleteFileFromStorage(existingReport.fileBulananUrl).catch((err) => {
          console.warn('[ekinerjaController] Gagal menghapus fileBulanan lama:', err);
        });
      }

      const redirectUrl = buildEkinerjaRedirectUrl(req, b, t);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: 'Laporan E-Kinerja berhasil diunggah dan sedang menunggu review verifikator.'
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }

      res.redirect(redirectUrl);
    } catch (error: any) {
      console.error('Error in submitLaporan:', error);
      const redirectUrl = buildEkinerjaRedirectUrl(req);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: 'Gagal mengunggah laporan. Silakan coba kembali.'
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }
      res.redirect(redirectUrl);
    }
  }
};

