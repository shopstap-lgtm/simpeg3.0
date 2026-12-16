import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import JSZip from 'jszip';

// Pure JS tag-extraction helper bundled with docxtemplater (no lodash required)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getTags } = require('docxtemplater/js/get-tags.js');

export type PlaceholderSource = 'AUTO_EMPLOYEE' | 'AUTO_SYSTEM' | 'MANUAL';
export type PlaceholderInputType = 'text' | 'textarea' | 'date' | 'number' | 'select';

export interface LetterPlaceholderConfig {
  key: string;
  label: string;
  source: PlaceholderSource;
  autoKey: string;
  inputType: PlaceholderInputType;
  required: boolean;
  placeholder: string;
  defaultValue: string;
  options: string[];
}

export interface EmployeeWithUnit {
  id: string;
  nip: string;
  nama: string;
  nik?: string | null;
  noHp?: string | null;
  jabatan?: string | null;
  statusKepegawaian?: string | null;
  npwp?: string | null;
  unit?: {
    id: string;
    namaUnit: string;
    kategori?: string | null;
    jenjang?: string | null;
    kepalaSekolah?: string | null;
    nipKepalaSekolah?: string | null;
    operatorSekolah?: string | null;
  } | null;
}

const BULAN_INDO = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const HARI_INDO = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const EMPLOYEE_ALIAS_MAP: Record<string, { autoKey: string; label: string }> = {
  nama: { autoKey: 'nama', label: 'Nama Pegawai' },
  nama_pegawai: { autoKey: 'nama', label: 'Nama Pegawai' },
  nama_lengkap: { autoKey: 'nama', label: 'Nama Lengkap' },
  nip: { autoKey: 'nip', label: 'NIP' },
  nik: { autoKey: 'nik', label: 'NIK' },
  jabatan: { autoKey: 'jabatan', label: 'Jabatan' },
  status_kepegawaian: { autoKey: 'status_kepegawaian', label: 'Status Kepegawaian' },
  status_pegawai: { autoKey: 'status_kepegawaian', label: 'Status Pegawai' },
  status: { autoKey: 'status_kepegawaian', label: 'Status Kepegawaian' },
  status_kepegawaian_kode: { autoKey: 'status_kepegawaian_kode', label: 'Kode Status Kepegawaian' },
  no_hp: { autoKey: 'no_hp', label: 'No. HP' },
  hp: { autoKey: 'no_hp', label: 'No. HP' },
  no_telepon: { autoKey: 'no_hp', label: 'No. Telepon' },
  telepon: { autoKey: 'no_hp', label: 'No. Telepon' },
  npwp: { autoKey: 'npwp', label: 'NPWP' },
  unit_kerja: { autoKey: 'unit_kerja', label: 'Unit Kerja / Sekolah' },
  unit: { autoKey: 'unit_kerja', label: 'Unit Kerja' },
  sekolah: { autoKey: 'unit_kerja', label: 'Nama Sekolah' },
  unit_nama: { autoKey: 'unit_kerja', label: 'Nama Unit Kerja' },
  nama_unit: { autoKey: 'unit_kerja', label: 'Nama Unit Kerja' },
  nama_sekolah: { autoKey: 'unit_kerja', label: 'Nama Sekolah' },
  jenjang: { autoKey: 'jenjang', label: 'Jenjang Pendidikan' },
  kategori_unit: { autoKey: 'kategori_unit', label: 'Status Sekolah (Negeri/Swasta)' },
  status_sekolah: { autoKey: 'kategori_unit', label: 'Status Sekolah' },
  kepala_sekolah: { autoKey: 'kepala_sekolah', label: 'Nama Kepala Sekolah' },
  nama_kepala_sekolah: { autoKey: 'kepala_sekolah', label: 'Nama Kepala Sekolah' },
  kasek: { autoKey: 'kepala_sekolah', label: 'Nama Kepala Sekolah' },
  nip_kepala_sekolah: { autoKey: 'nip_kepala_sekolah', label: 'NIP Kepala Sekolah' },
  nip_kasek: { autoKey: 'nip_kepala_sekolah', label: 'NIP Kepala Sekolah' },
  operator_sekolah: { autoKey: 'operator_sekolah', label: 'Operator Sekolah' }
};

