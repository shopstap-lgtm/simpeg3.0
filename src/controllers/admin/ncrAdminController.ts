import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import prisma from '../../lib/prisma';
import { getCurrentTenantSlug, getKecamatanName, getTenantUploadsDir } from '../../lib/tenantContext';
import { ncrPdfService } from '../../services/ncrPdfService';
import { ncrJobManager } from '../../services/ncrJobManager';

const MONTH_NAMES = [
  '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

export const ncrAdminController = {
  show: async (req: Request, res: Response) => {
    try {
      const [periods, totalEmployees, cms] = await Promise.all([
        prisma.ncrPeriod.findMany({
          orderBy: [{ tahun: 'desc' }, { bulan: 'desc' }],
          include: {
            _count: {
              select: { employeePages: true }
            }
          }
        }),
        prisma.employee.count(),
        prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } })
      ]);

      const toast = (req as any).session?.toast || null;
      if ((req as any).session) {
        delete (req as any).session.toast;
      }

      // Compute statistics
      const totalPeriods = periods.length;
      const totalFilteredPages = periods.reduce((acc, p) => acc + p.totalFilteredPages, 0);
      const totalOriginalPages = periods.reduce((acc, p) => acc + p.totalOriginalPages, 0);
      const totalPagesSaved = totalOriginalPages - totalFilteredPages;

      const formattedPeriods = periods.map(p => ({
        id: p.id,
        bulan: p.bulan,
        tahun: p.tahun,
        namaBulan: MONTH_NAMES[p.bulan] || `Bulan ${p.bulan}`,
        judul: p.judul,
        fileName: p.fileName,
        fileUrl: p.fileUrl,
        totalOriginalPages: p.totalOriginalPages,
        totalFilteredPages: p.totalFilteredPages,
        totalEmployeesMatched: p.totalEmployeesMatched,
        discardedPages: p.totalOriginalPages - p.totalFilteredPages,
        uploadedBy: p.uploadedBy || 'Admin Korwil',
        createdAt: p.createdAt.toLocaleDateString('id-ID', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        })
      }));

      res.render('admin/ncr-gaji', {
        title: `Kelola NCR Gaji Pegawai - SIMPEG Korwil ${getKecamatanName()}`,
        page: 'admin-ncr',
        periods: formattedPeriods,
        totalPeriods,
        totalEmployees,
        totalFilteredPages,
        totalPagesSaved,
        currentYear: cms?.selectedYear || new Date().getFullYear(),
        currentMonth: cms?.selectedMonth || new Date().getMonth() + 1,
        toast,
        user: (req as any).session?.user || { role: 'ADMIN_KORWIL', namaLengkap: 'Admin Korwil' }
      });
    } catch (error) {
      console.error('[ncrAdminController.show] Error:', error);
      res.status(500).send('Terjadi kesalahan saat memuat halaman NCR Gaji.');
    }
  },

  uploadMaster: async (req: Request, res: Response) => {
    const uploadedFiles: Express.Multer.File[] = [];
    if (req.files) {
      if (Array.isArray(req.files)) {
        uploadedFiles.push(...req.files);
      } else {
        const filesObj = req.files as { [fieldname: string]: Express.Multer.File[] };
        if (filesObj.files) uploadedFiles.push(...filesObj.files);
        if (filesObj.file) uploadedFiles.push(...filesObj.file);
      }
    } else if (req.file) {
      uploadedFiles.push(req.file);
    }

    const { bulan, tahun, mergeExisting } = req.body;
    const wantsJson =
      req.xhr ||
      String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest' ||
      String(req.headers.accept || '').includes('application/json');

    const cleanupUploaded = () => {
      for (const f of uploadedFiles) {
        try { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); } catch (e) {}
      }
    };

    if (uploadedFiles.length === 0) {
      const msg = 'Silakan pilih setidaknya 1 berkas PDF Master NCR Gaji yang akan diunggah (maksimal 5 berkas).';
      if (wantsJson) return res.status(400).json({ success: false, message: msg });
      (req as any).session.toast = { type: 'error', message: msg };
      return res.redirect('/admin/ncr-gaji');
    }

    if (uploadedFiles.length > 5) {
      cleanupUploaded();
      const msg = 'Maksimal 5 berkas PDF yang dapat diunggah sekaligus.';
      if (wantsJson) return res.status(400).json({ success: false, message: msg });
      (req as any).session.toast = { type: 'error', message: msg };
      return res.redirect('/admin/ncr-gaji');
    }

    const bulanNum = parseInt(bulan, 10);
    const tahunNum = parseInt(tahun, 10);

    if (!bulanNum || bulanNum < 1 || bulanNum > 12 || !tahunNum || tahunNum < 2000) {
      cleanupUploaded();
      const msg = 'Bulan atau tahun periode NCR tidak valid.';
      if (wantsJson) return res.status(400).json({ success: false, message: msg });
      (req as any).session.toast = { type: 'error', message: msg };
      return res.redirect('/admin/ncr-gaji');
    }

    try {
      const adminName = (req as any).session?.user?.namaLengkap || 'Admin Korwil';
      const tenantSlug = getCurrentTenantSlug(req);
      const shouldMerge = mergeExisting === '1' || mergeExisting === 'true' || mergeExisting === true || mergeExisting === 'on';

      const filePayload = uploadedFiles.map(f => ({
        filePath: f.path,
        fileName: f.originalname
      }));

      const job = ncrJobManager.enqueueJob({
        tenantSlug,
        files: filePayload,
        bulan: bulanNum,
        tahun: tahunNum,
        uploadedBy: adminName,
        mergeExisting: shouldMerge
      });

      if (wantsJson) {
        return res.status(202).json({
          success: true,
          jobId: job.jobId,
          job
        });
      }

      const namaBulan = MONTH_NAMES[bulanNum] || `Bulan ${bulanNum}`;
      (req as any).session.toast = {
        type: 'success',
        message: `Berkas NCR Gaji ${namaBulan} ${tahunNum} sedang diproses di latar belakang (ID: ${job.jobId}). Muat ulang beberapa saat lagi untuk melihat hasilnya.`
      };
      return res.redirect('/admin/ncr-gaji');
    } catch (error: any) {
      console.error('[ncrAdminController.uploadMaster] Error enqueueing PDF job:', error);
      cleanupUploaded();
      const msg = error.message || 'Gagal memulai pemrosesan berkas PDF master NCR Gaji.';
      if (wantsJson) return res.status(500).json({ success: false, message: msg });
      (req as any).session.toast = { type: 'error', message: msg };
      return res.redirect('/admin/ncr-gaji');
    }
  },

  activeJob: async (req: Request, res: Response) => {
    const tenantSlug = getCurrentTenantSlug(req);
    const job = ncrJobManager.getActiveJobForTenant(tenantSlug);
    return res.json({ success: true, job: job || null });
  },

  jobStatus: async (req: Request, res: Response) => {
    const tenantSlug = getCurrentTenantSlug(req);
    const { jobId } = req.params;
    const job = ncrJobManager.getJob(jobId, tenantSlug);
    if (!job) {
      return res.status(404).json({ success: false, message: 'Status proses NCR tidak ditemukan atau sudah kedaluwarsa.' });
    }
    return res.json({ success: true, job });
  },

  detail: async (req: Request, res: Response) => {
    const { id } = req.params;

    try {
      const period = await prisma.ncrPeriod.findUnique({
        where: { id },
        include: {
          employeePages: {
            orderBy: [{ pageNumber: 'asc' }, { nama: 'asc' }],
            include: {
              employee: {
                select: {
                  id: true,
                  nip: true,
                  nama: true,
                  npwp: true,
                  unit: { select: { namaUnit: true } }
                }
              }
            }
          }
        }
      });

      if (!period) {
        return res.status(404).json({ success: false, message: 'Periode NCR tidak ditemukan.' });
      }

      res.json({
        success: true,
        period: {
          id: period.id,
          bulan: period.bulan,
          tahun: period.tahun,
          namaBulan: MONTH_NAMES[period.bulan] || `Bulan ${period.bulan}`,
          judul: period.judul,
          fileName: period.fileName,
          fileUrl: period.fileUrl,
          totalOriginalPages: period.totalOriginalPages,
          totalFilteredPages: period.totalFilteredPages,
          totalEmployeesMatched: period.totalEmployeesMatched,
          uploadedBy: period.uploadedBy,
          createdAt: period.createdAt
        },
        pages: period.employeePages.map(p => {
          const rawNpwp = p.npwp || p.employee?.npwp;
          const first4 = rawNpwp ? rawNpwp.replace(/\D/g, '').slice(0, 4) : (p.npwpLast4 || '-');
          return {
            id: p.id,
            nip: p.nip,
            nama: p.nama,
            unitNama: p.unitNama || p.employee?.unit?.namaUnit || '-',
            pageNumber: p.pageNumber,
            npwp: rawNpwp || '-',
            npwpFirst4: first4,
            npwpLast4: first4
          };
        })
      });
    } catch (error) {
      console.error('[ncrAdminController.detail] Error:', error);
      res.status(500).json({ success: false, message: 'Gagal mengambil rincian data periode NCR.' });
    }
  },

  deletePeriod: async (req: Request, res: Response) => {
    const { id } = req.params;

    try {
      const period = await prisma.ncrPeriod.findUnique({ where: { id } });
      if (!period) {
        (req as any).session.toast = {
          type: 'error',
          message: 'Periode NCR tidak ditemukan.'
        };
        return res.redirect('/admin/ncr-gaji');
      }

      // Remove physical file
      try {
        let fullPath = period.fileUrl;
        if (fullPath.startsWith('/uploads/ncr/')) {
          fullPath = path.join(getTenantUploadsDir('ncr'), path.basename(fullPath));
        } else if (fullPath.startsWith('/uploads/')) {
          fullPath = path.join(getTenantUploadsDir(), path.basename(fullPath));
        }
        if (fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      } catch (err) {
        console.warn('[ncrAdminController.deletePeriod] Could not delete physical file:', err);
      }

      // Delete from database
      await prisma.ncrPeriod.delete({ where: { id } });

      (req as any).session.toast = {
        type: 'success',
        message: `Periode NCR Gaji ${MONTH_NAMES[period.bulan]} ${period.tahun} berhasil dihapus.`
      };
      res.redirect('/admin/ncr-gaji');
    } catch (error) {
      console.error('[ncrAdminController.deletePeriod] Error:', error);
      (req as any).session.toast = {
        type: 'error',
        message: 'Gagal menghapus periode NCR Gaji.'
      };
      res.redirect('/admin/ncr-gaji');
    }
  },

  updateNpwp: async (req: Request, res: Response) => {
    const { employeePageId, npwp } = req.body;

    if (!employeePageId) {
      return res.status(400).json({ success: false, message: 'ID halaman slip pegawai wajib disertakan.' });
    }

    try {
      const rawVal = (npwp || '').trim();
      let formattedNpwp: string | null = null;
      let npwpFirst4: string | null = null;

      if (rawVal) {
        const digits = rawVal.replace(/\D/g, '');
        if (digits.length !== 4 && digits.length !== 15 && digits.length !== 16) {
          return res.status(400).json({
            success: false,
            message: 'Nomor NPWP harus berupa 4 digit awal (PIN slip) atau 15/16 digit NPWP lengkap.'
          });
        }

        if (digits.length === 4) {
          npwpFirst4 = digits;
          formattedNpwp = `${digits}•••• (4 Digit Awal)`;
        } else if (digits.length === 15) {
          formattedNpwp = `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}.${digits.slice(8, 9)}-${digits.slice(9, 12)}.${digits.slice(12, 15)}`;
          npwpFirst4 = digits.slice(0, 4);
        } else {
          formattedNpwp = `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}.${digits.slice(8, 9)}-${digits.slice(9, 12)}.${digits.slice(12, 16)}`;
          npwpFirst4 = digits.slice(0, 4);
        }
      }

      // 1. Update NcrEmployeePage
      const pageRecord = await prisma.ncrEmployeePage.findUnique({
        where: { id: employeePageId }
      });

      if (!pageRecord) {
        return res.status(404).json({ success: false, message: 'Data slip pegawai tidak ditemukan.' });
      }

      const updatedPage = await prisma.ncrEmployeePage.update({
        where: { id: employeePageId },
        data: {
          npwp: formattedNpwp,
          npwpLast4: npwpFirst4
        }
      });

      // 2. Sync to Master Employee table (safe updateMany)
      if (updatedPage.employeeId && formattedNpwp) {
        await prisma.employee.updateMany({
          where: { id: updatedPage.employeeId },
          data: { npwp: formattedNpwp }
        });
      }
      if (updatedPage.nip && formattedNpwp) {
        await prisma.employee.updateMany({
          where: { nip: updatedPage.nip },
          data: { npwp: formattedNpwp }
        });
      }

      // 3. Sync to other periods with the same NIP for consistency
      if (updatedPage.nip) {
        await prisma.ncrEmployeePage.updateMany({
          where: { nip: updatedPage.nip },
          data: {
            npwp: formattedNpwp,
            npwpLast4: npwpFirst4
          }
        });
      }

      return res.json({
        success: true,
        message: formattedNpwp 
          ? `NPWP/PIN pegawai '${updatedPage.nama}' berhasil disimpan (${formattedNpwp}). Kode verifikasi slip: ${npwpFirst4}••••.`
          : `NPWP pegawai '${updatedPage.nama}' berhasil dikosongkan.`,
        npwp: formattedNpwp || '-',
        npwpFirst4: npwpFirst4 || '-',
        npwpLast4: npwpFirst4 || '-'
      });
    } catch (error: any) {
      console.error('[ncrAdminController.updateNpwp] Error:', error);
      return res.status(500).json({
        success: false,
        message: error.message || 'Gagal memperbarui data NPWP pegawai.'
      });
    }
  }
};
