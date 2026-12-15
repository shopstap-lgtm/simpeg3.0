import * as XLSX from 'xlsx';
import prisma from '../lib/prisma';
import { getKecamatanName } from '../lib/tenantContext';

export interface ImportEmployeeResult {
  success: boolean;
  totalProcessed: number;
  totalCreated: number;
  totalUpdated: number;
  errors: string[];
}

function formatNpwp(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const d = trimmed.replace(/\D/g, '');
  if (d.length === 15) {
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 15)}`;
  }
  if (d.length === 16) {
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 16)}`;
  }
  return trimmed;
}

function cleanDigitIdentifier(val: any): string {
  const raw = String(val ?? '').trim().replace(/^'/, '');
  if (!raw) return '';
  // If formatted purely with digits/spaces/dots/dashes, keep digits only
  if (/^[\d\s.-]+$/.test(raw)) {
    return raw.replace(/\D/g, '');
  }
  return raw;
}

export function generateEmployeeExcelTemplate(): Buffer {
  const wb = XLSX.utils.book_new();
  const kecNama = getKecamatanName();

  const headers = [
    'NIP (Wajib)',
    'Nama Lengkap (Wajib)',
    'NIK (16 Digit)',
    'NPWP',
    'Nomor HP / WhatsApp',
    'Jabatan / Tugas (Wajib)',
    'Unit Kerja (Wajib)',
    'Status Kepegawaian (PNS / PPPK / PPPK_PW / OUTSOURCING)',
    'Status Aktif (YA / TIDAK)'
  ];

  const rows: any[][] = [
    headers,
    [
      '198503152010011012',
      'Ahmad Fauzi, S.Pd.',
      '3216011503850001',
      '08.123.456.7-890.000',
      '081234567890',
      'Guru Kelas VI',
      `SDN ${kecNama} 01`,
      'PNS',
      'YA'
    ],
    [
      '199008222019032008',
      'Siti Nurhaliza, M.Pd.',
      '3216012208900002',
      '09.234.567.8-901.000',
      '081234567891',
      'Guru Kelas III',
      `SDN ${kecNama} 01`,
      'PPPK',
      'YA'
    ],
    [
      '199512102022011005',
      'Budi Santoso, S.Kom.',
      '3216011012950003',
      '',
      '081234567892',
      'Tenaga Administrasi Sekolah',
      `SMPN 1 ${kecNama}`,
      'PPPK_PW',
      'YA'
    ],
    [
      '199804052023022003',
      'Dewi Lestari, S.Pd.',
      '3216010504980004',
      '',
      '081234567893',
      'Guru PJOK',
      `SMPN 1 ${kecNama}`,
      'OUTSOURCING',
      'YA'
    ]
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);

  // Format NIP (col 0), NIK (col 2), NPWP (col 3), and No HP (col 4) as explicit Text (@)
  // across sample rows and 200 empty entry rows so Excel never drops leading 0s or truncates 18-digit NIPs.
  const textCols = [0, 2, 3, 4];
  for (let r = 1; r <= 205; r++) {
    for (const c of textCols) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (ws[addr]) {
        ws[addr].t = 's';
        ws[addr].z = '@';
      } else {
        ws[addr] = { t: 's', v: '', z: '@' };
      }
    }
  }
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 205, c: headers.length - 1 } });

  ws['!cols'] = [
    { wch: 24 }, // NIP
    { wch: 30 }, // Nama
    { wch: 20 }, // NIK
    { wch: 24 }, // NPWP
    { wch: 22 }, // No HP
    { wch: 28 }, // Jabatan
    { wch: 28 }, // Unit
    { wch: 40 }, // Status Kepegawaian
    { wch: 22 }  // Status Aktif
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'Template Pegawai');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