const SYSTEM_ALIAS_MAP: Record<string, { autoKey: string; label: string }> = {
  kecamatan: { autoKey: 'kecamatan', label: 'Nama Kecamatan' },
  nama_kecamatan: { autoKey: 'kecamatan', label: 'Nama Kecamatan' },
  korwil: { autoKey: 'kecamatan', label: 'Nama Korwil Kecamatan' },
  tanggal_hari_ini: { autoKey: 'tanggal_hari_ini', label: 'Tanggal Hari Ini' },
  tanggal_sekarang: { autoKey: 'tanggal_hari_ini', label: 'Tanggal Hari Ini' },
  tgl_hari_ini: { autoKey: 'tanggal_hari_ini', label: 'Tanggal Hari Ini' },
  hari_ini: { autoKey: 'hari_ini', label: 'Hari Ini' },
  bulan_ini: { autoKey: 'bulan_ini', label: 'Bulan Berjalan' },
  tahun_ini: { autoKey: 'tahun_ini', label: 'Tahun Berjalan' },
  no_urut: { autoKey: 'no_urut', label: 'Nomor Urut Generate' }
};

export const AUTO_FIELD_CATALOG = [
  { group: 'Data Pegawai', key: 'nama', label: 'Nama Pegawai' },
  { group: 'Data Pegawai', key: 'nip', label: 'NIP (18 Digit)' },
  { group: 'Data Pegawai', key: 'jabatan', label: 'Jabatan' },
  { group: 'Data Pegawai', key: 'status_kepegawaian', label: 'Status Kepegawaian' },
  { group: 'Data Pegawai', key: 'nik', label: 'NIK' },
  { group: 'Data Pegawai', key: 'no_hp', label: 'No. HP' },
  { group: 'Data Pegawai', key: 'npwp', label: 'NPWP' },
  { group: 'Unit / Sekolah', key: 'unit_kerja', label: 'Nama Sekolah / Unit Kerja' },
  { group: 'Unit / Sekolah', key: 'jenjang', label: 'Jenjang (SD/SMP/PAUD)' },
  { group: 'Unit / Sekolah', key: 'kategori_unit', label: 'Status Sekolah (Negeri/Swasta)' },
  { group: 'Unit / Sekolah', key: 'kepala_sekolah', label: 'Nama Kepala Sekolah' },
  { group: 'Unit / Sekolah', key: 'nip_kepala_sekolah', label: 'NIP Kepala Sekolah' },
  { group: 'Sistem / Kecamatan', key: 'kecamatan', label: 'Nama Kecamatan Aktif' },
  { group: 'Sistem / Kecamatan', key: 'tanggal_hari_ini', label: 'Tanggal Hari Ini (cth. 16 Desember 2026)' },
  { group: 'Sistem / Kecamatan', key: 'bulan_ini', label: 'Bulan Berjalan' },
  { group: 'Sistem / Kecamatan', key: 'tahun_ini', label: 'Tahun Berjalan' },
  { group: 'Sistem / Kecamatan', key: 'no_urut', label: 'Nomor Urut (Untuk Generate Massal)' }
];

function normalizeKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function humanizeTagLabel(rawKey: string): string {
  return String(rawKey || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, ch => ch.toUpperCase()) || rawKey;
}

function guessManualInputType(normKey: string): PlaceholderInputType {
  if (/^(tgl|tanggal)/.test(normKey) || normKey.includes('_tanggal')) return 'date';
  if (/(keperluan|keterangan|alasan|alamat|uraian|catatan|deskripsi|maksud)/.test(normKey)) return 'textarea';
  if (/^(jumlah|lama|usia|umur|masa_kerja)/.test(normKey)) return 'number';
  return 'text';
}

