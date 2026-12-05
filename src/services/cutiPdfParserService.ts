import * as fs from 'fs';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
if (pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '';
}

export interface ParsedSuratCuti {
  nama: string;
  nip: string;
  jenisCuti: string;
  tanggalMulai: string;   // YYYY-MM-DD
  tanggalSelesai: string; // YYYY-MM-DD
  jumlahHari: number;
  bulan: number;
  tahun: number;
  nomorSurat: string;
  rawText: string;
}

const MONTH_MAP: Record<string, number> = {
  januari: 1,
  jan: 1,
  februari: 2,
  pebruari: 2,
  feb: 2,
  maret: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  juni: 6,
  jun: 6,
  juli: 7,
  jul: 7,
  agustus: 8,
  agu: 8,
  agt: 8,
  september: 9,
  sep: 9,
  sept: 9,
  oktober: 10,
  okt: 10,
  november: 11,
  nopember: 11,
  nov: 11,
  desember: 12,
  des: 12
};

function toIsoDate(year: number, month: number, day: number): string {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseIndoDateMatch(dayStr: string, monthStr: string, yearStr: string): string {
  const day = parseInt(dayStr, 10);
  const month = MONTH_MAP[monthStr.toLowerCase().trim()];
  const year = parseInt(yearStr, 10);
  if (!month || isNaN(day) || isNaN(year)) return '';
  return toIsoDate(year, month, day);
}

function detectJenisCuti(text: string): string {
  const lower = text.toLowerCase();
  if (/cuti\s+(?:karena\s+)?alasan\s+penting/i.test(lower)) return 'Cuti Alasan Penting';
  if (/cuti\s+melahirkan/i.test(lower)) return 'Cuti Melahirkan';
  if (/cuti\s+sakit/i.test(lower)) return 'Cuti Sakit';
  if (/cuti\s+haji/i.test(lower)) return 'Cuti Haji';
  if (/cuti\s+besar/i.test(lower)) return 'Cuti Besar';
  if (/cuti\s+tahunan/i.test(lower)) return 'Cuti Tahunan';
  return 'Cuti Tahunan';
}

export async function extractTextFromPdfPath(filePath: string): Promise<string> {
  const buffer = fs.readFileSync(filePath);
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0
  });
  const pdf = await loadingTask.promise;
  const chunks: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const pageText = (tc.items || []).map((item: any) => item.str || '').join(' ');
    chunks.push(pageText);
  }
  return chunks.join('\n').replace(/\s+/g, ' ').trim();
}

