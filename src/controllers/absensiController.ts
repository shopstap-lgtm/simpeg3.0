import { Request, Response } from 'express';
import * as XLSX from 'xlsx';
import prisma from '../lib/prisma';
import { getCurrentTenantSlug, getKecamatanName } from '../lib/tenantContext';
import { holidayService } from '../services/holidayService';
import { getCachedCmsConfig, getCachedUnits } from '../services/cacheService';
import { invalidateDashboardStatsCache } from '../services/statsService';
import { isGenuinePdfMulterFile } from '../utils/fileValidation';
import { convertMulterFileToPdf } from '../utils/pdfConverter';

const BULAN_NAMES = ['', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const parseStatusFilter = (rawStatus: any): string[] => {
  let list: string[] = [];
  if (Array.isArray(rawStatus)) {
    list = rawStatus.map(s => String(s).trim()).filter(Boolean);
  } else if (typeof rawStatus === 'string' && rawStatus.trim() !== '' && rawStatus.trim() !== 'all') {
    list = rawStatus.split(',').map(s => s.trim()).filter(Boolean);
  }
  return list.filter(s => s !== 'all');
};

const buildAbsensiRedirectUrl = (req: Request, fallbackBulan?: number, fallbackTahun?: number) => {
  const unit = (req.body?.filterUnit || req.query?.unit || '') as string;
  const bulan = req.body?.filterBulan || req.body?.bulan || req.query?.bulan || fallbackBulan || '';
  const tahun = req.body?.filterTahun || req.body?.tahun || req.query?.tahun || fallbackTahun || '';
  const search = (req.body?.filterSearch || req.query?.search || '') as string;
  const page = (req.body?.filterPage || req.query?.page || '') as string;
  const nip = (req.body?.filterNip || req.body?.nip || req.query?.nip || '') as string;
  const rawStatus = req.body?.filterStatus || req.body?.statusFilter || req.query?.statusFilter || '';
  const statusList = parseStatusFilter(rawStatus);

  const params = new URLSearchParams();
  if (nip && nip.trim()) params.set('nip', nip.trim());
  if (unit && unit !== 'unit-all') params.set('unit', unit);
  if (bulan) params.set('bulan', String(bulan));
  if (tahun) params.set('tahun', String(tahun));
  if (statusList.length > 0) params.set('statusFilter', statusList.join(','));
  if (search && search.trim()) params.set('search', search.trim());
  if (page && String(page) !== '1') params.set('page', String(page));

  const qs = params.toString();
  return qs ? `/absensi?${qs}` : '/absensi';
};

const parseDateRange = (str: string): { start: string; end: string } => {
  if (!str) return { start: '', end: '' };
  if (str.includes(' s/d ')) {
    const [s, e] = str.split(' s/d ').map(x => x.trim());
    return { start: s, end: e };
  }
  const t = str.trim();
  return { start: t, end: t };
};

const ADMIN_ROLES = new Set([
  'ADMIN',
  'SUPERADMIN',
  'SUPER_ADMIN',
  'ADMIN_DINAS',
  'ADMIN_SEKOLAH',
  'ADMIN_KORWIL',
]);

function isAdminSession(sessionUser: any): boolean {
  return !!sessionUser && ADMIN_ROLES.has(sessionUser.role);
}

function getVerifiedSchool(req: Request): { tenantSlug: string; unitId: string; unitNama: string } | null {
  const vs = (req as any).session?.verifiedAbsensiSchool;
  if (!vs || vs.tenantSlug !== getCurrentTenantSlug()) {
    return null;
  }
  return vs;
}

export const absensiController = {
  verifySchool: async (req: Request, res: Response) => {
    try {
      const { unitId, nipKepalaSekolah, bulan, tahun, cekMandiri } = req.body;
      const cleanNip = String(nipKepalaSekolah || '').replace(/\D/g, '');
      const qSuffix = `?bulan=${encodeURIComponent(bulan || '')}&tahun=${encodeURIComponent(tahun || '')}${cekMandiri ? '&cekMandiri=1' : ''}`;

      if (!unitId || !cleanNip) {
        if ((req as any).session) {
          (req as any).session.schoolVerifyError = 'Pilih sekolah dan masukkan NIP Kepala Sekolah terlebih dahulu.';
          return (req as any).session.save(() => res.redirect(`/absensi${qSuffix}`));
        }
        return res.redirect(`/absensi${qSuffix}`);
      }

      const unit = await prisma.unit.findUnique({ where: { id: String(unitId) } });
      if (!unit) {
        if ((req as any).session) {
          (req as any).session.schoolVerifyError = 'Sekolah / Unit Kerja tidak ditemukan.';
          return (req as any).session.save(() => res.redirect(`/absensi${qSuffix}`));
        }
        return res.redirect(`/absensi${qSuffix}`);
      }

      const storedNip = String(unit.nipKepalaSekolah || '').replace(/\D/g, '');
      if (!storedNip) {
        if ((req as any).session) {
          (req as any).session.schoolVerifyError = `NIP Kepala Sekolah untuk ${unit.namaUnit} belum diisi oleh Admin Korwil.`;
          return (req as any).session.save(() => res.redirect(`/absensi${qSuffix}`));
        }
        return res.redirect(`/absensi${qSuffix}`);
      }

      if (cleanNip !== storedNip) {
        if ((req as any).session) {
          (req as any).session.schoolVerifyError = `NIP Kepala Sekolah tidak cocok untuk ${unit.namaUnit}.`;
          return (req as any).session.save(() => res.redirect(`/absensi${qSuffix}`));
        }
        return res.redirect(`/absensi${qSuffix}`);
      }

      if ((req as any).session) {
        (req as any).session.verifiedAbsensiSchool = {
          tenantSlug: getCurrentTenantSlug(),
          unitId: unit.id,
          unitNama: unit.namaUnit,
        };
        delete (req as any).session.schoolVerifyError;
        return (req as any).session.save(() => res.redirect(`/absensi${qSuffix}`));
      }

      return res.redirect(`/absensi${qSuffix}`);
    } catch (error) {
      console.error('Error in verifySchool:', error);
      return res.redirect('/absensi');
    }
  },

  resetSchool: (req: Request, res: Response) => {
    const bulan = req.query.bulan || '';
    const tahun = req.query.tahun || '';
    const cekMandiri = req.query.cekMandiri ? '&cekMandiri=1' : '';
    if ((req as any).session) {
      delete (req as any).session.verifiedAbsensiSchool;
      delete (req as any).session.schoolVerifyError;
      return (req as any).session.save(() =>
        res.redirect(`/absensi?bulan=${encodeURIComponent(String(bulan))}&tahun=${encodeURIComponent(String(tahun))}${cekMandiri}`)
      );
    }
    return res.redirect('/absensi');
  },

  show: async (req: Request, res: Response) => {
    try {
      const cms = await getCachedCmsConfig();
      const activeDefaultMonth = cms?.selectedMonth || 7;
      const activeDefaultYear = cms?.selectedYear || 2026;

      const sessionUser = (req as any).session?.user || null;
      const isAdmin = isAdminSession(sessionUser);
      const absensiPublicMode: string = res.locals.absensiPublicMode || 'PER_PEGAWAI';
      const verifiedSchool = getVerifiedSchool(req);
      const schoolVerifyError = (req as any).session?.schoolVerifyError || null;
      if ((req as any).session?.schoolVerifyError) {
        delete (req as any).session.schoolVerifyError;
      }

      const bulan = parseInt(req.query.bulan as string) || activeDefaultMonth;
      const tahun = parseInt(req.query.tahun as string) || activeDefaultYear;
      const selectedUnit = (req.query.unit as string) || 'unit-all';
      const search = ((req.query.search as string) || '').trim();
      const rawNip = (req.query.nip as string) || '';
      const nipQuery = rawNip.replace(/\s+/g, '').trim();
      const isCekMandiri = req.query.cekMandiri === '1';
      const selectedStatuses = isAdmin ? parseStatusFilter(req.query.statusFilter || req.query['statusFilter[]'] || req.query.status) : [];
      const statusFilter = selectedStatuses.join(',');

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

      const whereEmp: any = { aktif: true };
      if (selectedUnit && selectedUnit !== 'unit-all') {
        whereEmp.unitId = selectedUnit;
      }
      if (nipQuery) {
        whereEmp.nip = nipQuery;
      } else if (search) {
        whereEmp.OR = [
          { nama: { contains: search, mode: 'insensitive' } },
          { nip: { contains: search } }
        ];
      }

      let employees: any[] = [];
      let totalFilteredEmployees = 0;
      let checkedEmployee: any = null;
      let nipNotFound = false;
      const allActiveEmployees: any[] = [];

      const allUnits = await getCachedUnits();
      let periodDays: any[] = [];
      let clarifications: any[] = [];

      // JIKA MODE PUBLIK / TRIAL
      const isCekPresensiClosed = !isAdmin && !!(cms as any)?.maintenanceCekPresensi;
      if ((!isAdmin || isCekMandiri) && absensiPublicMode === 'PER_SEKOLAH') {
        if (verifiedSchool && !isCekPresensiClosed) {
          const empList = await prisma.employee.findMany({
            where: { unitId: verifiedSchool.unitId, aktif: true },
            include: { unit: true },
            orderBy: { nama: 'asc' }
          });
          employees = empList;
          totalFilteredEmployees = empList.length;

          if (empList.length > 0) {
            const empIds = empList.map(e => e.id);
            const [periodOnly, empClars] = await Promise.all([
              prisma.attendancePeriod.findUnique({
                where: { bulan_tahun: { bulan, tahun } },
                select: { id: true }
              }),
              prisma.clarification.findMany({
                where: { employeeId: { in: empIds } },
                include: { employee: { include: { unit: true } } },
                orderBy: { createdAt: 'desc' }
              })
            ]);
            clarifications = empClars;
            if (periodOnly) {
              periodDays = await prisma.attendanceDay.findMany({
                where: {
                  periodId: periodOnly.id,
                  employeeId: { in: empIds }
                }
              });
            }
          }
        } else {
          employees = [];
          totalFilteredEmployees = 0;
        }
      } else if (nipQuery && !isCekPresensiClosed) {
        const foundEmp = await prisma.employee.findFirst({
          where: { nip: nipQuery, aktif: true },
          include: { unit: true }
        });

        if (foundEmp) {
          checkedEmployee = foundEmp;
          employees = [foundEmp];
          totalFilteredEmployees = 1;

          const [period, empClars] = await Promise.all([
            prisma.attendancePeriod.findUnique({
              where: { bulan_tahun: { bulan, tahun } },
              select: {
                id: true,
                attendanceDays: {
                  where: { employeeId: foundEmp.id }
                }
              }
            }),
            prisma.clarification.findMany({
              where: { employeeId: foundEmp.id },
              include: { employee: { include: { unit: true } } },
              orderBy: { createdAt: 'desc' }
            })
          ]);
          periodDays = period?.attendanceDays || [];
          clarifications = empClars;
        } else {
          nipNotFound = true;
          employees = [];
          totalFilteredEmployees = 0;
        }
      } else if (!isAdmin || isCekMandiri) {
        // PUBLIK atau ADMIN MODE TRIAL: Belum memasukkan NIP -> tabel kosong, lewati query berat attendanceDays & clarifications
        employees = [];
        totalFilteredEmployees = 0;
      } else {
        // ADMIN / SUPER ADMIN tanpa filter NIP khusus: Tampilkan seluruh pegawai dengan paginasi
        const periodOnly = await prisma.attendancePeriod.findUnique({
          where: { bulan_tahun: { bulan, tahun } },
          select: { id: true }
        });

        if (selectedStatuses.length > 0) {
          if (periodOnly) {
            const matchingEmpDays = await prisma.attendanceDay.findMany({
              where: {
                periodId: periodOnly.id,
                status: { in: selectedStatuses }
              },
              distinct: ['employeeId'],
              select: { employeeId: true }
            });
            const matchingEmpIds = matchingEmpDays.map(d => d.employeeId);
            whereEmp.id = { in: matchingEmpIds };
          } else {
            whereEmp.id = { in: [] };
          }
        }

        const [empCount, empList, adminClars] = await Promise.all([
          prisma.employee.count({ where: whereEmp }),
          prisma.employee.findMany({
            where: whereEmp,
            include: { unit: true },
            orderBy: [
              { unit: { namaUnit: 'asc' } },
              { nama: 'asc' }
            ],
            skip: limit === 999999 ? 0 : (page - 1) * limit,
            take: limit
          }),
          prisma.clarification.findMany({
            include: { employee: { include: { unit: true } } },
            orderBy: { createdAt: 'desc' }
          })
        ]);
        totalFilteredEmployees = empCount;
        employees = empList;
        clarifications = adminClars;

        if (periodOnly && empList.length > 0) {
          periodDays = await prisma.attendanceDay.findMany({
            where: {
              periodId: periodOnly.id,
              employeeId: { in: empList.map(e => e.id) }
            }
          });
        }
      }

      const daysInMonth = new Date(tahun, bulan, 0).getDate();

      // OPTIMASI: Pre-group attendance days ke Map<employeeId, Map<tanggal, day>>
      const attendanceByEmp = new Map<string, Map<number, any>>();
      for (const d of periodDays) {
        let m = attendanceByEmp.get(d.employeeId);
        if (!m) {
          m = new Map();
          attendanceByEmp.set(d.employeeId, m);
        }
        m.set(d.tanggal, d);
      }

      // Deduplikasi & penimpaan klarifikasi usang per pegawai:
      // Karena clarifications di-order createdAt desc, klarifikasi yang lebih baru muncul lebih dulu.
      // Jika suatu tanggal/rentang tanggal sudah diajukan ulang (PENDING) atau disetujui (APPROVED),
      // maka klarifikasi lama yang berstatus REJECTED untuk tanggal tersebut ditimpa dan TIDAK ditampilkan lagi di riwayat maupun evaluasi status.
      const activeClarifications: typeof clarifications = [];
      const seenEmpDateRanges = new Map<string, Array<{ start: string; end: string }>>();

      for (const c of clarifications) {
        const empId = c.employeeId;
        const curRange = parseDateRange(c.tanggalAbsen);
        let ranges = seenEmpDateRanges.get(empId);
        if (!ranges) {
          ranges = [];
          seenEmpDateRanges.set(empId, ranges);
        }

        const isCoveredByNewer = ranges.some(r => r.start <= curRange.end && r.end >= curRange.start);

        if (!isCoveredByNewer) {
          activeClarifications.push(c);
          ranges.push(curRange);
        } else if (c.statusVerifikasi !== 'REJECTED') {
          const isExactSame = ranges.some(r => r.start === curRange.start && r.end === curRange.end);
          if (!isExactSame) {
            activeClarifications.push(c);
          }
        }
      }

      // OPTIMASI: Pre-group klarifikasi ke Map<employeeId, Clarification[]>
      const clarificationsByEmp = new Map<string, any[]>();
      for (const c of activeClarifications) {
        let arr = clarificationsByEmp.get(c.employeeId);
        if (!arr) {
          arr = [];
          clarificationsByEmp.set(c.employeeId, arr);
        }
        arr.push(c);
      }

      // OPTIMASI: Precalculate metadata hari libur bulan ini 1 kali
      const holidaysMap = holidayService.getHolidaysForMonth(tahun, bulan);
      const daysMeta: { day: number; isWeekend: boolean; nationalHoliday: any }[] = [];
      for (let day = 1; day <= daysInMonth; day++) {
        const date = new Date(tahun, bulan - 1, day);
        const dayOfWeek = date.getDay();
        daysMeta.push({
          day,
          isWeekend: dayOfWeek === 0, // Hanya hari Minggu yang otomatis libur akhir pekan, Sabtu merupakan hari aktif
          nationalHoliday: holidaysMap.get(day) || null
        });
      }

      // Build recap per employee (O(1) Map lookups per day)
      const recap = employees.map(emp => {
        const empDaysMap = attendanceByEmp.get(emp.id);
        const empClarifications = clarificationsByEmp.get(emp.id) || [];

        const days: any[] = [];
        let hadirCount = 0;
        let tkCount = 0;
        let dlCount = 0;
        let dlKuningCount = 0;
        let tlCount = 0;
        let pcCount = 0;
        let stCount = 0;
        let ctCount = 0;
        let llCount = 0;
        let totalEfektif = 0;

        for (const meta of daysMeta) {
          const day = meta.day;
          let status = 'EMPTY';
          let keterangan: string | null = null;
          const isHolidayOrWeekend = meta.isWeekend || meta.nationalHoliday !== null;

          if (empDaysMap && empDaysMap.has(day)) {
            const existing = empDaysMap.get(day);
            if (isHolidayOrWeekend && existing.keterangan?.startsWith('Klarifikasi Disetujui')) {
              status = 'LIBUR';
              keterangan = meta.nationalHoliday ? `Libur Nasional: ${meta.nationalHoliday.name}` : 'Akhir Pekan';
            } else {
              status = existing.status;
              keterangan = (existing.keterangan && (existing.keterangan.startsWith('Sinkronisasi Absen') || existing.keterangan.includes('.xls')))
                ? null
                : existing.keterangan;
            }
          } else if (meta.nationalHoliday) {
            status = 'LIBUR';
            keterangan = `Libur Nasional: ${meta.nationalHoliday.name}`;
          } else if (meta.isWeekend) {
            status = 'LIBUR';
            keterangan = 'Akhir Pekan';
          } else {
            status = 'EMPTY';
            keterangan = 'Belum Ada Data Presensi';
          }

          // Find clarification status for this date (hanya untuk hari kerja, libur/weekend tetap aman)
          const dateStr = `${tahun}-${String(bulan).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          let clarificationStatus: string | null = null;
          let clarificationNote: string | null = null;

          if (!isHolidayOrWeekend) {
            for (const c of empClarifications) {
              let isMatch = false;
              if (c.tanggalAbsen.includes(' s/d ')) {
                const [startStr, endStr] = c.tanggalAbsen.split(' s/d ').map((s: string) => s.trim());
                if (dateStr >= startStr && dateStr <= endStr) {
                  isMatch = true;
                }
              } else if (c.tanggalAbsen === dateStr) {
                isMatch = true;
              }

              if (isMatch) {
                // c adalah klarifikasi TERBARU untuk tanggal dateStr ini
                if (c.statusVerifikasi === 'PENDING') {
                  clarificationStatus = 'PENDING';
                  clarificationNote = c.catatanAdmin || 'Sedang dalam review verifikasi';
                } else if (c.statusVerifikasi === 'APPROVED') {
                  clarificationStatus = 'APPROVED';
                  clarificationNote = c.catatanAdmin || 'Klarifikasi Disetujui';
                } else if (c.statusVerifikasi === 'REJECTED') {
                  // Titik merah berkedip hanya jika status presensi saat ini masih bermasalah (TK, DL_KUNING, EMPTY, LL, PC, TL)
                  const isProblematic = status === 'TK' || status === 'DL_KUNING' || status === 'EMPTY' || status === 'LL' || status === 'PC' || status === 'TL';
                  if (isProblematic) {
                    clarificationStatus = 'REJECTED';
                    clarificationNote = c.catatanAdmin || 'Ditolak: Bukti belum sesuai ketentuan';
                  }
                }
                break;
              }
            }
          }

          if (!isHolidayOrWeekend && status !== 'EMPTY' && status !== 'LIBUR') {
            if (status === 'LL') {
              llCount++;
            } else {
              totalEfektif++;
              if (status === 'HADIR') hadirCount++;
              else if (status === 'TK') tkCount++;
              else if (status === 'DL') dlCount++;
              else if (status === 'DL_KUNING') dlKuningCount++;
              else if (status === 'TL') tlCount++;
              else if (status === 'PC') pcCount++;
              else if (status === 'ST') stCount++;
              else if (status === 'CT') ctCount++;
            }
          }

          days.push({
            tanggal: day,
            status,
            keterangan,
            clarificationStatus,
            clarificationNote
          });
        }

        // Perhitungan persentase kehadiran:
        const totalPresent = hadirCount + dlCount + dlKuningCount + tlCount + pcCount + stCount + ctCount;
        const persentase = totalEfektif > 0 ? Math.round((totalPresent / totalEfektif) * 100) : 0;

        return {
          employee: {
            id: emp.id,
            nip: emp.nip,
            nama: emp.nama,
            jabatan: emp.jabatan || 'Guru',
            statusKepegawaian: emp.statusKepegawaian,
            unitNama: emp.unit?.namaUnit || '-'
          },
          days,
          summary: {
            hadir: totalPresent, // Menghitung total kehadiran: Hadir Normal + DL + DLK + TL + PC + ST + CT (seluruhnya kecuali TK)
            hadirNormal: hadirCount,
            tk: tkCount,
            dl: dlCount,
            dlKuning: dlKuningCount,
            tl: tlCount,
            pc: pcCount,
            st: stCount,
            ct: ctCount,
            ll: llCount,
            totalEfektif,
            persentase
          }
        };
      });

      const formattedClarifications = activeClarifications.map(c => ({
        id: c.id,
        employeeId: c.employeeId,
        employeeName: c.employee.nama,
        employeeNip: c.employee.nip,
        unitNama: c.employee.unit.namaUnit,
        tanggalAbsen: c.tanggalAbsen,
        statusAwal: c.statusAwal,
        statusPengganti: c.statusPengganti,
        alasan: c.alasan,
        fileUrl: c.fileUrl,
        fileName: c.fileName,
        statusVerifikasi: c.statusVerifikasi,
        catatanAdmin: c.catatanAdmin,
        reviewedBy: c.reviewedBy,
        reviewedAt: c.reviewedAt,
        createdAt: c.createdAt.toISOString().replace('T', ' ').substring(0, 16)
      }));

      const isDefaultPeriod = (bulan === activeDefaultMonth && tahun === activeDefaultYear);

      const units = [
        { id: 'unit-all', namaUnit: 'Semua Unit Kerja' },
        ...allUnits
      ];

      res.render('absensi', {
        title: `Rekap Absensi Pegawai - SIMPEG Korwil ${getKecamatanName()}`,
        page: 'absensi',
        user: sessionUser,
        recap,
        clarifications: formattedClarifications,
        units,
        allActiveEmployees,
        selectedUnit,
        statusFilter,
        selectedStatuses,
        bulan,
        tahun,
        namaBulan: ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'][bulan - 1] || `Bulan ${bulan}`,
        activeDefaultMonth,
        activeDefaultYear,
        daysInMonth,
        search,
        nipQuery,
        nipNotFound,
        checkedEmployee,
        absensiPublicMode,
        verifiedSchool,
        schoolVerifyError,
        isCekMandiri,
        isDefaultPeriod,
        holidays: Object.fromEntries(holidayService.getHolidaysForMonth(tahun, bulan)),
        isAdmin,
        isSuperAdminOrDinas: isAdmin && (sessionUser?.role === 'SUPER_ADMIN' || sessionUser?.role === 'ADMIN_DINAS'),
        klarifikasiConfig: (() => {
          // Load per-month policies
          let allPolicies: Record<string, any> = {};
          try { allPolicies = JSON.parse((cms as any)?.klarifikasiPolicies || '{}'); } catch { allPolicies = {}; }
          // Fallback: if allPolicies is empty, use legacy single-month fields
          if (Object.keys(allPolicies).length === 0) {
            const legacyMonth = (cms as any)?.klarifikasiMonth || cms?.selectedMonth || 7;
            allPolicies[String(legacyMonth)] = {
              praRekapEnabled: (cms as any)?.klarifikasiPraRekapEnabled || false,
              praRekapDates: (cms as any)?.klarifikasiPraRekapDates || 'ALL',
              nlEnabled: cms?.klarifikasiNlEnabled || false,
              nlDates: cms?.klarifikasiNlDates || 'ALL',
              pcEnabled: cms?.klarifikasiPcEnabled || false,
              pcDates: cms?.klarifikasiPcDates || 'ALL'
            };
          }
          return { policies: allPolicies };
        })(),
        pagination: {
          page,
          limit: effectiveLimitLabel,
          defaultLimit: isUnitFiltered ? 'all' : 50,
          isUnitFilter: isUnitFiltered,
          totalItems: totalFilteredEmployees,
          totalPages: limit === 999999 ? 1 : Math.max(1, Math.ceil(totalFilteredEmployees / limit)),
          from: totalFilteredEmployees === 0 ? 0 : (page - 1) * (limit === 999999 ? totalFilteredEmployees : limit) + 1,
          to: limit === 999999 ? totalFilteredEmployees : Math.min(page * limit, totalFilteredEmployees)
        },
        maintenanceCekPresensi: !!(cms as any)?.maintenanceCekPresensi,
        maintenanceTitle: (cms as any)?.maintenanceTitle || 'Sedang Dalam Pemeliharaan',
        maintenanceMessage: (cms as any)?.maintenanceMessage || 'Form cek presensi mandiri pegawai sedang dalam pemeliharaan berkala. Mohon kembali beberapa saat lagi.'
      });
    } catch (error: any) {
      console.error('Error in absensiController.show:', error);
      res.status(500).render('partials/404', {
        title: `Terjadi Kesalahan - SIMPEG Korwil ${getKecamatanName()}`,
        page: '500',
        user: (req as any).session?.user || null
      });
    }
  },

  directUpdate: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (!user) {
        return res.status(401).json({ success: false, message: 'Harus login terlebih dahulu' });
      }

      const { employeeId, tanggal, bulan, tahun, status, keterangan } = req.body;
      if (!employeeId || !tanggal || !bulan || !tahun || !status) {
        return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
      }

      const b = parseInt(bulan);
      const t = parseInt(tahun);
      const tgl = parseInt(tanggal);

      const period = await prisma.attendancePeriod.upsert({
        where: { bulan_tahun: { bulan: b, tahun: t } },
        update: {},
        create: { bulan: b, tahun: t }
      });

      if (status === 'EMPTY') {
        await prisma.attendanceDay.deleteMany({
          where: {
            employeeId,
            periodId: period.id,
            tanggal: tgl
          }
        });
      } else {
        await prisma.attendanceDay.upsert({
          where: {
            employeeId_periodId_tanggal: {
              employeeId,
              periodId: period.id,
              tanggal: tgl
            }
          },
          update: {
            status,
            keterangan: keterangan || null
          },
          create: {
            employeeId,
            periodId: period.id,
            tanggal: tgl,
            status,
            keterangan: keterangan || null
          }
        });
      }

      // Jika status presensi diubah menjadi status sah (HADIR, DL, ST, CT, dsb), bersihkan klarifikasi REJECTED lama pada tanggal ini
      if (status !== 'TK' && status !== 'DL_KUNING' && status !== 'EMPTY') {
        try {
          const dateStr = `${t}-${String(b).padStart(2, '0')}-${String(tgl).padStart(2, '0')}`;
          const oldRejected = await prisma.clarification.findMany({
            where: {
              employeeId,
              statusVerifikasi: 'REJECTED'
            }
          });
          const matchIds = oldRejected.filter(c => {
            if (c.tanggalAbsen.includes(' s/d ')) {
              const [s, e] = c.tanggalAbsen.split(' s/d ').map(x => x.trim());
              return dateStr >= s && dateStr <= e;
            }
            return c.tanggalAbsen === dateStr;
          }).map(c => c.id);

          if (matchIds.length > 0) {
            await prisma.clarification.deleteMany({
              where: { id: { in: matchIds } }
            });
          }
        } catch (e) {
          console.warn('[directUpdate] Cleanup old rejected clarification error:', e);
        }
      }

      invalidateDashboardStatsCache();
      const redirectUrl = buildAbsensiRedirectUrl(req, b, t);

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: status === 'EMPTY'
            ? `Status presensi tanggal ${tgl} berhasil dikosongkan.`
            : `Status presensi tanggal ${tgl} berhasil diubah menjadi ${status === 'LIBUR' ? 'Libur (L)' : status}.`
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }

      res.redirect(redirectUrl);
    } catch (error: any) {
      console.error('Error in absensiController.directUpdate:', error);
      res.redirect(buildAbsensiRedirectUrl(req));
    }
  },

  bulkDateUpdate: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (!user) {
        return res.status(401).json({ success: false, message: 'Harus login terlebih dahulu' });
      }

      if (user.role !== 'SUPER_ADMIN' && user.role !== 'ADMIN_DINAS') {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'danger',
            message: 'Akses Ditolak: Fitur ubah status vertikal massal hanya untuk Super Admin dan Admin Dinas.'
          };
        }
        return res.redirect('/absensi');
      }

      const { tanggal, bulan, tahun, status, keterangan } = req.body;
      if (!tanggal || !bulan || !tahun || !status) {
        return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
      }

      const b = parseInt(bulan);
      const t = parseInt(tahun);
      const tgl = parseInt(tanggal);

      const period = await prisma.attendancePeriod.upsert({
        where: { bulan_tahun: { bulan: b, tahun: t } },
        update: {},
        create: { bulan: b, tahun: t }
      });

      const activeEmployees = await prisma.employee.findMany({
        where: { aktif: true },
        select: { id: true }
      });

      if (status === 'EMPTY') {
        await prisma.attendanceDay.deleteMany({
          where: {
            periodId: period.id,
            tanggal: tgl
          }
        });
      } else {
        const updates = activeEmployees.map(emp => 
          prisma.attendanceDay.upsert({
            where: {
              employeeId_periodId_tanggal: {
                employeeId: emp.id,
                periodId: period.id,
                tanggal: tgl
              }
            },
            update: {
              status,
              keterangan: keterangan || null
            },
            create: {
              employeeId: emp.id,
              periodId: period.id,
              tanggal: tgl,
              status,
              keterangan: keterangan || null
            }
          })
        );

        await prisma.$transaction(updates);
      }

      invalidateDashboardStatsCache();
      const redirectUrl = buildAbsensiRedirectUrl(req, b, t);

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: status === 'EMPTY'
            ? `Presensi tanggal ${tgl} untuk seluruh pegawai (${activeEmployees.length} orang) berhasil dikosongkan.`
            : `Presensi tanggal ${tgl} untuk seluruh pegawai (${activeEmployees.length} orang) berhasil diubah menjadi ${status === 'LIBUR' ? 'Libur (L)' : status}.`
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }

      res.redirect(redirectUrl);
    } catch (error: any) {
      console.error('Error in absensiController.bulkDateUpdate:', error);
      const redirectUrl = buildAbsensiRedirectUrl(req);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: 'Gagal memperbarui status presensi massal: ' + (error.message || 'Terjadi kesalahan sistem')
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }
      res.redirect(redirectUrl);
    }
  },

  submitKlarifikasi: async (req: Request, res: Response) => {
    try {
      let { employeeId, tanggalAbsen, tanggalMulai, tanggalSelesai, isRentang, statusAwal, statusPengganti, alasan } = req.body;
      let file = req.file;
      const isAjax = req.xhr || req.headers.accept?.includes('application/json') || req.headers['x-requested-with'] === 'XMLHttpRequest';

      if (isRentang === 'true' || isRentang === true) {
        if (tanggalMulai && tanggalSelesai) {
          tanggalAbsen = `${tanggalMulai} s/d ${tanggalSelesai}`;
        }
      }

      if (!employeeId || !tanggalAbsen || !alasan) {
        const msg = 'Silakan lengkapi tanggal dan alasan klarifikasi.';
        if (isAjax) {
          return res.status(400).json({ success: false, message: msg });
        }
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: msg
          };
          return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
        }
        return res.redirect(buildAbsensiRedirectUrl(req));
      }

      // Validasi izin klarifikasi untuk status NL dan PC
      const cms = await prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } });
      const normStatusAwal = String(statusAwal || 'TK').trim().toUpperCase();

      const getDayNum = (str: string) => {
        const parts = str.trim().split('-');
        if (parts.length === 3) return parseInt(parts[2]);
        return null;
      };
      const getMonthNum = (str: string) => {
        const parts = str.trim().split('-');
        if (parts.length >= 2) return parseInt(parts[1]);
        return null;
      };

      const dayNum = getDayNum(tanggalAbsen);
      const monthNum = getMonthNum(tanggalAbsen);

      // Load per-month klarifikasi policies
      let allPolicies: Record<string, any> = {};
      try {
        allPolicies = JSON.parse((cms as any)?.klarifikasiPolicies || '{}');
      } catch { allPolicies = {}; }

      // Get the policy for the month being submitted, fallback to legacy fields if no policy exists
      const getMonthPolicy = (month: number | null) => {
        if (!month) return null;
        const policy = allPolicies[String(month)];
        if (policy) return policy;
        // Fallback to legacy single-month fields if this is the legacy active month
        const legacyMonth = (cms as any)?.klarifikasiMonth || cms?.selectedMonth || 7;
        if (month === legacyMonth) {
          return {
            praRekapEnabled: (cms as any)?.klarifikasiPraRekapEnabled || false,
            praRekapDates: (cms as any)?.klarifikasiPraRekapDates || 'ALL',
            nlEnabled: cms?.klarifikasiNlEnabled || false,
            nlDates: cms?.klarifikasiNlDates || 'ALL',
            pcEnabled: cms?.klarifikasiPcEnabled || false,
            pcDates: cms?.klarifikasiPcDates || 'ALL'
          };
        }
        return null; // No policy for this month
      };

      const monthPolicy = getMonthPolicy(monthNum);

      const isDatePermitted = (datesSetting: string, day: number | null) => {
        if (!day) return true;
        if (!datesSetting || datesSetting === 'ALL') return true;
        const arr = datesSetting.split(',').map(s => parseInt(s.trim())).filter(Boolean);
        return arr.includes(day);
      };

      const sessionUser = (req as any).session?.user;
      const isAdmin = !!sessionUser && (
        sessionUser.role === 'SUPER_ADMIN' ||
        sessionUser.role === 'ADMIN_KORWIL' ||
        sessionUser.role === 'ADMIN_DINAS'
      );

      const activeDefaultMonth = cms?.selectedMonth || 7;
      const isPolicyOpenForMonth = !!(monthPolicy && (monthPolicy.praRekapEnabled || monthPolicy.nlEnabled || monthPolicy.pcEnabled));
      const isPeriodOpen = (monthNum === activeDefaultMonth) || isPolicyOpenForMonth;

      if (!isAdmin && !isPeriodOpen) {
        const msg = `Pengajuan klarifikasi presensi untuk Bulan ${monthNum || ''} sedang ditutup oleh Admin.`;
        if (isAjax) {
          return res.status(400).json({ success: false, message: msg });
        }
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'warning',
            message: msg
          };
          return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
        }
        return res.redirect(buildAbsensiRedirectUrl(req));
      }

      if (!isAdmin && normStatusAwal === 'EMPTY') {
        if (!monthPolicy?.praRekapEnabled || !isDatePermitted(monthPolicy?.praRekapDates || 'ALL', dayNum)) {
          const msg = 'Pengajuan klarifikasi untuk status Pra-Rekap (Hari Kosong) pada bulan / tanggal tersebut sedang ditutup oleh Admin.';
          if (isAjax) {
            return res.status(400).json({ success: false, message: msg });
          }
          if ((req as any).session) {
            (req as any).session.toast = {
              type: 'warning',
              message: msg
            };
            return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
          }
          return res.redirect(buildAbsensiRedirectUrl(req));
        }
      } else if (!isAdmin && (normStatusAwal === 'HADIR' || normStatusAwal === 'NL')) {
        if (!monthPolicy?.nlEnabled || !isDatePermitted(monthPolicy?.nlDates || 'ALL', dayNum)) {
          const msg = 'Pengajuan klarifikasi untuk status Hadir Normal (NL) pada bulan / tanggal tersebut sedang ditutup oleh Admin.';
          if (isAjax) {
            return res.status(400).json({ success: false, message: msg });
          }
          if ((req as any).session) {
            (req as any).session.toast = {
              type: 'warning',
              message: msg
            };
            return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
          }
          return res.redirect(buildAbsensiRedirectUrl(req));
        }
      } else if (!isAdmin && (normStatusAwal === 'PC' || normStatusAwal === 'TL')) {
        if (!monthPolicy?.pcEnabled || !isDatePermitted(monthPolicy?.pcDates || 'ALL', dayNum)) {
          const msg = 'Pengajuan klarifikasi untuk status Terlambat (TL) & Pulang Cepat (PC) pada bulan / tanggal tersebut sedang ditutup oleh Admin.';
          if (isAjax) {
            return res.status(400).json({ success: false, message: msg });
          }
          if ((req as any).session) {
            (req as any).session.toast = {
              type: 'warning',
              message: msg
            };
            return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
          }
          return res.redirect(buildAbsensiRedirectUrl(req));
        }
      }

      // Pembatasan publik: status absen TK, PC, TL, Pra-rekap (EMPTY), dan Hadir Normal (NL) dapat diajukan klarifikasi ke status HADIR, DL, ST, CT
      if (!isAdmin) {
        const allowedTargets = ['HADIR', 'DL', 'ST', 'CT'];
        if (!allowedTargets.includes(statusPengganti)) {
          const msg = 'Pengajuan klarifikasi hanya diperbolehkan ke status Hadir Normal (HADIR), Dinas Luar (DL), Sakit (ST), atau Cuti (CT).';
          if (isAjax) {
            return res.status(400).json({ success: false, message: msg });
          }
          if ((req as any).session) {
            (req as any).session.toast = {
              type: 'warning',
              message: msg
            };
            return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
          }
          return res.redirect(buildAbsensiRedirectUrl(req));
        }
      }

      if (!file) {
        const msg = 'Wajib mengunggah berkas bukti klarifikasi (PDF, JPG/PNG, atau dokumen Office)!';
        if (isAjax) {
          return res.status(400).json({ success: false, message: msg });
        }
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: msg
          };
          return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
        }
        return res.redirect(buildAbsensiRedirectUrl(req));
      }

      try {
        file = await convertMulterFileToPdf(file);
      } catch (convErr: any) {
        const msg = convErr?.message || 'Gagal mengonversi berkas ke PDF. Pastikan format file valid.';
        if (isAjax) {
          return res.status(400).json({ success: false, message: msg });
        }
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: msg
          };
          return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
        }
        return res.redirect(buildAbsensiRedirectUrl(req));
      }

      if (file.size > 1 * 1024 * 1024) {
        const msg = 'Ukuran berkas bukti klarifikasi melebihi batas maksimal 1MB!';
        if (isAjax) {
          return res.status(400).json({ success: false, message: msg });
        }
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'error',
            message: msg
          };
          return (req as any).session.save(() => res.redirect(buildAbsensiRedirectUrl(req)));
        }
        return res.redirect(buildAbsensiRedirectUrl(req));
      }

      let fileUrl = '';
      let fileName = file.originalname || 'Surat_Keterangan.pdf';

      // Fetch employee name for auto-naming
      const employee = await prisma.employee.findUnique({
        where: { id: employeeId },
        select: { nama: true }
      });

      const { uploadToStorage, generateKlarifikasiFilename } = await import('../lib/supabase');
      const ext = file.originalname.includes('.')
        ? '.' + file.originalname.split('.').pop()!.toLowerCase()
        : '.pdf';
      const autoName = generateKlarifikasiFilename(
        employee?.nama || 'Pegawai',
        tanggalAbsen,
        statusPengganti,
        undefined,
        ext
      );
      // Folder: klarifikasi/2026
      const year = new Date().getFullYear().toString();
      const result = await uploadToStorage('klarifikasi', file.buffer, file.mimetype, year, autoName);

      if (result) {
        fileUrl = result.url;
        fileName = autoName;
      } else {
        // Fallback to Base64
        console.warn('[Upload] Supabase upload failed, falling back to Base64 for klarifikasi');
        fileUrl = `data:${file.mimetype || 'application/pdf'};base64,${file.buffer.toString('base64')}`;
        fileName = file.originalname;
      }

      // Timpa dan bersihkan klarifikasi REJECTED lama yang beririsan dengan pengajuan baru ini agar status ditolak lama tertimpa seutuhnya di DB
      try {
        const newRange = parseDateRange(tanggalAbsen);

        const oldRejectedList = await prisma.clarification.findMany({
          where: {
            employeeId,
            statusVerifikasi: 'REJECTED'
          }
        });

        const toDeleteIds: string[] = [];
        const toDeleteFiles: string[] = [];

        for (const old of oldRejectedList) {
          const oldRange = parseDateRange(old.tanggalAbsen);
          if (oldRange.start <= newRange.end && oldRange.end >= newRange.start) {
            toDeleteIds.push(old.id);
            if (old.fileUrl) toDeleteFiles.push(old.fileUrl);
          }
        }

        if (toDeleteIds.length > 0) {
          await prisma.clarification.deleteMany({
            where: { id: { in: toDeleteIds } }
          });
          const { deleteFileFromStorage } = await import('../lib/supabase');
          for (const fUrl of toDeleteFiles) {
            try {
              await deleteFileFromStorage(fUrl);
            } catch (err) {
              console.warn('[Cleanup] Failed to delete old rejected file:', err);
            }
          }
        }
      } catch (cleanupErr) {
        console.warn('[Cleanup] Error removing old rejected clarifications:', cleanupErr);
      }

      await prisma.clarification.create({
        data: {
          employeeId,
          tanggalAbsen,
          statusAwal: statusAwal || 'TK',
          statusPengganti: statusPengganti || 'DL',
          alasan,
          fileUrl,
          fileName,
          statusVerifikasi: 'PENDING'
        }
      });

      const redirectUrl = buildAbsensiRedirectUrl(req);
      const successMsg = 'Permohonan klarifikasi berhasil diajukan dan sedang menunggu review admin.';
      if (isAjax) {
        if ((req as any).session) {
          (req as any).session.toast = {
            type: 'success',
            message: successMsg
          };
          return (req as any).session.save(() => res.json({ success: true, message: successMsg }));
        }
        return res.json({ success: true, message: successMsg });
      }

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: successMsg
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }

      res.redirect(redirectUrl);
    } catch (error: any) {
      console.error('Error in submitKlarifikasi:', error);
      const errMsg = 'Gagal mengajukan klarifikasi. Silakan coba kembali.';
      const isAjax = req.xhr || req.headers.accept?.includes('application/json') || req.headers['x-requested-with'] === 'XMLHttpRequest';
      if (isAjax) {
        return res.status(500).json({ success: false, message: errMsg });
      }
      const redirectUrl = buildAbsensiRedirectUrl(req);
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'danger',
          message: errMsg
        };
        return (req as any).session.save(() => res.redirect(redirectUrl));
      }
      res.redirect(redirectUrl);
    }
  },

  exportExcel: async (req: Request, res: Response) => {
    try {
      const sessionUser = (req as any).session?.user || null;
      const isAdmin = isAdminSession(sessionUser);
      const absensiPublicMode: string = res.locals.absensiPublicMode || 'PER_PEGAWAI';
      const verifiedSchool = getVerifiedSchool(req);

      if (!isAdmin && !(absensiPublicMode === 'PER_SEKOLAH' && verifiedSchool)) {
        return res.status(403).send('Akses ditolak.');
      }

      const cms = await prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } });
      const activeDefaultMonth = cms?.selectedMonth || 7;
      const activeDefaultYear = cms?.selectedYear || 2026;

      const bulan = parseInt(req.query.bulan as string) || activeDefaultMonth;
      const tahun = parseInt(req.query.tahun as string) || activeDefaultYear;
      const selectedUnit = !isAdmin && verifiedSchool ? verifiedSchool.unitId : ((req.query.unit as string) || 'unit-all');
      const search = ((req.query.search as string) || '').trim();
      const statusFilter = ((req.query.statusFilter as string) || 'all').trim();

      const whereEmp: any = { aktif: true };
      if (selectedUnit && selectedUnit !== 'unit-all') {
        whereEmp.unitId = selectedUnit;
      }
      if (search) {
        whereEmp.OR = [
          { nama: { contains: search, mode: 'insensitive' } },
          { nip: { contains: search } }
        ];
      }

      const [allUnits, period] = await Promise.all([
        prisma.unit.findMany({ orderBy: { namaUnit: 'asc' } }),
        prisma.attendancePeriod.findUnique({
          where: { bulan_tahun: { bulan, tahun } },
          include: { attendanceDays: true }
        })
      ]);

      const selectedStatuses = parseStatusFilter(req.query.statusFilter || req.query['statusFilter[]'] || req.query.status);

      if (selectedStatuses.length > 0) {
        if (period) {
          const matchingEmpDays = await prisma.attendanceDay.findMany({
            where: {
              periodId: period.id,
              status: { in: selectedStatuses }
            },
            distinct: ['employeeId'],
            select: { employeeId: true }
          });
          const matchingEmpIds = matchingEmpDays.map(d => d.employeeId);
          whereEmp.id = { in: matchingEmpIds };
        } else {
          whereEmp.id = { in: [] };
        }
      }

      const employees = await prisma.employee.findMany({
        where: whereEmp,
        include: { unit: true },
        orderBy: [
          { unit: { namaUnit: 'asc' } },
          { nama: 'asc' }
        ]
      });

      const daysInMonth = new Date(tahun, bulan, 0).getDate();

      const attendanceByEmp = new Map<string, Map<number, any>>();
      if (period) {
        for (const d of period.attendanceDays) {
          let m = attendanceByEmp.get(d.employeeId);
          if (!m) {
            m = new Map();
            attendanceByEmp.set(d.employeeId, m);
          }
          m.set(d.tanggal, d);
        }
      }

      const holidaysMap = holidayService.getHolidaysForMonth(tahun, bulan);
      const daysMeta: { day: number; isWeekend: boolean; nationalHoliday: any }[] = [];
      for (let day = 1; day <= daysInMonth; day++) {
        const date = new Date(tahun, bulan - 1, day);
        const dayOfWeek = date.getDay();
        daysMeta.push({
          day,
          isWeekend: dayOfWeek === 0, // Hanya hari Minggu
          nationalHoliday: holidaysMap.get(day) || null
        });
      }

      const rows = employees.map((emp, index) => {
        const empDaysMap = attendanceByEmp.get(emp.id);

        let hadirCount = 0;
        let tkCount = 0;
        let dlCount = 0;
        let tlCount = 0;
        let pcCount = 0;
        let stCount = 0;
        let ctCount = 0;
        let llCount = 0;
        let totalEfektif = 0;

        const rowObj: Record<string, any> = {
          'No': index + 1,
          'NIP': String(emp.nip),
          'Nama Pegawai': emp.nama,
          'Unit Kerja / Sekolah': emp.unit?.namaUnit || '-',
          'Jabatan': emp.jabatan || '-',
          'Status Kepegawaian': emp.statusKepegawaian || '-'
        };

        for (const meta of daysMeta) {
          const day = meta.day;
          let status = 'EMPTY';
          const isHolidayOrWeekend = meta.isWeekend || meta.nationalHoliday !== null;

          if (empDaysMap && empDaysMap.has(day)) {
            const existing = empDaysMap.get(day);
            if (isHolidayOrWeekend && existing.keterangan?.startsWith('Klarifikasi Disetujui')) {
              status = 'LIBUR';
            } else {
              status = existing.status;
            }
          } else if (meta.nationalHoliday || meta.isWeekend) {
            status = 'LIBUR';
          } else {
            status = 'EMPTY';
          }
          if (!isHolidayOrWeekend && status !== 'EMPTY' && status !== 'LIBUR') {
            if (status === 'LL') {
              llCount++;
            } else {
              totalEfektif++;
              if (status === 'HADIR') hadirCount++;
              else if (status === 'TK') tkCount++;
              else if (status === 'DL' || status === 'DL_KUNING') dlCount++;
              else if (status === 'TL') tlCount++;
              else if (status === 'PC') pcCount++;
              else if (status === 'ST') stCount++;
              else if (status === 'CT') ctCount++;
            }
          }

          let displayCode = '-';
          if (status === 'HADIR') displayCode = 'H';
          else if (status === 'TK') displayCode = 'TK';
          else if (status === 'DL' || status === 'DL_KUNING') displayCode = 'DL';
          else if (status === 'TL') displayCode = 'TL';
          else if (status === 'PC') displayCode = 'PC';
          else if (status === 'ST') displayCode = 'S';
          else if (status === 'CT') displayCode = 'C';
          else if (status === 'LL') displayCode = 'LL';
          else if (status === 'LIBUR') displayCode = meta.nationalHoliday ? 'LN' : 'L';

          rowObj[`Tgl ${day}`] = displayCode;
        }

        const totalPresent = hadirCount + dlCount + tlCount + pcCount + stCount + ctCount;
        const persentase = totalEfektif > 0 ? Math.round((totalPresent / totalEfektif) * 100) : 0;

        rowObj['H (Hadir)'] = hadirCount;
        rowObj['TK (Tanpa Keterangan)'] = tkCount;
        rowObj['DL (Dinas Luar)'] = dlCount;
        rowObj['TL (Terlambat)'] = tlCount;
        rowObj['PC (Pulang Cepat)'] = pcCount;
        rowObj['S (Sakit)'] = stCount;
        rowObj['C (Cuti)'] = ctCount;
        rowObj['LL (Libur Lainnya)'] = llCount;
        rowObj['Efektif'] = totalEfektif;
        rowObj['Persentase (%)'] = `${persentase}%`;

        return rowObj;
      });

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{
        'No': 1,
        'NIP': '-',
        'Nama Pegawai': 'Tidak ada data pegawai',
        'Unit Kerja / Sekolah': '-',
        'Jabatan': '-',
        'Status Kepegawaian': '-'
      }]);

      const colWidths: any[] = [
        { wch: 5 },  // No
        { wch: 22 }, // NIP
        { wch: 32 }, // Nama Pegawai
        { wch: 28 }, // Unit Kerja
        { wch: 20 }, // Jabatan
        { wch: 18 }, // Status Kepegawaian
      ];
      for (let day = 1; day <= daysInMonth; day++) {
        colWidths.push({ wch: 4.5 });
      }
      colWidths.push(
        { wch: 9 },  // H
        { wch: 9 },  // TK
        { wch: 9 },  // DL
        { wch: 9 },  // TL
        { wch: 9 },  // PC
        { wch: 9 },  // S
        { wch: 9 },  // C
        { wch: 9 },  // Efektif
        { wch: 14 }  // Persentase (%)
      );
      ws['!cols'] = colWidths;

      const bulanLabel = BULAN_NAMES[bulan] || `Bulan_${bulan}`;
      XLSX.utils.book_append_sheet(wb, ws, `Rekap Absensi ${bulanLabel}`);

      const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' });
      const kecSlugSafe = getCurrentTenantSlug().replace(/-/g, '_');
      const filename = `Rekap_Absensi_Korwil_${kecSlugSafe}_${bulanLabel}_${tahun}.xlsx`;

      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      return res.send(buffer);
    } catch (error) {
      console.error('Error in exportExcel absensi:', error);
      return res.status(500).send('Gagal mengekspor data absensi ke Excel.');
    }
  },

  exportPdf: async (req: Request, res: Response) => {
    try {
      const sessionUser = (req as any).session?.user || null;
      const isAdmin = isAdminSession(sessionUser);
      const absensiPublicMode: string = res.locals.absensiPublicMode || 'PER_PEGAWAI';
      const verifiedSchool = getVerifiedSchool(req);

      if (!isAdmin && !(absensiPublicMode === 'PER_SEKOLAH' && verifiedSchool)) {
        return res.status(403).send('Akses ditolak.');
      }

      const cms = await prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } });
      const activeDefaultMonth = cms?.selectedMonth || 7;
      const activeDefaultYear = cms?.selectedYear || 2026;

      const bulan = parseInt(req.query.bulan as string) || activeDefaultMonth;
      const tahun = parseInt(req.query.tahun as string) || activeDefaultYear;
      const selectedUnit = !isAdmin && verifiedSchool ? verifiedSchool.unitId : ((req.query.unit as string) || 'unit-all');
      const search = ((req.query.search as string) || '').trim();
      const statusFilter = ((req.query.statusFilter as string) || 'all').trim();

      const whereEmp: any = { aktif: true };
      if (selectedUnit && selectedUnit !== 'unit-all') {
        whereEmp.unitId = selectedUnit;
      }
      if (search) {
        whereEmp.OR = [
          { nama: { contains: search, mode: 'insensitive' } },
          { nip: { contains: search } }
        ];
      }

      const [allUnits, period] = await Promise.all([
        prisma.unit.findMany({ orderBy: { namaUnit: 'asc' } }),
        prisma.attendancePeriod.findUnique({
          where: { bulan_tahun: { bulan, tahun } },
          include: { attendanceDays: true }
        })
      ]);

      const selectedStatuses = parseStatusFilter(req.query.statusFilter || req.query['statusFilter[]'] || req.query.status);

      if (selectedStatuses.length > 0) {
        if (period) {
          const matchingEmpDays = await prisma.attendanceDay.findMany({
            where: {
              periodId: period.id,
              status: { in: selectedStatuses }
            },
            distinct: ['employeeId'],
            select: { employeeId: true }
          });
          const matchingEmpIds = matchingEmpDays.map(d => d.employeeId);
          whereEmp.id = { in: matchingEmpIds };
        } else {
          whereEmp.id = { in: [] };
        }
      }

      const employees = await prisma.employee.findMany({
        where: whereEmp,
        include: { unit: true },
        orderBy: [
          { unit: { namaUnit: 'asc' } },
          { nama: 'asc' }
        ]
      });

      const daysInMonth = new Date(tahun, bulan, 0).getDate();

      const attendanceByEmp = new Map<string, Map<number, any>>();
      if (period) {
        for (const d of period.attendanceDays) {
          let m = attendanceByEmp.get(d.employeeId);
          if (!m) {
            m = new Map();
            attendanceByEmp.set(d.employeeId, m);
          }
          m.set(d.tanggal, d);
        }
      }

      const holidaysMap = holidayService.getHolidaysForMonth(tahun, bulan);
      const daysMeta: { day: number; isWeekend: boolean; nationalHoliday: any }[] = [];
      for (let day = 1; day <= daysInMonth; day++) {
        const date = new Date(tahun, bulan - 1, day);
        const dayOfWeek = date.getDay();
        daysMeta.push({
          day,
          isWeekend: dayOfWeek === 0, // Hanya hari Minggu
          nationalHoliday: holidaysMap.get(day) || null
        });
      }

      const unitLabel = selectedUnit === 'unit-all' ? 'Semua Unit Kerja' :
        allUnits.find(u => u.id === selectedUnit)?.namaUnit || '-';

      const bulanLabel = BULAN_NAMES[bulan] || `Bulan ${bulan}`;
      const printedAt = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'short' });

      // Generate printable HTML
      const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<title>Rekap Absensi Pegawai - ${bulanLabel} ${tahun}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Arial', sans-serif; font-size: 9px; color: #0f172a; background: #fff; line-height: 1.25; }
  @page { size: A4 landscape; margin: 8mm 10mm; }
  
  .header { text-align: center; margin-bottom: 12px; border-bottom: 2.5px double #0f172a; padding-bottom: 8px; position: relative; }
  .header img { position: absolute; left: 10px; top: 0; width: 48px; height: auto; }
  .header h2 { font-size: 11px; font-weight: bold; letter-spacing: 0.5px; text-transform: uppercase; color: #334155; }
  .header h1 { font-size: 14px; font-weight: 800; letter-spacing: 0.8px; text-transform: uppercase; color: #0f172a; margin-top: 1px; }
  .header p { font-size: 9px; color: #475569; margin-top: 2px; }

  .meta-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: 9.5px; font-weight: 600; color: #334155; }
  .meta-bar .badge { display: inline-block; padding: 2px 8px; background: #e0e7ff; color: #3730a3; border-radius: 4px; font-size: 9px; }

  table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-bottom: 10px; font-size: 8px; }
  th, td { border: 1px solid #cbd5e1; padding: 3.5px 2px; text-align: center; vertical-align: middle; }
  th { background-color: #f1f5f9; font-weight: bold; color: #1e293b; }
  .th-emp { text-align: left; padding-left: 5px; }
  .td-emp { text-align: left; padding-left: 5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .bg-weekend { background-color: #f1f5f9; color: #94a3b8; }
  .bg-holiday { background-color: #fee2e2; color: #dc2626; font-weight: bold; }
  .code-H { background-color: #dcfce7; color: #15803d; font-weight: bold; }
  .code-TK { background-color: #fee2e2; color: #b91c1c; font-weight: 800; }
  .code-DL { background-color: #dbeafe; color: #1d4ed8; font-weight: bold; }
  .code-TL { background-color: #ffedd5; color: #c2410c; font-weight: bold; }
  .code-PC { background-color: #fef3c7; color: #b45309; font-weight: bold; }
  .code-S { background-color: #f3e8ff; color: #7e22ce; font-weight: bold; }
  .code-C { background-color: #fae8ff; color: #86198f; font-weight: bold; }
  .code-LL { background-color: #ccfbf1; color: #0f766e; font-weight: bold; }

  .legend-box { display: flex; flex-wrap: wrap; gap: 8px; font-size: 8.5px; margin-top: 6px; padding: 6px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; }
  .legend-item { display: flex; align-items: center; gap: 4px; }
  .legend-color { width: 12px; height: 12px; border-radius: 2px; display: inline-flex; align-items: center; justify-content: center; font-size: 7.5px; font-weight: bold; }

  .footer-signatures { display: flex; justify-content: flex-end; margin-top: 15px; page-break-inside: avoid; }
  .sig-block { width: 220px; text-align: center; font-size: 9.5px; }
  .sig-space { height: 45px; }

  .action-bar { margin-bottom: 12px; padding: 8px 12px; background: #312e81; color: #fff; display: flex; justify-content: space-between; align-items: center; border-radius: 6px; }
  .btn-print { background: #4f46e5; color: white; border: none; padding: 6px 14px; border-radius: 4px; font-weight: bold; font-size: 11px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
  .btn-print:hover { background: #4338ca; }
  .btn-back { color: #c7d2fe; text-decoration: none; font-size: 10px; font-weight: 600; }
  .btn-back:hover { color: #fff; text-decoration: underline; }

  @media print {
    .no-print { display: none !important; }
    body { font-size: 8px; }
    th, td { padding: 2.5px 1.5px; }
  }
</style>
</head>
<body>

<div class="action-bar no-print">
  <div>
    <strong>Pratinjau Cetak Rekap Absensi</strong> &bull; Silakan gunakan opsi cetak atau Simpan sebagai PDF (A4 Landscape).
  </div>
  <div style="display: flex; gap: 10px; align-items: center;">
    <a href="/absensi?bulan=${bulan}&tahun=${tahun}&unit=${selectedUnit}" class="btn-back">&larr; Kembali ke SIMPEG</a>
    <button onclick="window.print()" class="btn-print">
      <span>&#128438; Cetak / Simpan PDF</span>
    </button>
  </div>
</div>

<div class="header">
  <img src="/img/logo-emblem.png" alt="Logo">
  <h2>Pemerintah Kabupaten Bekasi &bull; Dinas Pendidikan</h2>
  <h1>Koordinator Wilayah Bidang Pendidikan Kecamatan ${getKecamatanName()}</h1>
  <p>Sistem Informasi Manajemen Presensi & Kinerja Pegawai (SIMPEG) &bull; Dokumen Rekapitulasi Presensi</p>
</div>

<div class="meta-bar">
  <div>
    <strong>Periode:</strong> ${bulanLabel} ${tahun} &bull; 
    <strong>Unit Kerja:</strong> ${unitLabel}
    ${search ? ` &bull; <strong>Pencarian:</strong> "${search}"` : ''}
  </div>
  <div>
    <span class="badge">Total Pegawai: ${employees.length} Orang</span> &bull; 
    <span>Dicetak: ${printedAt} WIB</span>
  </div>
</div>

<table>
  <thead>
    <tr>
      <th style="width: 22px;">No</th>
      <th style="width: 95px;">NIP</th>
      <th style="width: 140px;" class="th-emp">Nama Pegawai</th>
      <th style="width: 110px;" class="th-emp">Unit Kerja</th>
      ${daysMeta.map(m => {
        const bg = m.nationalHoliday ? 'bg-holiday' : (m.isWeekend ? 'bg-weekend' : '');
        return `<th style="width: 17px;" class="${bg}">${m.day}</th>`;
      }).join('')}
      <th style="width: 20px;" title="Hadir">H</th>
      <th style="width: 20px;" title="Tanpa Keterangan">TK</th>
      <th style="width: 20px;" title="Dinas Luar">DL</th>
      <th style="width: 20px;" title="Terlambat">TL</th>
      <th style="width: 20px;" title="Pulang Cepat">PC</th>
      <th style="width: 20px;" title="Sakit">S</th>
      <th style="width: 20px;" title="Cuti">C</th>
      <th style="width: 26px;" title="Persentase">%</th>
    </tr>
  </thead>
  <tbody>
    ${employees.length === 0 ? `<tr><td colspan="${daysInMonth + 12}" style="padding: 20px; text-align: center; color: #94a3b8;">Tidak ada data pegawai untuk kriteria filter ini.</td></tr>` : ''}
    ${employees.map((emp, index) => {
      const empDaysMap = attendanceByEmp.get(emp.id);

      let hadirCount = 0;
      let tkCount = 0;
      let dlCount = 0;
      let tlCount = 0;
      let pcCount = 0;
      let stCount = 0;
      let ctCount = 0;
      let llCount = 0;
      let totalEfektif = 0;
      const dayCells = daysMeta.map(meta => {
        const day = meta.day;
        let status = 'EMPTY';
        const isHolidayOrWeekend = meta.isWeekend || meta.nationalHoliday !== null;

        if (empDaysMap && empDaysMap.has(day)) {
          const existing = empDaysMap.get(day);
          if (isHolidayOrWeekend && existing.keterangan?.startsWith('Klarifikasi Disetujui')) {
            status = 'LIBUR';
          } else {
            status = existing.status;
          }
        } else if (meta.nationalHoliday || meta.isWeekend) {
          status = 'LIBUR';
        }
        if (!isHolidayOrWeekend && status !== 'EMPTY' && status !== 'LIBUR') {
          if (status === 'LL') {
            llCount++;
          } else {
            totalEfektif++;
            if (status === 'HADIR') hadirCount++;
            else if (status === 'TK') tkCount++;
            else if (status === 'DL' || status === 'DL_KUNING') dlCount++;
            else if (status === 'TL') tlCount++;
            else if (status === 'PC') pcCount++;
            else if (status === 'ST') stCount++;
            else if (status === 'CT') ctCount++;
          }
        }

        let displayCode = '';
        let cellClass = '';
        if (status === 'HADIR') { displayCode = 'H'; cellClass = 'code-H'; }
        else if (status === 'TK') { displayCode = 'TK'; cellClass = 'code-TK'; }
        else if (status === 'DL' || status === 'DL_KUNING') { displayCode = 'DL'; cellClass = 'code-DL'; }
        else if (status === 'TL') { displayCode = 'TL'; cellClass = 'code-TL'; }
        else if (status === 'PC') { displayCode = 'PC'; cellClass = 'code-PC'; }
        else if (status === 'ST') { displayCode = 'S'; cellClass = 'code-S'; }
        else if (status === 'CT') { displayCode = 'C'; cellClass = 'code-C'; }
        else if (status === 'LL') { displayCode = 'LL'; cellClass = 'code-LL'; }
        else if (status === 'LIBUR') {
          displayCode = meta.nationalHoliday ? 'LN' : 'L';
          cellClass = meta.nationalHoliday ? 'bg-holiday' : 'bg-weekend';
        }

        return `<td class="${cellClass}">${displayCode}</td>`;
      }).join('');

      const totalPresent = hadirCount + dlCount + tlCount + pcCount + stCount + ctCount;
      const persentase = totalEfektif > 0 ? Math.round((totalPresent / totalEfektif) * 100) : 0;

      return `<tr>
        <td>${index + 1}</td>
        <td style="font-family: monospace; font-size: 8px;">${emp.nip}</td>
        <td class="td-emp" title="${emp.nama}"><strong>${emp.nama}</strong></td>
        <td class="td-emp" title="${emp.unit?.namaUnit || '-'}">${emp.unit?.namaUnit || '-'}</td>
        ${dayCells}
        <td style="font-weight: bold; color: #15803d;">${hadirCount}</td>
        <td style="font-weight: bold; color: #b91c1c;">${tkCount}</td>
        <td>${dlCount}</td>
        <td>${tlCount}</td>
        <td>${pcCount}</td>
        <td>${stCount}</td>
        <td>${ctCount}</td>
        <td style="font-weight: 800; background: #f8fafc;">${persentase}%</td>
      </tr>`;
    }).join('')}
  </tbody>
</table>

<div class="legend-box">
  <div class="legend-item"><span class="legend-color code-H">H</span> Hadir</div>
  <div class="legend-item"><span class="legend-color code-TK">TK</span> Tanpa Keterangan</div>
  <div class="legend-item"><span class="legend-color code-DL">DL</span> Dinas Luar</div>
  <div class="legend-item"><span class="legend-color code-TL">TL</span> Terlambat</div>
  <div class="legend-item"><span class="legend-color code-PC">PC</span> Pulang Cepat</div>
  <div class="legend-item"><span class="legend-color code-S">S</span> Sakit</div>
  <div class="legend-item"><span class="legend-color code-C">C</span> Cuti</div>
  <div class="legend-item"><span class="legend-color code-LL">LL</span> Libur Lainnya</div>
  <div class="legend-item"><span class="legend-color bg-weekend">L</span> Akhir Pekan</div>
  <div class="legend-item"><span class="legend-color bg-holiday">LN</span> Libur Nasional</div>
</div>

<div class="footer-signatures">
  <div class="sig-block">
    <p>${getKecamatanName()}, ${new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' })}</p>
    <p style="margin-top: 2px;">Koordinator Wilayah Bidang Pendidikan<br>Kecamatan ${getKecamatanName()}</p>
    <div class="sig-space"></div>
    <p style="font-weight: bold; text-decoration: underline;">( ..................................................... )</p>
    <p style="font-size: 8.5px; color: #64748b; margin-top: 1px;">NIP. .................................................</p>
  </div>
</div>

<script>
  window.addEventListener('load', () => {
    // Optional auto-print trigger after small render delay
    setTimeout(() => {
      // window.print();
    }, 400);
  });
</script>

</body>
</html>`;

      return res.send(html);
    } catch (error) {
      console.error('Error in exportPdf absensi:', error);
      return res.status(500).send('Gagal membuat dokumen cetak/PDF rekap absensi.');
    }
  }
};