export function guessPlaceholderConfig(rawKey: string): LetterPlaceholderConfig {
  const norm = normalizeKey(rawKey);
  const empMatch = EMPLOYEE_ALIAS_MAP[norm];
  if (empMatch) {
    return {
      key: rawKey,
      label: empMatch.label,
      source: 'AUTO_EMPLOYEE',
      autoKey: empMatch.autoKey,
      inputType: 'text',
      required: false,
      placeholder: '',
      defaultValue: '',
      options: []
    };
  }

  const sysMatch = SYSTEM_ALIAS_MAP[norm];
  if (sysMatch) {
    return {
      key: rawKey,
      label: sysMatch.label,
      source: 'AUTO_SYSTEM',
      autoKey: sysMatch.autoKey,
      inputType: 'text',
      required: false,
      placeholder: '',
      defaultValue: '',
      options: []
    };
  }

  return {
    key: rawKey,
    label: humanizeTagLabel(rawKey),
    source: 'MANUAL',
    autoKey: '',
    inputType: guessManualInputType(norm),
    required: true,
    placeholder: `Masukkan ${humanizeTagLabel(rawKey).toLowerCase()}...`,
    defaultValue: '',
    options: []
  };
}

function formatReadableDocxError(err: any): string {
  const subErrors = err?.properties?.errors;
  if (Array.isArray(subErrors) && subErrors.length > 0) {
    const details = subErrors
      .slice(0, 3)
      .map((e: any) => e?.properties?.explanation || e?.message || 'Tag placeholder tidak valid')
      .join('; ');
    return `Format placeholder di file Word bermasalah: ${details}. Pastikan menulis {{nama_tag}} dengan kurung kurawal ganda yang lengkap.`;
  }
  return err?.message || 'File .docx tidak dapat diproses. Pastikan berkas adalah Microsoft Word (.docx) yang valid.';
}

/**
 * Extracts all {{placeholder}} tags from a .docx buffer and merges with existing configuration if provided.
 */
export function extractPlaceholdersFromDocx(
  buffer: Buffer,
  existingConfigs: LetterPlaceholderConfig[] = []
): LetterPlaceholderConfig[] {
  let zip: PizZip;
  try {
    zip = new PizZip(buffer);
  } catch {
    throw new Error('Berkas bukan file Word (.docx) yang valid atau file rusak.');
  }

  if (!zip.file('word/document.xml')) {
    throw new Error('Struktur .docx tidak valid (tidak ditemukan word/document.xml). Pastikan bukan file .doc lama.');
  }

  const doc = new Docxtemplater(zip, {
    delimiters: { start: '{{', end: '}}' },
    paragraphLoop: true,
    linebreaks: true,
    nullGetter: () => ''
  });

  try {
    doc.render({});
  } catch (err: any) {
    throw new Error(formatReadableDocxError(err));
  }

  const seenKeys = new Set<string>();
  const compiled = (doc as any).compiled as Record<string, { postparsed?: any[] }> | undefined;
  if (compiled && typeof compiled === 'object') {
    for (const entry of Object.values(compiled)) {
      if (entry && Array.isArray(entry.postparsed)) {
        const tagMap = getTags(entry.postparsed) || {};
        for (const key of Object.keys(tagMap)) {
          if (key && key.trim()) {
            seenKeys.add(key.trim());
          }
        }
      }
    }
  }
  const detectedKeys = Array.from(seenKeys);

  const existingByKey = new Map<string, LetterPlaceholderConfig>();
  for (const cfg of existingConfigs) {
    if (cfg && cfg.key) {
      existingByKey.set(cfg.key, cfg);
    }
  }

  return detectedKeys.map(key => existingByKey.get(key) || guessPlaceholderConfig(key));
}