export function parseSuratCutiText(rawText: string): ParsedSuratCuti {
  const text = (rawText || '').replace(/\s+/g, ' ').trim();

  // 1. Nomor Surat
  let nomorSurat = '';
  const nomorMatch = text.match(/Nomor\s*:\s*([^\s]+(?:\s*\/\s*[^\s]+)*)/i);
  if (nomorMatch) {
    nomorSurat = nomorMatch[1].replace(/\s+/g, '').trim();
  }

  // 2. Nama Pegawai
  let nama = '';
  const namaMatch = text.match(/Nama\s*:\s*(.+?)(?=\s+NIP\b|\s+Jabatan\b|\s+Pangkat\b|\s+Unit\s+Kerja\b|$)/i);
  if (namaMatch) {
    nama = namaMatch[1].replace(/\s+/g, ' ').trim();
  }

  // 3. NIP (18 digit)
  let nip = '';
  const nipMatch = text.match(/NIP\s*:\s*([0-9\s]{16,26})/i);
  if (nipMatch) {
    const digits = nipMatch[1].replace(/\D/g, '');
    if (digits.length >= 16) nip = digits.slice(0, 18);
  }
  if (!nip) {
    const fallback18 = text.match(/\b(\d{18})\b/);
    if (fallback18) nip = fallback18[1];
  }

  // 4. Jumlah Hari
  let jumlahHari = 0;
  const hariMatch = text.match(/Selama\s+(\d+)\s+Hari/i);
  if (hariMatch) {
    jumlahHari = parseInt(hariMatch[1], 10) || 0;
  }

  // 5. Tanggal Mulai & Tanggal Selesai
  let tanggalMulai = '';
  let tanggalSelesai = '';

  const monthNamesPattern = Object.keys(MONTH_MAP).join('|');
  const rangeRegex = new RegExp(
    `(?:mulai\\s+tanggal|terhitung\\s+mulai\\s+tanggal|tanggal)\\s+(\\d{1,2})\\s+(${monthNamesPattern})\\s+(\\d{4})\\s+(?:sampai\\s+dengan|s\\.?d\\.?|hingga)(?:\\s+tanggal)?\\s+(\\d{1,2})\\s+(${monthNamesPattern})\\s+(\\d{4})`,
    'i'
  );
  const rangeMatch = text.match(rangeRegex);
  if (rangeMatch) {
    tanggalMulai = parseIndoDateMatch(rangeMatch[1], rangeMatch[2], rangeMatch[3]);
    tanggalSelesai = parseIndoDateMatch(rangeMatch[4], rangeMatch[5], rangeMatch[6]);
  } else {
    const singleRegex = new RegExp(
      `(?:mulai\\s+tanggal|pada\\s+tanggal|tanggal)\\s+(\\d{1,2})\\s+(${monthNamesPattern})\\s+(\\d{4})`,
      'i'
    );
    const singleMatch = text.match(singleRegex);
    if (singleMatch) {
      tanggalMulai = parseIndoDateMatch(singleMatch[1], singleMatch[2], singleMatch[3]);
      tanggalSelesai = tanggalMulai;
    }
  }

  // Fallback jika format tanggal numerik DD-MM-YYYY atau DD/MM/YYYY
  if (!tanggalMulai) {
    const numRange = text.match(/(?:mulai\s+tanggal|tanggal)\s+(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(?:sampai\s+dengan|s\.?d\.?|hingga)(?:\s+tanggal)?\s+(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4}))?/i);
    if (numRange) {
      tanggalMulai = toIsoDate(parseInt(numRange[3], 10), parseInt(numRange[2], 10), parseInt(numRange[1], 10));
      if (numRange[4]) {
        tanggalSelesai = toIsoDate(parseInt(numRange[6], 10), parseInt(numRange[5], 10), parseInt(numRange[4], 10));
      } else {
        tanggalSelesai = tanggalMulai;
      }
    }
  }

  if (tanggalMulai && !tanggalSelesai) {
    tanggalSelesai = tanggalMulai;
  }

  if (jumlahHari <= 0 && tanggalMulai && tanggalSelesai) {
    const d1 = new Date(tanggalMulai);
    const d2 = new Date(tanggalSelesai);
    if (!isNaN(d1.getTime()) && !isNaN(d2.getTime())) {
      jumlahHari = Math.max(1, Math.round(Math.abs(d2.getTime() - d1.getTime()) / 86400000) + 1);
    } else {
      jumlahHari = 1;
    }
  }

  const startParts = tanggalMulai ? tanggalMulai.split('-') : [];
  const tahun = startParts.length === 3 ? parseInt(startParts[0], 10) : new Date().getFullYear();
  const bulan = startParts.length === 3 ? parseInt(startParts[1], 10) : new Date().getMonth() + 1;

  return {
    nama,
    nip,
    jenisCuti: detectJenisCuti(text),
    tanggalMulai,
    tanggalSelesai,
    jumlahHari: Math.max(1, jumlahHari || 1),
    bulan,
    tahun,
    nomorSurat,
    rawText: text
  };
}

export async function parseSuratCutiPdf(filePath: string): Promise<ParsedSuratCuti> {
  const rawText = await extractTextFromPdfPath(filePath);
  return parseSuratCutiText(rawText);
}
