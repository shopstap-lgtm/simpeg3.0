import { Request, Response } from 'express';
import prisma from '../../lib/prisma';
import { deleteFileFromStorage } from '../../lib/supabase';
import { getCachedUnits } from '../../services/cacheService';

export const pegawaiAdminController = {
  show: async (req: Request, res: Response) => {
    try {
      const selectedUnit = (req.query.unit as string) || 'unit-all';
      const selectedStatus = (req.query.status as string) || 'ALL';
      const selectedAktif = (req.query.keaktifan as string) || 'ALL';
      const search = (req.query.search as string) || '';

      // Pagination setup: Default 50 baris, atau tampilkan semua jika filter unit kerja dipilih
      const isUnitFiltered = selectedUnit !== 'unit-all';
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
        limit = 999999;
        effectiveLimitLabel = 'all';
      } else {
        limit = 50;
        effectiveLimitLabel = 50;
      }

      const whereClause: any = {};

      if (selectedUnit !== 'unit-all') {
        whereClause.unitId = selectedUnit;
      }

      if (selectedStatus !== 'ALL') {
        whereClause.statusKepegawaian = selectedStatus;
      }

      if (selectedAktif === 'AKTIF') {
        whereClause.aktif = true;
      } else if (selectedAktif === 'NONAKTIF') {
        whereClause.aktif = false;
      }

      if (search.trim() !== '') {
        const q = search.trim();
        whereClause.OR = [
          { nama: { contains: q, mode: 'insensitive' } },
          { nip: { contains: q, mode: 'insensitive' } },
          { nik: { contains: q, mode: 'insensitive' } },
          { noHp: { contains: q, mode: 'insensitive' } },
          { jabatan: { contains: q, mode: 'insensitive' } }
        ];
      }

      const [allUnits, totalFilteredEmployees, employees, groupedStats] = await Promise.all([
        getCachedUnits(),
        prisma.employee.count({ where: whereClause }),
        prisma.employee.findMany({
          where: whereClause,
          include: { unit: true },
          orderBy: [
            { unit: { namaUnit: 'asc' } },
            { nama: 'asc' }
          ],
          skip: limit === 999999 ? 0 : (page - 1) * limit,
          take: limit
        }),
        prisma.employee.groupBy({
          by: ['statusKepegawaian', 'aktif'],
          _count: { _all: true }
        })
      ]);

      let totalAll = 0;
      let countPns = 0;
      let countPppk = 0;
      let countPppkPw = 0;
      let countOs = 0;
      let countAktif = 0;
      let countNonAktif = 0;

      for (const row of groupedStats) {
        const cnt = row._count._all;
        totalAll += cnt;
        if (row.aktif) countAktif += cnt;
        else countNonAktif += cnt;

        if (row.statusKepegawaian === 'PNS') countPns += cnt;
        else if (row.statusKepegawaian === 'PPPK') countPppk += cnt;
        else if (row.statusKepegawaian === 'PPPK_PW') countPppkPw += cnt;
        else if (row.statusKepegawaian === 'OUTSOURCING') countOs += cnt;
      }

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

      res.render('admin/pegawai', {
        title: 'Master Data Pegawai - Super Admin SIMPEG',
        page: 'admin-pegawai',
        employees: employees.map(e => ({
          id: e.id,
          nip: e.nip,
          nama: e.nama,
          nik: e.nik || '',
          noHp: e.noHp || '',
          jabatan: e.jabatan || 'Guru',
          statusKepegawaian: e.statusKepegawaian,
          unitId: e.unitId,
          unitNama: e.unit.namaUnit,
          aktif: e.aktif,
          npwp: e.npwp || ''
        })),
        units,
        allUnits,
        selectedUnit,
        selectedStatus,
        selectedAktif,
        search,
        totalAll,
        countPns,
        countPppk,
        countPppkPw,
        countOs,
        countAktif,
        countNonAktif,
        pagination,
        toast,
        user: (req as any).session?.user || { role: 'SUPER_ADMIN', namaLengkap: 'Administrator Utama' }
      });
    } catch (error) {
      console.error('Error in pegawaiAdminController.show:', error);
      res.status(500).send('Terjadi kesalahan saat memuat data pegawai.');
    }
  },

  create: async (req: Request, res: Response) => {
    try {
      const { nip, nama, nik, noHp, jabatan, unitId, statusKepegawaian, aktif, npwp } = req.body;

      if (!nip || !nama || !unitId) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: 'NIP, Nama Pegawai, dan Unit Kerja wajib diisi.'
          };
        }
        return res.redirect('/admin/pegawai');
      }

      const cleanNip = nip.trim();
      const existing = await prisma.employee.findUnique({
        where: { nip: cleanNip }
      });

      if (existing) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: `Pegawai dengan NIP ${cleanNip} sudah terdaftar (${existing.nama}).`
          };
        }
        return res.redirect('/admin/pegawai');
      }

      let formattedNpwp: string | null = null;
      if (npwp && npwp.trim() !== '') {
        const d = npwp.replace(/\D/g, '');
        if (d.length === 15) {
          formattedNpwp = `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 15)}`;
        } else if (d.length === 16) {
          formattedNpwp = `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 16)}`;
        } else {
          formattedNpwp = npwp.trim();
        }
      }

      const newEmp = await prisma.employee.create({
        data: {
          nip: cleanNip,
          nama: nama.trim(),
          nik: nik && nik.trim() !== '' ? nik.trim() : null,
          noHp: noHp && noHp.trim() !== '' ? noHp.trim() : null,
          jabatan: jabatan && jabatan.trim() !== '' ? jabatan.trim() : 'Guru',
          unitId,
          statusKepegawaian: statusKepegawaian || 'PNS',
          aktif: aktif === 'true' || aktif === true || aktif === 'on' || aktif === undefined,
          npwp: formattedNpwp
        },
        include: { unit: true }
      });

      // Seed baseline attendance days for current active month
      const cms = await prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } });
      const activeBulan = cms?.selectedMonth || 7;
      const activeTahun = cms?.selectedYear || 2026;

      const period = await prisma.attendancePeriod.upsert({
        where: { bulan_tahun: { bulan: activeBulan, tahun: activeTahun } },
        update: {},
        create: { bulan: activeBulan, tahun: activeTahun }
      });

      const totalDays = new Date(activeTahun, activeBulan, 0).getDate();
      for (let day = 1; day <= totalDays; day++) {
        const date = new Date(activeTahun, activeBulan - 1, day);
        const isWeekend = date.getDay() === 0 || date.getDay() === 6;

        await prisma.attendanceDay.create({
          data: {
            employeeId: newEmp.id,
            periodId: period.id,
            tanggal: day,
            status: isWeekend ? 'LIBUR' : 'HADIR',
            keterangan: isWeekend ? 'Akhir Pekan' : null
          }
        });
      }

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: `Pegawai '${newEmp.nama}' berhasil ditambahkan ke ${newEmp.unit.namaUnit}.`
        };
      }

      res.redirect('/admin/pegawai');
    } catch (error: any) {
      console.error('Error creating employee:', error);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: `Gagal menambah pegawai: ${error.message}`
        };
      }
      res.redirect('/admin/pegawai');
    }
  },

  update: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { nip, nama, nik, noHp, jabatan, unitId, statusKepegawaian, aktif, npwp } = req.body;

      const cleanNip = nip ? nip.trim() : undefined;

      // Check if NIP is taken by another employee
      if (cleanNip) {
        const existing = await prisma.employee.findUnique({
          where: { nip: cleanNip }
        });
        if (existing && existing.id !== id) {
          if ((req as any).session) {
            (req as any).session.toast = {
              type: 'warning',
              message: `NIP ${cleanNip} sudah digunakan oleh pegawai lain (${existing.nama}).`
            };
          }
          return res.redirect('/admin/pegawai');
        }
      }

      let formattedNpwp: string | null | undefined = undefined;
      if (npwp !== undefined) {
        const trimmed = (npwp || '').trim();
        if (trimmed === '') {
          formattedNpwp = null;
        } else {
          const d = trimmed.replace(/\D/g, '');
          if (d.length === 15) {
            formattedNpwp = `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 15)}`;
          } else if (d.length === 16) {
            formattedNpwp = `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 16)}`;
          } else {
            formattedNpwp = trimmed;
          }
        }
      }

      const updated = await prisma.employee.update({
        where: { id },
        data: {
          nip: cleanNip,
          nama: nama ? nama.trim() : undefined,
          nik: nik !== undefined ? (nik.trim() || null) : undefined,
          noHp: noHp !== undefined ? (noHp.trim() || null) : undefined,
          jabatan: jabatan !== undefined ? jabatan.trim() : undefined,
          unitId: unitId || undefined,
          statusKepegawaian: statusKepegawaian || undefined,
          aktif: aktif === 'true' || aktif === true || aktif === 'on',
          npwp: formattedNpwp
        },
        include: { unit: true }
      });

      // Sync NPWP to any NCR employee pages if updated
      if (formattedNpwp !== undefined) {
        const first4 = formattedNpwp ? formattedNpwp.replace(/\D/g, '').slice(0, 4) : null;
        await prisma.ncrEmployeePage.updateMany({
          where: {
            OR: [
              { employeeId: updated.id },
              { nip: updated.nip }
            ]
          },
          data: {
            npwp: formattedNpwp,
            npwpLast4: first4
          }
        });
      }

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: `Data pegawai '${updated.nama}' berhasil diperbarui.`
        };
      }

      res.redirect('/admin/pegawai');
    } catch (error: any) {
      console.error('Error updating employee:', error);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: `Gagal memperbarui data: ${error.message}`
        };
      }
      res.redirect('/admin/pegawai');
    }
  },

  toggleActive: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const emp = await prisma.employee.findUnique({ where: { id } });

      if (emp) {
        const updated = await prisma.employee.update({
          where: { id },
          data: { aktif: !emp.aktif }
        });

        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'success',
            message: `Status pegawai ${updated.nama} berhasil diubah menjadi ${updated.aktif ? 'Aktif' : 'Non-Aktif'}.`
          };
        }
      }

      const referer = req.get('referer');
      if (referer && referer.includes('/admin/pegawai')) {
        return res.redirect(referer);
      }
      res.redirect('/admin/pegawai');
    } catch (error) {
      console.error('Error in toggleActive employee:', error);
      res.redirect('/admin/pegawai');
    }
  },

  delete: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      // Cari dan hapus semua file fisik yang pernah diunggah oleh pegawai ini (ekinerja & klarifikasi)
      try {
        const [empReports, empClarifications] = await Promise.all([
          prisma.ekinerjaReport.findMany({ where: { employeeId: id } }),
          prisma.clarification.findMany({ where: { employeeId: id } })
        ]);

        for (const rep of empReports) {
          if (rep.fileHarianUrl) await deleteFileFromStorage(rep.fileHarianUrl);
          if (rep.fileBulananUrl) await deleteFileFromStorage(rep.fileBulananUrl);
        }

        for (const cl of empClarifications) {
          if (cl.fileUrl) await deleteFileFromStorage(cl.fileUrl);
        }
      } catch (fileErr) {
        console.warn('Gagal membersihkan file fisik saat pegawai dihapus:', fileErr);
      }

      const deleted = await prisma.employee.delete({
        where: { id }
      });

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'warning',
          message: `Data pegawai '${deleted.nama}' (NIP: ${deleted.nip}) telah dihapus dari sistem.`
        };
      }

      res.redirect('/admin/pegawai');
    } catch (error: any) {
      console.error('Error deleting employee:', error);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: `Gagal menghapus pegawai: ${error.message}`
        };
      }
      res.redirect('/admin/pegawai');
    }
  },

  bulkStatus: async (req: Request, res: Response) => {
    try {
      const { ids, action } = req.body;
      let targetIds: string[] = [];
      if (typeof ids === 'string') {
        try { targetIds = JSON.parse(ids); } catch { targetIds = [ids]; }
      } else if (Array.isArray(ids)) {
        targetIds = ids;
      }

      if (!targetIds || targetIds.length === 0) {
        if ((req as any).session) {
          (req as any).session.toast = { type: 'warning', message: 'Pilih minimal satu pegawai.' };
        }
        return res.redirect('/admin/pegawai');
      }

      const isAktif = action === 'activate';
      await prisma.employee.updateMany({
        where: { id: { in: targetIds } },
        data: { aktif: isAktif }
      });

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: `${targetIds.length} pegawai berhasil diubah statusnya menjadi ${isAktif ? 'Aktif' : 'Non-Aktif'}.`
        };
      }

      const referer = req.get('referer');
      if (referer && referer.includes('/admin/pegawai')) {
        return res.redirect(referer);
      }
      res.redirect('/admin/pegawai');
    } catch (error) {
      console.error('Error in pegawaiAdminController.bulkStatus:', error);
      res.redirect('/admin/pegawai');
    }
  },

  bulkDelete: async (req: Request, res: Response) => {
    try {
      const { ids } = req.body;
      let targetIds: string[] = [];
      if (typeof ids === 'string') {
        try { targetIds = JSON.parse(ids); } catch { targetIds = [ids]; }
      } else if (Array.isArray(ids)) {
        targetIds = ids;
      }

      if (!targetIds || targetIds.length === 0) {
        if ((req as any).session) {
          (req as any).session.toast = { type: 'warning', message: 'Pilih minimal satu pegawai untuk dihapus.' };
        }
        return res.redirect('/admin/pegawai');
      }

      // Cleanup files for deleted employees in background
      try {
        const [empReports, empClarifications] = await Promise.all([
          prisma.ekinerjaReport.findMany({ where: { employeeId: { in: targetIds } } }),
          prisma.clarification.findMany({ where: { employeeId: { in: targetIds } } })
        ]);

        for (const rep of empReports) {
          if (rep.fileHarianUrl) await deleteFileFromStorage(rep.fileHarianUrl);
          if (rep.fileBulananUrl) await deleteFileFromStorage(rep.fileBulananUrl);
        }

        for (const cl of empClarifications) {
          if (cl.fileUrl) await deleteFileFromStorage(cl.fileUrl);
        }
      } catch (fileErr) {
        console.warn('Gagal membersihkan file fisik saat bulk delete pegawai:', fileErr);
      }

      const deleteResult = await prisma.employee.deleteMany({
        where: { id: { in: targetIds } }
      });

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'warning',
          message: `${deleteResult.count} data pegawai berhasil dihapus dari sistem.`
        };
      }

      res.redirect('/admin/pegawai');
    } catch (error: any) {
      console.error('Error in pegawaiAdminController.bulkDelete:', error);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: `Gagal menghapus pegawai secara massal: ${error.message}`
        };
      }
      res.redirect('/admin/pegawai');
    }
  }
};
