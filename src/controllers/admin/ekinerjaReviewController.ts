import { Request, Response } from 'express';
import prisma from '../../lib/prisma';
import * as XLSX from 'xlsx';
import { deleteFileFromStorage } from '../../lib/supabase';
import { getCachedUnits } from '../../services/cacheService';

const BULAN_NAMES = ['', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const WIB_FORMATTER = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

const formatWIB = (date: Date | string | null | undefined): string => {
  if (!date) return '-';
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return '-';
  return WIB_FORMATTER.format(d);
};

const buildRedirectUrl = (req: Request, defaultTab = 'pending') => {
  const tab = (req.query.tab as string) || defaultTab;
  const unit = (req.query.unit as string) || '';
  const status = (req.query.status as string) || '';
  const search = (req.query.search as string) || '';
  const page = (req.query.page as string) || '';
  const limit = (req.query.limit as string) || '';
  const sortBy = (req.query.sortBy as string) || '';
  const sortOrder = (req.query.sortOrder as string) || '';

  const params = new URLSearchParams();
  params.set('tab', tab);
  if (unit && unit !== 'unit-all') params.set('unit', unit);
  if (status && status !== 'ALL') params.set('status', status);
  if (search) params.set('search', search);
  if (page && page !== '1') params.set('page', page);
  const defaultLimit = (unit && unit !== 'unit-all') ? 'all' : '50';
  if (limit && limit !== defaultLimit) params.set('limit', limit);
  if (sortBy) params.set('sortBy', sortBy);
  if (sortOrder) params.set('sortOrder', sortOrder);

  return `/admin/ekinerja-review?${params.toString()}`;
};

export const ekinerjaReviewController = {
  show: async (req: Request, res: Response) => {
    try {
      const filterUnit = (req.query.unit as string) || 'unit-all';
      const filterStatus = (req.query.status as string) || 'ALL';
      const search = ((req.query.search as string) || '').trim();
      let activeTab = (req.query.tab as string) || 'pending';
      const sortBy = ((req.query.sortBy as string) || '').trim();
      const sortOrder = ((req.query.sortOrder as string) || '').toLowerCase() === 'asc' ? 'asc' : 'desc';

      // Auto-switch tab based on review status filter
      if (filterStatus === 'APPROVED' || filterStatus === 'REJECTED') {
        activeTab = 'history';
      } else if (filterStatus === 'PENDING') {
        activeTab = 'pending';
      }

      const whereBase: any = {};
      if (filterUnit !== 'unit-all') {
        whereBase.employee = { ...whereBase.employee, unitId: filterUnit };
      }
      if (search) {
        whereBase.employee = {
          ...whereBase.employee,
          OR: [
            { nama: { contains: search, mode: 'insensitive' } },
            { nip: { contains: search } }
          ]
        };
      }

      // Step 1: Run units and status counters via groupBy in parallel
      const [allUnits, statusCounts] = await Promise.all([
        getCachedUnits(),
        prisma.ekinerjaReport.groupBy({
          by: ['statusReview'],
          where: whereBase,
          _count: { _all: true }
        })
      ]);

      let pendingCount = 0;
      let approvedCount = 0;
      let rejectedCount = 0;
      for (const row of statusCounts) {
        if (row.statusReview === 'PENDING') pendingCount = row._count._all;
        else if (row.statusReview === 'APPROVED') approvedCount = row._count._all;
        else if (row.statusReview === 'REJECTED') rejectedCount = row._count._all;
      }

      // Calculate total archive items matching current status filter
      let totalArchiveCount = 0;
      if (filterStatus === 'APPROVED') {
        totalArchiveCount = approvedCount;
      } else if (filterStatus === 'REJECTED') {
        totalArchiveCount = rejectedCount;
      } else if (filterStatus === 'PENDING') {
        totalArchiveCount = 0;
      } else {
        totalArchiveCount = approvedCount + rejectedCount;
      }

      // Pagination setup for archive list: Default 50 baris, atau tampilkan semua jika filter unit kerja dipilih
      const isUnitFiltered = !!(filterUnit && filterUnit !== 'unit-all');
      const pageQuery = parseInt(req.query.page as string) || 1;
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
        limit = 999999;
        effectiveLimitLabel = 'all';
      } else {
        limit = 50;
        effectiveLimitLabel = 50;
      }

      const isAllLimit = effectiveLimitLabel === 'all' || limit === 999999;
      const totalPages = totalArchiveCount === 0 ? 1 : (isAllLimit ? 1 : Math.ceil(totalArchiveCount / limit));
      const page = Math.min(Math.max(1, pageQuery), totalPages);

      // Common report selector to avoid unnecessary payload
      const reportSelect = {
        id: true,
        employeeId: true,
        bulan: true,
        tahun: true,
        fileHarianUrl: true,
        fileHarianName: true,
        fileBulananUrl: true,
        fileBulananName: true,
        nilaiHarian: true,
        nilaiBulanan: true,
        statusReview: true,
        catatanAdmin: true,
        reviewedBy: true,
        reviewedAt: true,
        createdAt: true,
        updatedAt: true,
        employee: {
          select: {
            id: true,
            nip: true,
            nama: true,
            statusKepegawaian: true,
            unitId: true,
            unit: { select: { namaUnit: true } }
          }
        }
      };

      // Dynamic order by for pending & archive
      let pendingOrderBy: any = { createdAt: 'asc' };
      if (activeTab === 'pending' || !req.query.tab) {
        if (sortBy === 'nama') {
          pendingOrderBy = { employee: { nama: sortOrder } };
        } else if (sortBy === 'unit') {
          pendingOrderBy = { employee: { unit: { namaUnit: sortOrder } } };
        } else if (sortBy === 'periode') {
          pendingOrderBy = [{ tahun: sortOrder }, { bulan: sortOrder }];
        } else if (sortBy === 'waktu' || sortBy === 'createdAt') {
          pendingOrderBy = { createdAt: sortOrder };
        }
      }

      let archiveOrderBy: any = [{ updatedAt: 'desc' }, { createdAt: 'desc' }];
      if (sortBy) {
        if (sortBy === 'nama') {
          archiveOrderBy = [{ employee: { nama: sortOrder } }, { updatedAt: 'desc' }];
        } else if (sortBy === 'unit') {
          archiveOrderBy = [{ employee: { unit: { namaUnit: sortOrder } } }, { updatedAt: 'desc' }];
        } else if (sortBy === 'periode') {
          archiveOrderBy = [{ tahun: sortOrder }, { bulan: sortOrder }, { updatedAt: 'desc' }];
        } else if (sortBy === 'status') {
          archiveOrderBy = [{ statusReview: sortOrder }, { updatedAt: 'desc' }];
        } else if (sortBy === 'nilai') {
          archiveOrderBy = [{ nilaiBulanan: sortOrder }, { nilaiHarian: sortOrder }, { updatedAt: 'desc' }];
        } else if (sortBy === 'reviewer') {
          archiveOrderBy = [{ reviewedBy: sortOrder }, { updatedAt: sortOrder }];
        } else if (sortBy === 'waktu' || sortBy === 'reviewedAt') {
          archiveOrderBy = [{ updatedAt: sortOrder }, { createdAt: sortOrder }];
        }
      }

      // Step 2: Fetch pending reports and paginated archive reports concurrently
      const pendingPromise = (filterStatus === 'ALL' || filterStatus === 'PENDING') && pendingCount > 0
        ? prisma.ekinerjaReport.findMany({
            where: { ...whereBase, statusReview: 'PENDING' },
            select: reportSelect,
            orderBy: pendingOrderBy
          })
        : Promise.resolve([]);

      const archiveWhere: any = {
        ...whereBase,
        statusReview: filterStatus === 'APPROVED' || filterStatus === 'REJECTED'
          ? filterStatus
          : { in: ['APPROVED', 'REJECTED'] }
      };

      const archivePromise = (filterStatus !== 'PENDING' && totalArchiveCount > 0)
        ? prisma.ekinerjaReport.findMany({
            where: archiveWhere,
            select: reportSelect,
            orderBy: archiveOrderBy,
            take: isAllLimit ? undefined : limit,
            skip: isAllLimit ? undefined : (page - 1) * limit
          })
        : Promise.resolve([]);

      const [pendingReports, archiveReports] = await Promise.all([
        pendingPromise,
        archivePromise
      ]);

      const mapReport = (item: any) => ({
        id: item.id,
        employeeId: item.employeeId,
        employee: {
          id: item.employee.id,
          nip: item.employee.nip,
          nama: item.employee.nama,
          statusKepegawaian: item.employee.statusKepegawaian,
          unitId: item.employee.unitId,
          unitNama: item.employee.unit.namaUnit
        },
        bulan: item.bulan,
        tahun: item.tahun,
        fileHarianUrl: item.fileHarianUrl,
        fileHarianName: item.fileHarianName,
        fileBulananUrl: item.fileBulananUrl,
        fileBulananName: item.fileBulananName,
        nilaiHarian: item.nilaiHarian !== null ? item.nilaiHarian : undefined,
        nilaiBulanan: item.nilaiBulanan !== null ? item.nilaiBulanan : undefined,
        statusReview: item.statusReview,
        catatanAdmin: item.catatanAdmin,
        reviewedBy: item.reviewedBy,
        reviewedAt: formatWIB(item.reviewedAt),
        submittedAt: formatWIB(item.createdAt),
        createdAtRaw: item.createdAt ? new Date(item.createdAt).getTime() : 0,
        reviewedAtRaw: item.updatedAt ? new Date(item.updatedAt).getTime() : 0,
        updatedAtTimestamp: item.updatedAt ? new Date(item.updatedAt).getTime() : Date.now()
      });

      const pendingList = pendingReports.map(mapReport);
      const archiveList = archiveReports.map(mapReport);

      const from = totalArchiveCount === 0 ? 0 : (isAllLimit ? 1 : (page - 1) * limit + 1);
      const to = totalArchiveCount === 0 ? 0 : (isAllLimit ? totalArchiveCount : Math.min(page * limit, totalArchiveCount));

      const pagination = {
        page,
        limit: isAllLimit ? 'all' : limit,
        defaultLimit: isUnitFiltered ? 'all' : 50,
        isUnitFilter: isUnitFiltered,
        totalItems: totalArchiveCount,
        totalPages,
        from,
        to
      };

      const units = [
        { id: 'unit-all', namaUnit: 'Semua Unit Kerja' },
        ...allUnits
      ];

      const toast = (req as any).session?.toast || null;
      if ((req as any).session) {
        delete (req as any).session.toast;
      }

      res.render('admin/ekinerja-review', {
        title: 'Review Laporan E-Kinerja Pegawai - Admin SIMPEG',
        page: 'admin-ekinerja',
        activeTab,
        pendingList,
        archiveList,
        units,
        filterUnit,
        filterStatus,
        search,
        pendingCount,
        approvedCount,
        rejectedCount,
        pagination,
        sortBy,
        sortOrder,
        toast,
        user: (req as any).session?.user || { role: 'SUPER_ADMIN', namaLengkap: 'Administrator Utama' }
      });
    } catch (error) {
      console.error('Error in ekinerjaReviewController.show:', error);
      res.status(500).send('Terjadi kesalahan sistem.');
    }
  },

  review: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const tab = (req.query.tab as string) || 'pending';
      const { nilaiHarian, nilaiBulanan, statusReview, catatanAdmin } = req.body;

      console.log('[EkinerjaReview] Received review submission:', { id, tab, statusReview, nilaiHarian, nilaiBulanan, catatanAdmin });

      const isApproved = statusReview === 'APPROVED';
      const parseScore = (val: any) => {
        if (val === undefined || val === null || val === '' || val === '-') return null;
        const sanitized = String(val).replace(',', '.').trim();
        const num = parseFloat(sanitized);
        return isNaN(num) ? null : num;
      };

      const nHarian = isApproved ? parseScore(nilaiHarian) : null;
      const nBulanan = isApproved ? parseScore(nilaiBulanan) : null;

      const reviewer = (req as any).session?.user?.namaLengkap || 'Admin Korwil';
      const reviewTimestamp = formatWIB(new Date());

      const updated = await prisma.ekinerjaReport.update({
        where: { id },
        data: {
          nilaiHarian: nHarian,
          nilaiBulanan: nBulanan,
          statusReview: isApproved ? 'APPROVED' : 'REJECTED',
          catatanAdmin: catatanAdmin || (isApproved ? 'Dokumen laporan kinerja telah disetujui.' : 'Berkas laporan belum lengkap / perlu diperbaiki.'),
          reviewedBy: reviewer,
          reviewedAt: reviewTimestamp
        },
        include: { employee: true }
      });

      console.log('[EkinerjaReview] Update success for:', updated.employee.nama, 'Status:', updated.statusReview);

      const redirectUrl = buildRedirectUrl(req, tab);

      if ((req as any).session) {
        (req as any).session.toast = {
          type: isApproved ? 'success' : 'warning',
          message: `Laporan kinerja ${updated.employee.nama} berhasil ${isApproved ? 'disetujui dan dinilai' : 'ditolak'}.`
        };
        return (req as any).session.save((saveErr: any) => {
          if (saveErr) console.error('[EkinerjaReview] Session save error:', saveErr);
          return res.redirect(redirectUrl);
        });
      }

      res.redirect(redirectUrl);
    } catch (error) {
      console.error('Error in ekinerjaReviewController.review:', error);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: 'Terjadi kesalahan saat memproses review laporan.'
        };
        return (req as any).session.save(() => res.redirect(buildRedirectUrl(req, 'pending')));
      }
      res.redirect(buildRedirectUrl(req, 'pending'));
    }
  },

  deleteReview: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const tab = req.query.tab as string || 'history';

      const deleted = await prisma.ekinerjaReport.delete({
        where: { id },
        include: { employee: true }
      });

      // Hapus berkas fisik harian & bulanan dari storage disk/cloud agar tidak menjadi file sampah
      if (deleted.fileHarianUrl) {
        await deleteFileFromStorage(deleted.fileHarianUrl);
      }
      if (deleted.fileBulananUrl) {
        await deleteFileFromStorage(deleted.fileBulananUrl);
      }

      const redirectUrl = buildRedirectUrl(req, tab);

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'warning',
          message: `Laporan E-Kinerja pegawai ${deleted.employee.nama} telah dihapus.`
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }

      res.redirect(redirectUrl);
    } catch (error) {
      console.error('Error in ekinerjaReviewController.deleteReview:', error);
      res.redirect(buildRedirectUrl(req, 'pending'));
    }
  },

  resetMonth: async (req: Request, res: Response) => {
    const redirectUrl = buildRedirectUrl(req, 'pending');
    try {
      const userRole = (req as any).session?.user?.role;
      if (userRole === 'ADMIN_DINAS') {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: 'Anda tidak memiliki izin untuk mereset laporan E-Kinerja bulanan.'
          };
          return (req as any).session.save(() => res.redirect(redirectUrl));
        }
        return res.status(403).send('Akses ditolak.');
      }

      const bulan = parseInt(String(req.body?.bulan || ''), 10);
      const tahun = parseInt(String(req.body?.tahun || ''), 10);
      const unitId = String(req.body?.unit || 'unit-all').trim();

      if (!bulan || bulan < 1 || bulan > 12 || !tahun || tahun < 2000 || tahun > 2100) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: 'Bulan atau tahun periode reset tidak valid.'
          };
          return (req as any).session.save(() => res.redirect(redirectUrl));
        }
        return res.redirect(redirectUrl);
      }

      const whereClause: any = { bulan, tahun };
      if (unitId && unitId !== 'unit-all') {
        whereClause.employee = { unitId };
      }

      const reportsToDelete = await prisma.ekinerjaReport.findMany({
        where: whereClause,
        select: { id: true, fileHarianUrl: true, fileBulananUrl: true }
      });

      const bulanLabel = BULAN_NAMES[bulan] || `Bulan ${bulan}`;
      if (reportsToDelete.length === 0) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: `Tidak ada laporan E-Kinerja pada periode ${bulanLabel} ${tahun} untuk direset.`
          };
          return (req as any).session.save(() => res.redirect(redirectUrl));
        }
        return res.redirect(redirectUrl);
      }

      let deletedFilesCount = 0;
      for (const rep of reportsToDelete) {
        if (rep.fileHarianUrl) {
          try {
            await deleteFileFromStorage(rep.fileHarianUrl);
            deletedFilesCount++;
          } catch (e) {
            console.warn('[ekinerjaReviewController.resetMonth] Gagal hapus fileHarian:', e);
          }
        }
        if (rep.fileBulananUrl) {
          try {
            await deleteFileFromStorage(rep.fileBulananUrl);
            deletedFilesCount++;
          } catch (e) {
            console.warn('[ekinerjaReviewController.resetMonth] Gagal hapus fileBulanan:', e);
          }
        }
      }

      const deletedResult = await prisma.ekinerjaReport.deleteMany({ where: whereClause });

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: `Reset laporan E-Kinerja ${bulanLabel} ${tahun} berhasil: ${deletedResult.count} laporan dan ${deletedFilesCount} berkas fisik dihapus. Pegawai dapat melaporkan ulang.`
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }
      return res.redirect(redirectUrl);
    } catch (error) {
      console.error('Error in ekinerjaReviewController.resetMonth:', error);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'error',
          message: 'Gagal mereset laporan E-Kinerja bulanan.'
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }
      return res.redirect(redirectUrl);
    }
  },

  exportExcel: async (req: Request, res: Response) => {
    try {
      const bulan = parseInt(req.query.bulan as string) || new Date().getMonth() + 1;
      const tahun = parseInt(req.query.tahun as string) || new Date().getFullYear();
      const filterUnit = (req.query.unit as string) || 'unit-all';

      // Only allow SUPER_ADMIN and ADMIN_KORWIL
      const userRole = (req as any).session?.user?.role;
      if (userRole === 'ADMIN_DINAS') {
        return res.status(403).send('Akses ditolak.');
      }

      const whereClause: any = {};
      if (filterUnit !== 'unit-all') {
        whereClause.employee = { unitId: filterUnit };
      }

      // Fetch all employees + their reports for the month
      const [allEmployees, reports] = await Promise.all([
        prisma.employee.findMany({
          where: { aktif: true, ...(filterUnit !== 'unit-all' ? { unitId: filterUnit } : {}) },
          include: { unit: true },
          orderBy: [{ unit: { namaUnit: 'asc' } }, { nama: 'asc' }]
        }),
        prisma.ekinerjaReport.findMany({
          where: { bulan, tahun, ...(filterUnit !== 'unit-all' ? { employee: { unitId: filterUnit } } : {}) },
          include: { employee: { include: { unit: true } } }
        })
      ]);

      const reportsMap = new Map<string, any>();
      reports.forEach(r => reportsMap.set(r.employeeId, r));

      const rows = allEmployees.map((emp, idx) => {
        const report = reportsMap.get(emp.id);
        const status = !report ? 'Belum Upload' :
          report.statusReview === 'APPROVED' ? 'Disetujui' :
          report.statusReview === 'REJECTED' ? 'Ditolak' : 'Menunggu Review';
        return {
          'No': idx + 1,
          'NIP': emp.nip,
          'Nama Pegawai': emp.nama,
          'Jabatan': emp.jabatan || 'Guru',
          'Unit Kerja / Sekolah': emp.unit.namaUnit,
          'Status Kepegawaian': emp.statusKepegawaian,
          'Laporan Harian': report?.fileHarianName || '-',
          'Laporan Bulanan': report?.fileBulananName || '-',
          'Nilai Harian': report?.nilaiHarian !== null && report?.nilaiHarian !== undefined ? report.nilaiHarian : '-',
          'Nilai Bulanan': report?.nilaiBulanan !== null && report?.nilaiBulanan !== undefined ? report.nilaiBulanan : '-',
          'Status Review': status,
          'Catatan Admin': report?.catatanAdmin || '-',
          'Diverifikasi Oleh': report?.reviewedBy || '-',
          'Tanggal Review': report?.reviewedAt || '-'
        };
      });

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows);

      // Set column widths
      ws['!cols'] = [
        { wch: 5 }, { wch: 22 }, { wch: 35 }, { wch: 20 }, { wch: 35 },
        { wch: 18 }, { wch: 30 }, { wch: 30 }, { wch: 14 }, { wch: 14 },
        { wch: 18 }, { wch: 35 }, { wch: 25 }, { wch: 20 }
      ];

      XLSX.utils.book_append_sheet(wb, ws, `E-Kinerja ${BULAN_NAMES[bulan]} ${tahun}`);

      const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' });
      const filename = `Laporan_EKinerja_${BULAN_NAMES[bulan]}_${tahun}.xlsx`;

      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.send(buffer);
    } catch (error) {
      console.error('Error in exportExcel:', error);
      res.status(500).send('Gagal mengekspor data.');
    }
  },

  exportPdf: async (req: Request, res: Response) => {
    try {
      const bulan = parseInt(req.query.bulan as string) || new Date().getMonth() + 1;
      const tahun = parseInt(req.query.tahun as string) || new Date().getFullYear();
      const filterUnit = (req.query.unit as string) || 'unit-all';

      // Only allow SUPER_ADMIN and ADMIN_KORWIL
      const userRole = (req as any).session?.user?.role;
      if (userRole === 'ADMIN_DINAS') {
        return res.status(403).send('Akses ditolak.');
      }

      const [allEmployees, reports, units] = await Promise.all([
        prisma.employee.findMany({
          where: { aktif: true, ...(filterUnit !== 'unit-all' ? { unitId: filterUnit } : {}) },
          include: { unit: true },
          orderBy: [{ unit: { namaUnit: 'asc' } }, { nama: 'asc' }]
        }),
        prisma.ekinerjaReport.findMany({
          where: { bulan, tahun, ...(filterUnit !== 'unit-all' ? { employee: { unitId: filterUnit } } : {}) },
          include: { employee: true }
        }),
        prisma.unit.findMany({ orderBy: { namaUnit: 'asc' } })
      ]);

      const reportsMap = new Map<string, any>();
      reports.forEach(r => reportsMap.set(r.employeeId, r));

      const unitLabel = filterUnit === 'unit-all' ? 'Semua Unit Kerja' :
        units.find(u => u.id === filterUnit)?.namaUnit || '-';

      const rows = allEmployees.map((emp, idx) => {
        const report = reportsMap.get(emp.id);
        const status = !report ? 'Belum Upload' :
          report.statusReview === 'APPROVED' ? 'Disetujui' :
          report.statusReview === 'REJECTED' ? 'Ditolak' : 'Menunggu';
        const statusColor = !report ? '#94a3b8' :
          report.statusReview === 'APPROVED' ? '#16a34a' :
          report.statusReview === 'REJECTED' ? '#dc2626' : '#d97706';
        return { idx: idx + 1, emp, report, status, statusColor };
      });

      const printedAt = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'short' });

      const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<title>Laporan E-Kinerja ${BULAN_NAMES[bulan]} ${tahun}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: Arial, sans-serif; font-size: 10px; color: #1e293b; background: #fff; }
  @page { size: A4 landscape; margin: 10mm 12mm; }
  .header { text-align: center; margin-bottom: 10px; border-bottom: 2px solid #1e3a5f; padding-bottom: 8px; }
  .header h1 { font-size: 14px; font-weight: bold; color: #1e3a5f; }
  .header p { font-size: 10px; color: #475569; margin-top: 2px; }
  .meta { display: flex; justify-content: space-between; font-size: 9px; color: #64748b; margin-bottom: 8px; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #1e3a5f; color: white; padding: 5px 6px; text-align: left; font-size: 9px; }
  td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; font-size: 9px; }
  tr:nth-child(even) td { background: #f8fafc; }
  .status { font-weight: bold; font-size: 8px; padding: 2px 5px; border-radius: 4px; display: inline-block; }
  .footer { margin-top: 14px; font-size: 8px; color: #94a3b8; text-align: center; }
  .summary { display: flex; gap: 12px; margin-bottom: 8px; font-size: 9px; }
  .summary-box { padding: 4px 8px; border-radius: 4px; border: 1px solid #e2e8f0; }
  @media print {
    .no-print { display: none !important; }
    body { background: white; }
  }
</style>
</head>
<body>
<div class="no-print" style="position:fixed;top:12px;right:14px;z-index:999;">
  <button onclick="window.print()" style="background:#1e3a5f;color:white;border:none;padding:8px 16px;border-radius:8px;cursor:pointer;font-size:11px;font-weight:bold;">🖨 Cetak / Save PDF</button>
  <button onclick="window.close()" style="background:#64748b;color:white;border:none;padding:8px 12px;border-radius:8px;cursor:pointer;font-size:11px;margin-left:6px;">✕ Tutup</button>
</div>
<div class="header">
  <h1>LAPORAN E-KINERJA PEGAWAI</h1>
  <p>Korwil Pendidikan Kecamatan Cibitung &nbsp;|&nbsp; Periode: ${BULAN_NAMES[bulan]} ${tahun} &nbsp;|&nbsp; Unit: ${unitLabel}</p>
</div>
<div class="meta">
  <span>Total Pegawai: <b>${rows.length}</b></span>
  <span>Dicetak: ${printedAt}</span>
</div>
<table>
  <thead>
    <tr>
      <th style="width:28px;">No</th>
      <th style="width:110px;">NIP</th>
      <th style="width:170px;">Nama Pegawai</th>
      <th style="width:160px;">Unit Kerja / Sekolah</th>
      <th style="width:100px;">Status Kepegawaian</th>
      <th style="width:50px;">Nilai Harian</th>
      <th style="width:50px;">Nilai Bulanan</th>
      <th style="width:70px;">Status Review</th>
      <th>Catatan Admin</th>
    </tr>
  </thead>
  <tbody>
    ${rows.map(r => `
    <tr>
      <td style="text-align:center;">${r.idx}</td>
      <td style="font-family:monospace;">${r.emp.nip}</td>
      <td><b>${r.emp.nama}</b></td>
      <td>${r.emp.unit.namaUnit}</td>
      <td>${r.emp.statusKepegawaian}</td>
      <td style="text-align:center;">${r.report?.nilaiHarian !== null && r.report?.nilaiHarian !== undefined ? r.report.nilaiHarian : '-'}</td>
      <td style="text-align:center;">${r.report?.nilaiBulanan !== null && r.report?.nilaiBulanan !== undefined ? r.report.nilaiBulanan : '-'}</td>
      <td><span class="status" style="color:${r.statusColor};border:1px solid ${r.statusColor};">${r.status}</span></td>
      <td>${r.report?.catatanAdmin || '-'}</td>
    </tr>`).join('')}
  </tbody>
</table>
<div class="footer">
  Dokumen ini digenerate otomatis oleh Sistem SIMPEG Korwil Cibitung &mdash; ${printedAt}
</div>
<script>
  // Auto-show print dialog on load if query includes autoprint
  window.onload = function() {
    if (new URLSearchParams(window.location.search).get('autoprint') === '1') {
      setTimeout(() => window.print(), 500);
    }
  };
</script>
</body>
</html>`;

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (error) {
      console.error('Error in exportPdf:', error);
      res.status(500).send('Gagal memuat halaman cetak.');
    }
  }
};

