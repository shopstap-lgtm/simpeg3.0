import prisma from '../lib/prisma';

export interface DashboardStats {
  totalPegawai: number;
  persenKehadiran: number;
  hadirHariIni: number;
  dlHariIni: number;
  dlKuningHariIni: number;
  terlambatHariIni: number;
  sakitCutiHariIni: number;
  tkHariIni: number;
  statusBreakdown: {
    status: string;
    label: string;
    count: number;
    persen: number;
    color: string;
    bgClass: string;
  }[];
  unitStats: {
    unitId: string;
    namaUnit: string;
    totalPegawai: number;
    persenKehadiran: number;
  }[];
}

const statsCache = new Map<string, { data: DashboardStats; expiresAt: number }>();
const STATS_CACHE_TTL_MS = 30 * 1000; // 30 detik

export function invalidateDashboardStatsCache(): void {
  statsCache.clear();
}

export async function getDashboardStatsFromDB(unitId?: string, bulan: number = 7, tahun: number = 2026): Promise<DashboardStats> {
  const todayDay = new Date().getDate();
  const cacheKey = `${unitId || 'unit-all'}:${bulan}:${tahun}:${todayDay}`;
  const now = Date.now();
  const cached = statsCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  const whereEmp: any = { aktif: true };
  if (unitId && unitId !== 'unit-all') {
    whereEmp.unitId = unitId;
  }

  // Jalankan agregasi status kepegawaian & pencarian periode absensi secara paralel (tanpa menarik ribuan baris mentah)
  const [empGroups, period] = await Promise.all([
    prisma.employee.groupBy({
      by: ['statusKepegawaian'],
      where: whereEmp,
      _count: { _all: true }
    }),
    prisma.attendancePeriod.findUnique({
      where: { bulan_tahun: { bulan, tahun } },
      select: { id: true }
    })
  ]);

  const counts: Record<string, number> = {
    PNS: 0,
    PPPK: 0,
    PPPK_PW: 0,
    OUTSOURCING: 0
  };

  let totalPegawai = 0;
  for (const row of empGroups) {
    const c = row._count._all;
    totalPegawai += c;
    if (counts[row.statusKepegawaian] !== undefined) {
      counts[row.statusKepegawaian] += c;
    }
  }

  const statusBreakdown = [
    {
      status: 'PNS',
      label: 'Pegawai Negeri Sipil (PNS)',
      count: counts.PNS,
      persen: totalPegawai > 0 ? Math.round((counts.PNS / totalPegawai) * 100) : 0,
      color: '#3b82f6',
      bgClass: 'bg-blue-500'
    },
    {
      status: 'PPPK',
      label: 'PPPK Penuh Waktu',
      count: counts.PPPK,
      persen: totalPegawai > 0 ? Math.round((counts.PPPK / totalPegawai) * 100) : 0,
      color: '#10b981',
      bgClass: 'bg-emerald-500'
    },
    {
      status: 'PPPK_PW',
      label: 'PPPK Paruh Waktu (PW)',
      count: counts.PPPK_PW,
      persen: totalPegawai > 0 ? Math.round((counts.PPPK_PW / totalPegawai) * 100) : 0,
      color: '#f59e0b',
      bgClass: 'bg-amber-500'
    },
    {
      status: 'OUTSOURCING',
      label: 'Tenaga Alih Daya / OS',
      count: counts.OUTSOURCING,
      persen: totalPegawai > 0 ? Math.round((counts.OUTSOURCING / totalPegawai) * 100) : 0,
      color: '#8b5cf6',
      bgClass: 'bg-purple-500'
    }
  ];

  let hadirHariIni = 0;
  let dlHariIni = 0;
  let dlKuningHariIni = 0;
  let terlambatHariIni = 0;
  let sakitCutiHariIni = 0;
  let tkHariIni = 0;
  let avgKehadiran = 0;

  if (period && totalPegawai > 0) {
    const baseDayWhere: any = {
      periodId: period.id,
      employee: whereEmp
    };

    const [todayGroups, monthGroups] = await Promise.all([
      prisma.attendanceDay.groupBy({
        by: ['status'],
        where: { ...baseDayWhere, tanggal: todayDay },
        _count: { _all: true }
      }),
      prisma.attendanceDay.groupBy({
        by: ['status'],
        where: baseDayWhere,
        _count: { _all: true }
      })
    ]);

    for (const row of todayGroups) {
      const c = row._count._all;
      if (row.status === 'HADIR') hadirHariIni += c;
      else if (row.status === 'DL') dlHariIni += c;
      else if (row.status === 'DL_KUNING') dlKuningHariIni += c;
      else if (row.status === 'TL' || row.status === 'PC') terlambatHariIni += c;
      else if (row.status === 'ST' || row.status === 'CT') sakitCutiHariIni += c;
      else if (row.status === 'TK') tkHariIni += c;
    }

    let effectiveCount = 0;
    let presentCount = 0;
    for (const row of monthGroups) {
      if (row.status !== 'LIBUR' && row.status !== 'EMPTY') {
        effectiveCount += row._count._all;
        if (row.status !== 'TK') {
          presentCount += row._count._all;
        }
      }
    }

    if (effectiveCount > 0) {
      avgKehadiran = Math.round((presentCount / effectiveCount) * 100);
    }
  }

  const result: DashboardStats = {
    totalPegawai,
    persenKehadiran: avgKehadiran,
    hadirHariIni,
    dlHariIni,
    dlKuningHariIni,
    terlambatHariIni,
    sakitCutiHariIni,
    tkHariIni,
    statusBreakdown,
    unitStats: []
  };

  statsCache.set(cacheKey, {
    data: result,
    expiresAt: now + STATS_CACHE_TTL_MS
  });

  return result;
}