export async function importEmployeesFromExcel(fileBuffer: Buffer): Promise<ImportEmployeeResult> {
  const result: ImportEmployeeResult = {
    success: true,
    totalProcessed: 0,
    totalCreated: 0,
    totalUpdated: 0,
    errors: []
  };

  try {
    const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];

    // raw: false preserves formatted text strings (leading zeros, 18-digit text NIPs)
    const rawRows: any[] = XLSX.utils.sheet_to_json(worksheet, { defval: '', raw: false });

    if (!rawRows || rawRows.length === 0) {
      result.success = false;
      result.errors.push('File Excel kosong atau tidak memiliki data baris.');
      return result;
    }

    // Pre-fetch all units to avoid duplicate creations
    const existingUnits = await prisma.unit.findMany();
    const unitMap = new Map<string, string>();
    existingUnits.forEach(u => unitMap.set(u.namaUnit.trim().toLowerCase(), u.id));

    // Get active period
    const cms = await prisma.cmsConfig.findUnique({ where: { id: 'cms-main' } });
    const activeBulan = cms?.selectedMonth || 7;
    const activeTahun = cms?.selectedYear || 2026;
    const period = await prisma.attendancePeriod.upsert({
      where: { bulan_tahun: { bulan: activeBulan, tahun: activeTahun } },
      update: {},
      create: { bulan: activeBulan, tahun: activeTahun }
    });

    const daysInMonth = new Date(activeTahun, activeBulan, 0).getDate();
    const kecNama = getKecamatanName();

    for (let index = 0; index < rawRows.length; index++) {
      const row = rawRows[index];
      const rowNum = index + 2;

      let nip = '';
      let nama = '';
      let nik = '';
      let npwpRaw = '';
      let noHp = '';
      let jabatan = '';
      let unitNama = '';
      let statusKepegawaian = 'PNS';
      let aktif = true;

      for (const [key, val] of Object.entries(row)) {
        const k = key.trim().toLowerCase();
        const v = String(val ?? '').trim();

        if (k.includes('unit') || k.includes('sekolah') || k.includes('instansi')) {
          if (!unitNama) unitNama = v;
        } else if (k.includes('npwp')) {
          if (!npwpRaw) npwpRaw = v;
        } else if (k.includes('nik') || k.includes('ktp') || k.includes('kependudukan')) {
          if (!nik) nik = cleanDigitIdentifier(v);
        } else if (k.includes('nip')) {
          if (!nip) nip = cleanDigitIdentifier(v);
        } else if (k.includes('nama')) {
          if (!nama) nama = v;
        } else if (k.includes('jabat') || k.includes('tugas') || k.includes('posisi')) {
          if (!jabatan) jabatan = v;
        } else if (k.includes('aktif')) {
          const upperV = v.toUpperCase();
          aktif = upperV === 'YA' || upperV === 'TRUE' || upperV === '1' || upperV === 'AKTIF' || upperV === '';
        } else if (k.includes('status') || k.includes('kepegawaian')) {
          const upperV = v.toUpperCase();
          if (upperV.includes('PW') || upperV.includes('PARUH')) {
            statusKepegawaian = 'PPPK_PW';
          } else if (upperV.includes('PPPK') || upperV.includes('P3K')) {
            statusKepegawaian = 'PPPK';
          } else if (
            upperV.includes('OUT') ||
            upperV.includes('OS') ||
            upperV.includes('HONOR') ||
            upperV.includes('KONTRAK') ||
            upperV.includes('NON') ||
            upperV.includes('PTT') ||
            upperV.includes('THL')
          ) {
            statusKepegawaian = 'OUTSOURCING';
          } else {
            statusKepegawaian = 'PNS';
          }
        } else if (
          k.includes('hp') ||
          k.includes('whatsapp') ||
          /\bwa\b/.test(k) ||
          k.includes('telepon') ||
          k.includes('telp') ||
          k.includes('kontak')
        ) {
          if (!noHp) noHp = v.replace(/^'/, '').trim();
        }
      }

      // Skip completely blank trailing template rows silently
      if (!nip && !nama && !nik && !unitNama) {
        continue;
      }

      if (!nip || !nama) {
        result.errors.push(`Baris ${rowNum}: NIP atau Nama Pegawai kosong, dilewati.`);
        continue;
      }

      if (!unitNama) {
        unitNama = `Kantor Korwil ${kecNama}`;
      }
      if (!jabatan) {
        jabatan = 'Guru';
      }

      const formattedNpwp = formatNpwp(npwpRaw);

      // Upsert Unit if not exists
      let unitId = unitMap.get(unitNama.toLowerCase());
      if (!unitId) {
        const createdUnit = await prisma.unit.create({
          data: { namaUnit: unitNama }
        });
        unitId = createdUnit.id;
        unitMap.set(unitNama.toLowerCase(), unitId);
      }

      // Check if employee exists by NIP
      const existingEmp = await prisma.employee.findUnique({
        where: { nip }
      });

      let empId = '';
      if (existingEmp) {
        await prisma.employee.update({
          where: { nip },
          data: {
            nama,
            nik: nik || existingEmp.nik,
            npwp: formattedNpwp || existingEmp.npwp,
            noHp: noHp || existingEmp.noHp,
            jabatan: jabatan || existingEmp.jabatan || 'Guru',
            statusKepegawaian,
            unitId,
            aktif
          }
        });
        empId = existingEmp.id;
        result.totalUpdated++;
      } else {
        const newEmp = await prisma.employee.create({
          data: {
            nip,
            nama,
            nik: nik || null,
            npwp: formattedNpwp,
            noHp: noHp || null,
            jabatan: jabatan || 'Guru',
            statusKepegawaian,
            unitId,
            aktif
          }
        });
        empId = newEmp.id;
        result.totalCreated++;
      }

      // Seed baseline attendance days for current active month in bulk
      const existingDaysCount = await prisma.attendanceDay.count({
        where: {
          employeeId: empId,
          periodId: period.id
        }
      });

      if (existingDaysCount === 0) {
        const daysToCreate = [];
        for (let day = 1; day <= daysInMonth; day++) {
          const date = new Date(activeTahun, activeBulan - 1, day);
          const isWeekend = date.getDay() === 0;
          daysToCreate.push({
            employeeId: empId,
            periodId: period.id,
            tanggal: day,
            status: isWeekend ? 'LIBUR' : 'HADIR',
            keterangan: isWeekend ? 'Akhir Pekan' : null
          });
        }
        await prisma.attendanceDay.createMany({
          data: daysToCreate,
          skipDuplicates: true
        });
      }

      result.totalProcessed++;
    }

    return result;
  } catch (error: any) {
    console.error('Error importing employees from Excel:', error);
    result.success = false;
    result.errors.push(`Gagal memproses file: ${error.message}`);
    return result;
  }
}
