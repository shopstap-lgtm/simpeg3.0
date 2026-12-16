import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { getCurrentTenantSlug, getKecamatanName } from '../lib/tenantContext';
import { ncrPdfService } from '../services/ncrPdfService';
import { getTenantSettings } from '../services/tenantFeatureService';

const MONTH_NAMES = [
  '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

function cleanDigits(val: string): string {
  return (val || '').replace(/\D/g, '');
}

function sanitizeUnitFileSlug(name: string): string {
  return (name || 'Sekolah')
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'Sekolah';
}

function sendPdfDownload(res: Response, bytes: Uint8Array, fileName: string) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Content-Length', bytes.length);
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  return res.send(Buffer.from(bytes));
}

async function resolveNcrPeriod(periodId?: string, bulan?: any, tahun?: any) {
  if (periodId) {
    return prisma.ncrPeriod.findUnique({ where: { id: String(periodId) } });
  }
  const b = parseInt(String(bulan || ''), 10);
  const t = parseInt(String(tahun || ''), 10);
  if (!isNaN(b) && !isNaN(t) && b >= 1 && b <= 12) {
    return prisma.ncrPeriod.findUnique({ where: { bulan_tahun: { bulan: b, tahun: t } } });
  }
  return null;
}

export const ncrPublicController = {
  /**
   * Render public NCR Gaji portal
   */
  show: async (req: Request, res: Response) => {
    try {
      const settings = await getTenantSettings(getCurrentTenantSlug());
      const [periods, cms, units] = await Promise.all([
        prisma.ncrPeriod.findMany({
          orderBy: [{ tahun: 'desc' }, { bulan: 'desc' }],
          select: {
            id: true,
            bulan: true,
            tahun: true,
            judul: true,
            totalEmployeesMatched: true,
            createdAt: true
          }
        }),
        prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } }),
        settings.ncrPerSekolahEnabled
          ? prisma.unit.findMany({
              select: { id: true, namaUnit: true },
              orderBy: { namaUnit: 'asc' }
            })
          : Promise.resolve([])
      ]);

      const formattedPeriods = periods.map(p => ({
        id: p.id,
        bulan: p.bulan,
        tahun: p.tahun,
        namaBulan: MONTH_NAMES[p.bulan] || `Bulan ${p.bulan}`,
        judul: p.judul,
        totalEmployees: p.totalEmployeesMatched
      }));

      const activePeriod = formattedPeriods[0] || null;

      res.render('ncr-gaji', {
        title: `Unduh NCR Gaji Pegawai - SIMPEG Korwil ${getKecamatanName()}`,
        page: 'ncr-gaji',
        periods: formattedPeriods,
        activePeriod,
        units,
        cms,
        ncrPerPegawaiEnabled: settings.ncrPerPegawaiEnabled,
        ncrPerSekolahEnabled: settings.ncrPerSekolahEnabled,
        currentYear: cms?.selectedYear || new Date().getFullYear(),
        currentMonth: cms?.selectedMonth || new Date().getMonth() + 1
      });
    } catch (error) {
      console.error('[ncrPublicController.show] Error:', error);
      res.status(500).send('Terjadi kesalahan saat memuat halaman NCR Gaji.');
    }
  },

  /**
   * Search active employees (dinonaktifkan untuk keamanan privasi publik)
   */
  searchEmployees: async (_req: Request, res: Response) => {
    return res.json({ success: true, employees: [] });
  },

  /**
   * Check if employee's NCR slip is available in the selected period
   */
  checkEligibility: async (req: Request, res: Response) => {
    const settings = await getTenantSettings(getCurrentTenantSlug());
    if (!settings.ncrPerPegawaiEnabled) {
      return res.status(403).json({
        success: false,
        message: 'Download NCR per pegawai sedang dinonaktifkan untuk kecamatan ini.'
      });
    }

    const { nip, periodId, bulan, tahun } = req.body;
    if (!nip) {
      return res.status(400).json({ success: false, message: 'NIP pegawai wajib diisi.' });
    }

    const cleanNip = cleanDigits(nip);

    try {
      const targetPeriod = await resolveNcrPeriod(periodId, bulan, tahun);
      if (!targetPeriod) {
        const bName = MONTH_NAMES[parseInt(String(bulan || ''), 10)] || `Bulan ${bulan}`;
        if (bulan && tahun) {
          return res.json({
            success: true,
            available: false,
            message: `Berkas NCR Gaji untuk periode ${bName} ${tahun} belum diunggah oleh Admin Korwil ${getKecamatanName()}.`
          });
        }
        return res.status(400).json({ success: false, message: 'Periode gaji (bulan dan tahun) wajib dipilih.' });
      }

      const pageRecord = await prisma.ncrEmployeePage.findFirst({
        where: {
          ncrPeriodId: targetPeriod.id,
          OR: [{ nip: cleanNip }, { nip: nip.trim() }]
        },
        include: {
          ncrPeriod: true,
          employee: {
            select: { id: true, nama: true, nip: true, npwp: true, unit: { select: { namaUnit: true } } }
          }
        }
      });

      if (!pageRecord) {
        return res.json({
          success: true,
          available: false,
          message: `Data NCR Gaji untuk NIP ${nip} tidak ditemukan pada periode ini. Pastikan NIP yang dimasukkan benar dan Anda terdaftar di unit kerja wilayah Korwil ${getKecamatanName()}.`
        });
      }

      const hasRecordedNpwp = !!(pageRecord.npwpLast4 || pageRecord.npwp || pageRecord.employee?.npwp);

      return res.json({
        success: true,
        available: true,
        slip: {
          id: pageRecord.id,
          periodId: pageRecord.ncrPeriodId,
          periodeJudul: pageRecord.ncrPeriod.judul,
          nama: pageRecord.nama,
          nip: pageRecord.nip,
          unitNama: pageRecord.unitNama || pageRecord.employee?.unit?.namaUnit || `Korwil ${getKecamatanName()}`,
          hasRecordedNpwp
        }
      });
    } catch (error) {
      console.error('[ncrPublicController.checkEligibility] Error:', error);
      return res.status(500).json({ success: false, message: 'Terjadi kesalahan sistem saat mengecek data NCR.' });
    }
  },

  /**
   * Streams the single-page slip PDF for an individual employee (per pegawai)
   */
  downloadSlip: async (req: Request, res: Response) => {
    const settings = await getTenantSettings(getCurrentTenantSlug());
    if (!settings.ncrPerPegawaiEnabled) {
      return res.status(403).json({
        success: false,
        message: 'Download NCR per pegawai sedang dinonaktifkan untuk kecamatan ini.'
      });
    }

    const { nip, periodId, bulan, tahun } = req.body;
    if (!nip) {
      return res.status(400).json({ success: false, message: 'NIP pegawai wajib diisi.' });
    }

    const cleanNip = cleanDigits(nip);

    try {
      const targetPeriod = await resolveNcrPeriod(periodId, bulan, tahun);
      if (!targetPeriod) {
        if (bulan && tahun) {
          const bName = MONTH_NAMES[parseInt(String(bulan), 10)] || `Bulan ${bulan}`;
          return res.status(404).json({
            success: false,
            message: `Berkas NCR Gaji periode ${bName} ${tahun} belum diunggah oleh Admin Korwil ${getKecamatanName()}.`
          });
        }
        return res.status(400).json({ success: false, message: 'Periode gaji wajib dipilih.' });
      }

      const pageRecord = await prisma.ncrEmployeePage.findFirst({
        where: {
          ncrPeriodId: targetPeriod.id,
          OR: [{ nip: cleanNip }, { nip: nip.trim() }]
        },
        include: { ncrPeriod: true }
      });

      if (!pageRecord) {
        return res.status(404).json({
          success: false,
          message: `Data slip gaji untuk NIP ${nip} tidak ditemukan pada periode tersebut.`
        });
      }

      const slipBytes = await ncrPdfService.extractEmployeeSlipPdf(
        pageRecord.ncrPeriod.fileUrl,
        pageRecord.pageNumber
      );

      const bulanNama = MONTH_NAMES[pageRecord.ncrPeriod.bulan] || `Bulan_${pageRecord.ncrPeriod.bulan}`;
      const safeNip = cleanNip || pageRecord.nip;
      return sendPdfDownload(res, slipBytes, `NCR_Gaji_${bulanNama}_${pageRecord.ncrPeriod.tahun}_${safeNip}.pdf`);
    } catch (error: any) {
      console.error('[ncrPublicController.downloadSlip] Error:', error);
      if (!res.headersSent) {
        return res.status(500).json({
          success: false,
          message: error.message || 'Gagal memproses pengunduhan berkas slip gaji.'
        });
      }
    }
  },

  /**
   * Verifies Kepala Sekolah NIP and streams consolidated PDF pages for a single school
   */
  downloadSchoolSlip: async (req: Request, res: Response) => {
    const settings = await getTenantSettings(getCurrentTenantSlug());
    if (!settings.ncrPerSekolahEnabled) {
      return res.status(403).json({
        success: false,
        message: 'Download NCR per sekolah sedang dinonaktifkan untuk kecamatan ini.'
      });
    }

    const { unitId, nipKepalaSekolah, periodId, bulan, tahun } = req.body;
    const cleanKepsekNip = cleanDigits(nipKepalaSekolah);

    if (!unitId || !cleanKepsekNip) {
      return res.status(400).json({
        success: false,
        message: 'Pilih sekolah dan masukkan NIP Kepala Sekolah terlebih dahulu.'
      });
    }

    try {
      const unit = await prisma.unit.findUnique({
        where: { id: String(unitId) },
        select: { id: true, namaUnit: true, nipKepalaSekolah: true }
      });

      if (!unit) {
        return res.status(404).json({ success: false, message: 'Unit kerja / sekolah tidak ditemukan.' });
      }

      const storedKepsekNip = cleanDigits(unit.nipKepalaSekolah || '');
      if (!storedKepsekNip) {
        return res.status(403).json({
          success: false,
          message: `NIP Kepala Sekolah untuk ${unit.namaUnit} belum diatur oleh Admin Korwil pada data Unit Kerja.`
        });
      }

      if (cleanKepsekNip !== storedKepsekNip) {
        return res.status(403).json({
          success: false,
          message: 'NIP Kepala Sekolah tidak sesuai dengan data unit kerja terpilih.'
        });
      }

      const targetPeriod = await resolveNcrPeriod(periodId, bulan, tahun);
      if (!targetPeriod) {
        if (bulan && tahun) {
          const bName = MONTH_NAMES[parseInt(String(bulan), 10)] || `Bulan ${bulan}`;
          return res.status(404).json({
            success: false,
            message: `Berkas NCR Gaji periode ${bName} ${tahun} belum diunggah oleh Admin Korwil ${getKecamatanName()}.`
          });
        }
        return res.status(400).json({ success: false, message: 'Periode gaji wajib dipilih.' });
      }

      // Cari seluruh halaman berurutan di berkas NCR PDF yang memuat nama sekolah ini.
      let uniquePageNumbers = await ncrPdfService.findSchoolPageNumbers(
        targetPeriod.fileUrl,
        unit.namaUnit
      );

      // Fallback hanya jika berkas NCR (mis. format gabungan dinas) tidak mencantumkan nama sekolah.
      if (uniquePageNumbers.length === 0) {
        const schoolPages = await prisma.ncrEmployeePage.findMany({
          where: {
            ncrPeriodId: targetPeriod.id,
            employee: { unitId: unit.id }
          },
          select: { pageNumber: true }
        });
        uniquePageNumbers = Array.from(new Set(schoolPages.map(p => p.pageNumber))).sort((a, b) => a - b);
      }

      if (uniquePageNumbers.length === 0) {
        return res.status(404).json({
          success: false,
          message: `Belum ada lembar NCR Gaji untuk ${unit.namaUnit} pada periode tersebut.`
        });
      }

      const pdfBytes = await ncrPdfService.extractSlipPagesPdf(targetPeriod.fileUrl, uniquePageNumbers);
      const bulanNama = MONTH_NAMES[targetPeriod.bulan] || `Bulan_${targetPeriod.bulan}`;
      return sendPdfDownload(
        res,
        pdfBytes,
        `NCR_Gaji_${bulanNama}_${targetPeriod.tahun}_${sanitizeUnitFileSlug(unit.namaUnit)}.pdf`
      );
    } catch (error: any) {
      console.error('[ncrPublicController.downloadSchoolSlip] Error:', error);
      if (!res.headersSent) {
        return res.status(500).json({
          success: false,
          message: error.message || 'Gagal memproses pengunduhan berkas NCR sekolah.'
        });
      }
    }
  }
};