export function formatIndonesianDate(isoOrDate: Date | string): string {
  if (!isoOrDate) return '';
  if (typeof isoOrDate === 'string') {
    const m = isoOrDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${d} ${BULAN_INDO[mo - 1]} ${y}`;
      }
    }
    return isoOrDate;
  }

  // Format Date in Asia/Jakarta
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(isoOrDate).split('-');
  if (parts.length === 3) {
    const y = Number(parts[0]);
    const mo = Number(parts[1]);
    const d = Number(parts[2]);
    return `${d} ${BULAN_INDO[mo - 1]} ${y}`;
  }
  return '';
}

function formatStatusKepegawaian(status?: string | null): string {
  const raw = (status || '').trim();
  if (raw === 'PPPK_PW') return 'PPPK Paruh Waktu';
  return raw;
}

function resolveEmployeeAutoValue(autoKey: string, employee?: EmployeeWithUnit | null): string {
  if (!employee) return '';
  switch (autoKey) {
    case 'nama':
      return employee.nama || '';
    case 'nip':
      return employee.nip || '';
    case 'nik':
      return employee.nik || '';
    case 'jabatan':
      return employee.jabatan || 'Guru';
    case 'status_kepegawaian':
      return formatStatusKepegawaian(employee.statusKepegawaian);
    case 'status_kepegawaian_kode':
      return employee.statusKepegawaian || '';
    case 'no_hp':
      return employee.noHp || '';
    case 'npwp':
      return employee.npwp || '';
    case 'unit_kerja':
      return employee.unit?.namaUnit || '';
    case 'jenjang':
      return employee.unit?.jenjang || '';
    case 'kategori_unit':
      return employee.unit?.kategori || '';
    case 'kepala_sekolah':
      return employee.unit?.kepalaSekolah || '';
    case 'nip_kepala_sekolah':
      return employee.unit?.nipKepalaSekolah || '';
    case 'operator_sekolah':
      return employee.unit?.operatorSekolah || '';
    default:
      return '';
  }
}

function resolveSystemAutoValue(autoKey: string, kecamatanName: string, sequenceNumber = 1): string {
  const now = new Date();
  const jakartaParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now).split('-');
  const yr = Number(jakartaParts[0] || now.getFullYear());
  const mo = Number(jakartaParts[1] || now.getMonth() + 1);
  const dt = Number(jakartaParts[2] || now.getDate());
  const jakartaDate = new Date(Date.UTC(yr, mo - 1, dt));

  switch (autoKey) {
    case 'kecamatan':
      return kecamatanName;
    case 'tanggal_hari_ini':
      return `${dt} ${BULAN_INDO[mo - 1]} ${yr}`;
    case 'hari_ini':
      return HARI_INDO[jakartaDate.getUTCDay()] || '';
    case 'bulan_ini':
      return BULAN_INDO[mo - 1] || '';
    case 'tahun_ini':
      return String(yr);
    case 'no_urut':
      return String(sequenceNumber);
    default:
      return '';
  }
}

/**
 * Resolves all placeholder values for a single generated document.
 */
export function buildLetterRenderData(params: {
  placeholders: LetterPlaceholderConfig[];
  employee?: EmployeeWithUnit | null;
  manualInputs: Record<string, any>;
  kecamatanName: string;
  sequenceNumber?: number;
}): { renderData: Record<string, string>; manualSummary: Record<string, string> } {
  const { placeholders, employee, manualInputs, kecamatanName, sequenceNumber = 1 } = params;
  const renderData: Record<string, string> = {};
  const manualSummary: Record<string, string> = {};

  for (const field of placeholders) {
    if (!field?.key) continue;

    if (field.source === 'AUTO_EMPLOYEE') {
      renderData[field.key] = resolveEmployeeAutoValue(field.autoKey || normalizeKey(field.key), employee);
    } else if (field.source === 'AUTO_SYSTEM') {
      renderData[field.key] = resolveSystemAutoValue(field.autoKey || normalizeKey(field.key), kecamatanName, sequenceNumber);
    } else {
      const rawVal = manualInputs[field.key] !== undefined && manualInputs[field.key] !== null
        ? String(manualInputs[field.key]).trim()
        : (field.defaultValue || '');
      const formattedVal = field.inputType === 'date' && rawVal
        ? formatIndonesianDate(rawVal)
        : rawVal;
      renderData[field.key] = formattedVal;
      manualSummary[field.key] = formattedVal;
    }
  }

  return { renderData, manualSummary };
}

/**
 * Fills a .docx template buffer with resolved placeholder values using docxtemplater.
 */
export function renderLetterDocx(templateBytes: Buffer, data: Record<string, string>): Buffer {
  let zip: PizZip;
  try {
    zip = new PizZip(templateBytes);
  } catch {
    throw new Error('Template .docx rusak atau tidak dapat dibaca.');
  }

  try {
    const doc = new Docxtemplater(zip, {
      delimiters: { start: '{{', end: '}}' },
      paragraphLoop: true,
      linebreaks: true,
      nullGetter: () => ''
    });
    doc.render(data);
    return doc.getZip().generate({
      type: 'nodebuffer',
      compression: 'DEFLATE'
    });
  } catch (err: any) {
    throw new Error(formatReadableDocxError(err));
  }
}

/**
 * Packages multiple generated .docx buffers into a single downloadable .zip buffer.
 */
export async function buildZipFromDocxFiles(
  files: Array<{ fileName: string; buffer: Buffer }>
): Promise<Buffer> {
  const archive = new JSZip();
  const usedNames = new Map<string, number>();

  for (const item of files) {
    const safeName = item.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const count = usedNames.get(safeName) || 0;
    usedNames.set(safeName, count + 1);
    const finalName = count === 0
      ? safeName
      : safeName.replace(/\.docx$/i, `_${count + 1}.docx`);
    archive.file(finalName, item.buffer);
  }

  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export const EMPLOYEE_LETTER_SELECT = {
  id: true,
  nip: true,
  nama: true,
  nik: true,
  noHp: true,
  jabatan: true,
  statusKepegawaian: true,
  npwp: true,
  unit: {
    select: {
      id: true,
      namaUnit: true,
      kategori: true,
      jenjang: true,
      kepalaSekolah: true,
      nipKepalaSekolah: true,
      operatorSekolah: true
    }
  }
} as const;

export function validateManualInputs(
  placeholders: LetterPlaceholderConfig[],
  inputs: Record<string, any>
): string | null {
  for (const field of placeholders) {
    if (field.source !== 'MANUAL' || !field.required) continue;
    const raw = inputs[field.key];
    const val = raw !== undefined && raw !== null ? String(raw).trim() : '';
    if (!val && !field.defaultValue) {
      return `Kolom "${field.label}" wajib diisi.`;
    }
  }
  return null;
}

export function sanitizeDownloadFilename(raw: string): string {
  return (raw || 'Surat')
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 80) || 'Surat';
}

export function normalizePlaceholderPayload(raw: any): LetterPlaceholderConfig[] {
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  const VALID_SOURCES = new Set(['AUTO_EMPLOYEE', 'AUTO_SYSTEM', 'MANUAL']);
  const VALID_TYPES = new Set(['text', 'textarea', 'date', 'number', 'select']);

  return list
    .filter((item: any) => item && typeof item.key === 'string' && item.key.trim() !== '')
    .map((item: any) => {
      const key = item.key.trim();
      const source: PlaceholderSource = VALID_SOURCES.has(item.source) ? item.source : 'MANUAL';
      const inputType: PlaceholderInputType = VALID_TYPES.has(item.inputType) ? item.inputType : 'text';
      const options = Array.isArray(item.options)
        ? item.options.map((o: any) => String(o).trim()).filter(Boolean)
        : (typeof item.options === 'string'
            ? item.options.split(/[\n,]/).map((o: string) => o.trim()).filter(Boolean)
            : []);

      return {
        key,
        label: String(item.label || humanizeTagLabel(key)).trim(),
        source,
        autoKey: source === 'MANUAL' ? '' : String(item.autoKey || normalizeKey(key)).trim(),
        inputType,
        required: Boolean(item.required),
        placeholder: String(item.placeholder || '').trim(),
        defaultValue: String(item.defaultValue || '').trim(),
        options
      };
    });
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function makeDocxParagraph(text: string, opts?: { bold?: boolean; sizeHalfPt?: number; align?: 'left' | 'center' | 'right'; spacingAfter?: number }): string {
  const jc = opts?.align ? `<w:jc w:val="${opts.align}"/>` : '';
  const spacing = `<w:spacing w:after="${opts?.spacingAfter ?? 120}"/>`;
  const rPr = [
    opts?.bold ? '<w:b/>' : '',
    opts?.sizeHalfPt ? `<w:sz w:val="${opts.sizeHalfPt}"/><w:szCs w:val="${opts.sizeHalfPt}"/>` : ''
  ].join('');
  return `<w:p><w:pPr>${jc}${spacing}</w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

/**
 * Generates a clean sample Word (.docx) template ready to test with SIMPEG Surat Generator.
 */
export function createSampleSuratDocxBuffer(kecamatanName: string): Buffer {
  const zip = new PizZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>
  </w:docDefaults>
</w:styles>`
  );

  const paragraphs = [
    makeDocxParagraph('PEMERINTAH KABUPATEN BEKASI', { bold: true, sizeHalfPt: 26, align: 'center', spacingAfter: 40 }),
    makeDocxParagraph('DINAS PENDIDIKAN', { bold: true, sizeHalfPt: 26, align: 'center', spacingAfter: 40 }),
    makeDocxParagraph('KOORDINATOR WILAYAH BIDANG PENDIDIKAN KECAMATAN {{kecamatan}}', { bold: true, sizeHalfPt: 24, align: 'center', spacingAfter: 200 }),
    makeDocxParagraph('SURAT KETERANGAN AKTIF MELAKSANAKAN TUGAS', { bold: true, sizeHalfPt: 24, align: 'center', spacingAfter: 40 }),
    makeDocxParagraph('Nomor : {{nomor_surat}}', { align: 'center', spacingAfter: 260 }),
    makeDocxParagraph('Yang bertanda tangan di bawah ini, Kepala Sekolah {{unit_kerja}} Kecamatan {{kecamatan}}, menerangkan dengan sesungguhnya bahwa:'),
    makeDocxParagraph('Nama                 : {{nama}}', { spacingAfter: 60 }),
    makeDocxParagraph('NIP                    : {{nip}}', { spacingAfter: 60 }),
    makeDocxParagraph('Jabatan              : {{jabatan}}', { spacingAfter: 60 }),
    makeDocxParagraph('Status Pegawai    : {{status_kepegawaian}}', { spacingAfter: 60 }),
    makeDocxParagraph('Unit Kerja           : {{unit_kerja}}', { spacingAfter: 200 }),
    makeDocxParagraph('Adalah benar pegawai yang bersangkutan masih aktif melaksanakan tugas pada {{unit_kerja}} Kecamatan {{kecamatan}} Kabupaten Bekasi.'),
    makeDocxParagraph('Surat keterangan ini dibuat untuk keperluan: {{keperluan}}.', { spacingAfter: 240 }),
    makeDocxParagraph('Demikian surat keterangan ini dibuat dengan sebenarnya untuk dipergunakan sebagaimana mestinya.', { spacingAfter: 300 }),
    makeDocxParagraph('{{kecamatan}}, {{tanggal_hari_ini}}', { align: 'right', spacingAfter: 40 }),
    makeDocxParagraph('Kepala Sekolah,', { align: 'right', spacingAfter: 420 }),
    makeDocxParagraph('{{kepala_sekolah}}', { bold: true, align: 'right', spacingAfter: 40 }),
    makeDocxParagraph('NIP. {{nip_kepala_sekolah}}', { align: 'right', spacingAfter: 60 })
  ].join('\n');

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`
  );

  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}
