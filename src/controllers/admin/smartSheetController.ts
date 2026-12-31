import { Request, Response } from 'express';
import * as XLSX from 'xlsx';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { prisma } from '../../lib/prisma';
import { updateSheetSocketStatus, broadcastFullSheetSync } from '../../sockets/smartSheetSocket';
import { isGenuinePdfMulterFile } from '../../utils/fileValidation';

function slugifySheetTitle(text: string): string {
  const cleaned = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'spreadsheet';
}

async function generateUniqueSheetSlug(baseText: string, excludeId?: string): Promise<string> {
  const base = slugifySheetTitle(baseText);
  let candidate = base;
  let counter = 2;
  while (true) {
    const existing = await prisma.smartSheet.findFirst({
      where: excludeId ? { slug: candidate, NOT: { id: excludeId } } : { slug: candidate },
      select: { id: true }
    });
    if (!existing) return candidate;
    candidate = `${base}-${counter++}`;
  }
}

function readBackupFileJson(fPath: string): any {
  if (fPath.endsWith('.gz')) {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(fPath)).toString('utf8'));
  }
  return JSON.parse(fs.readFileSync(fPath, 'utf8'));
}

function sanitizeForFilename(val: any): string {
  if (val === null || val === undefined) return '';
  const str = String(val).trim();
  return str
    .replace(/[\/\\:\*\?"<>\|\r\n\t]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .trim();
}

function generateSmartSheetFileName(
  originalFilename: string,
  pattern: string | undefined,
  columns: any[],
  rowData: Record<string, any>,
  colId: string
): string {
  const ext = path.extname(originalFilename);
  const baseName = path.basename(originalFilename, ext);
  const cleanBaseName = sanitizeForFilename(baseName) || 'FILE';

  if (!pattern || !pattern.trim()) {
    return `${cleanBaseName}${ext}`;
  }

  const currentCol = columns.find(c => c.id === colId);
  const currentColName = currentCol ? (currentCol.name || '') : '';
  const dateStr = new Date().toISOString().split('T')[0].replace(/-/g, '');

  let result = pattern;

  // 1. Buat kamus nilai dari semua kolom SmartSheet ini
  const colValueMap = new Map<string, string>();
  let unitValue = '';
  let kepsekValue = '';
  let nipValue = '';
  let namaValue = '';

  for (const c of columns) {
    const rawVal = rowData[c.id];
    const cleanVal = sanitizeForFilename(rawVal);
    const colNameLower = (c.name || '').toLowerCase().trim();

    // Simpan ke kamus berdasarkan id kolom (misal: c_unit) dan nama kolom asli (misal: Unit Kerja)
    if (c.id) colValueMap.set(c.id.toLowerCase(), cleanVal);
    if (c.name) {
      colValueMap.set(colNameLower, cleanVal);
      // Simpan juga versi tanpa spasi atau dengan underscore (misal: unitkerja, unit_kerja)
      colValueMap.set(colNameLower.replace(/\s+/g, ''), cleanVal);
      colValueMap.set(colNameLower.replace(/[\s\-_]+/g, '_'), cleanVal);
    }

    if (cleanVal) {
      // UNIT KERJA: Kolom Unit / Sekolah (TIDAK BOLEH Kepala Sekolah / Operator)
      const isKepsekOrOp = colNameLower.includes('kepala') || colNameLower.includes('kepsek') || colNameLower.includes('operator');
      if (
        c.id === 'c_unit' || 
        colNameLower === 'unit kerja' || 
        colNameLower === 'unit' || 
        colNameLower === 'nama unit' ||
        colNameLower === 'nama unit kerja' ||
        colNameLower === 'nama unit kerja / sekolah' ||
        (!isKepsekOrOp && (colNameLower.includes('unit') || colNameLower.includes('sekolah')))
      ) {
        if (!unitValue || c.id === 'c_unit' || colNameLower === 'unit kerja') {
          unitValue = cleanVal;
        }
      }

      // KEPALA SEKOLAH: Kolom nama kepala sekolah
      if (
        c.id === 'c_kepsek' || 
        colNameLower === 'kepala sekolah' || 
        colNameLower.includes('kepsek') || 
        (colNameLower.includes('kepala') && colNameLower.includes('sekolah'))
      ) {
        if (!colNameLower.includes('nip') && !colNameLower.includes('kontak') && !colNameLower.includes('no')) {
          kepsekValue = cleanVal;
        }
      }

      // NIP: Kolom bertipe NIP atau bernama NIP
      if (
        c.type === 'nip' || 
        colNameLower === 'nip' || 
        colNameLower.startsWith('nip ') || 
        (!nipValue && /^\d{16,18}$/.test(cleanVal))
      ) {
        if (!nipValue || c.type === 'nip' || colNameLower === 'nip') {
          nipValue = cleanVal.replace(/[^0-9]/g, '');
        }
      }

      // NAMA PEGAWAI: Kolom nama pegawai (bukan nama unit, bukan sekolah)
      if (
        c.id === 'c_nama' || 
        colNameLower === 'nama pegawai' || 
        colNameLower === 'nama' ||
        (colNameLower.includes('nama') && !colNameLower.includes('unit') && !colNameLower.includes('sekolah') && !colNameLower.includes('operator'))
      ) {
        if (!namaValue || c.id === 'c_nama' || colNameLower === 'nama pegawai') {
          namaValue = cleanVal;
        }
      }
    }
  }

  // 2. Ganti semua placeholder {TAG} secara dinamis
  result = result.replace(/\{([^{}]+)\}/g, (match, tag) => {
    const rawTag = tag.trim();
    const tagLower = rawTag.toLowerCase();
    const tagNormalized = tagLower.replace(/[\s\-_]+/g, '_');
    const tagNoSpace = tagLower.replace(/\s+/g, '');

    // Cek kecocokan langsung dengan nama kolom SmartSheet (misal {Unit Kerja}, {Jenjang})
    if (colValueMap.has(tagLower)) return colValueMap.get(tagLower) || '';
    if (colValueMap.has(tagNormalized)) return colValueMap.get(tagNormalized) || '';
    if (colValueMap.has(tagNoSpace)) return colValueMap.get(tagNoSpace) || '';

    // Variabel umum & alias:
    if (tagLower === 'unit' || tagLower === 'unit_kerja' || tagLower === 'unit kerja' || tagLower === 'sekolah') {
      return unitValue || 'NOUNIT';
    }
    if (tagLower === 'kepsek' || tagLower === 'kepala_sekolah' || tagLower === 'kepala sekolah') {
      return kepsekValue || 'NOKEPSEK';
    }
    if (tagLower === 'nip' || tagLower === 'nip_pegawai' || tagLower === 'nip_kepsek') {
      return nipValue || 'NONIP';
    }
    if (tagLower === 'nama' || tagLower === 'nama_pegawai' || tagLower === 'pegawai') {
      return namaValue || 'ANONIM';
    }
    if (tagLower === 'kolom' || tagLower === 'nama_kolom' || tagLower === 'nama kolom') {
      return sanitizeForFilename(currentColName) || 'BERKAS';
    }
    if (tagLower === 'tanggal' || tagLower === 'tgl') {
      return dateStr;
    }
    if (tagLower === 'nama_file' || tagLower === 'original' || tagLower === 'nama_asli' || tagLower === 'nama file' || tagLower === 'nama asli') {
      return cleanBaseName;
    }

    // Fuzzy match: apakah tag adalah bagian dari nama kolom yang ada
    for (const [k, v] of colValueMap.entries()) {
      if (k === tagLower || k.includes(tagLower)) {
        return v || '';
      }
    }

    return '';
  });

  // 3. Bersihkan hasil akhir agar aman di filesystem
  result = result
    .replace(/[\/\\:\*\?"<>\|\r\n\t]/g, '_')
    .replace(/[\s]+/g, '_')
    .replace(/[^a-zA-Z0-9-_\.]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .trim();

  if (!result) {
    result = cleanBaseName || 'BERKAS';
  }

  return `${result}${ext}`;
}

// Backward compatibility helper
function findMetaFromSmartSheetRow(columns: any[], rowData: Record<string, any>, colId: string) {
  let nip = '';
  let nama = '';
  let unit = '';
  let colName = '';

  for (const c of columns) {
    if (c.id === colId) {
      colName = c.name || '';
    }
    const val = rowData[c.id];
    if (val && typeof val === 'string') {
      const lowerName = (c.name || '').toLowerCase();
      const isKepsekOrOp = lowerName.includes('kepala') || lowerName.includes('kepsek') || lowerName.includes('operator');
      if (c.type === 'nip' || lowerName.includes('nip') || (!nip && /^\d{16,18}$/.test(val.trim()))) {
        nip = val.trim();
      } else if (lowerName.includes('nama') && !isKepsekOrOp && !lowerName.includes('unit')) {
        nama = val.trim();
      } else if (!isKepsekOrOp && (lowerName.includes('unit') || lowerName.includes('sekolah') || c.id === 'c_unit')) {
        unit = val.trim();
      }
    }
  }

  return { nip, nama, unit, colName };
}

function readExcelCellString(ws: XLSX.WorkSheet, r: number, c: number): string {
  const addr = XLSX.utils.encode_cell({ r, c });
  const cell = ws[addr];
  if (!cell || cell.v === undefined || cell.v === null) return '';

  if (cell.t === 'd' && cell.v instanceof Date) {
    return XLSX.utils.format_cell(cell).trim();
  }

  if (cell.t === 'n') {
    const formatted = (cell.w !== undefined ? String(cell.w) : XLSX.utils.format_cell(cell)).trim();
    if (formatted && !/[eE][+-]?\d+/.test(formatted)) {
      return formatted;
    }
    if (Number.isInteger(cell.v)) {
      return String(cell.v);
    }
    return formatted || String(cell.v);
  }

  const raw = cell.w !== undefined ? String(cell.w) : XLSX.utils.format_cell(cell);
  return String(raw !== undefined ? raw : cell.v).trim();
}

interface ParsedExcelTableResult {
  sheetNames: string[];
  activeSheet: string;
  detectedSettings: {
    headerStartRow: number; // 1-based
    headerRowCount: number; // 1 | 2
    skipNoColumn: boolean;
  };
  columns: any[];
  rowsData: Record<string, any>[];
  bodyMerges: Array<{ anchorDataIdx: number; anchorColId: string; rowSpan: number; colSpan: number }>;
  totalRawRows: number;
}

function parseExcelWorkbookToSmartSheet(
  buffer: Buffer,
  options: {
    sheetName?: string;
    headerStartRow?: number | 'auto';
    headerRowCount?: number | 'auto';
    skipNoColumn?: boolean | 'auto';
  } = {}
): ParsedExcelTableResult {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const sheetNames = wb.SheetNames || [];
  if (sheetNames.length === 0) {
    throw new Error('File Excel tidak memiliki worksheet.');
  }

  let activeSheet = options.sheetName && sheetNames.includes(options.sheetName)
    ? options.sheetName
    : sheetNames.find(name => wb.Sheets[name] && wb.Sheets[name]['!ref']) || sheetNames[0];

  const ws = wb.Sheets[activeSheet];
  if (!ws || !ws['!ref']) {
    throw new Error(`Worksheet "${activeSheet}" kosong.`);
  }

  const ref = XLSX.utils.decode_range(ws['!ref']);
  const minR = ref.s.r;
  const maxR = Math.min(ref.e.r, ref.s.r + 20000);
  const minC = ref.s.c;
  const maxC = Math.min(ref.e.c, ref.s.c + 150);
  const wsMerges: XLSX.Range[] = Array.isArray(ws['!merges']) ? ws['!merges'] : [];

  const findMergeAt = (r: number, c: number): XLSX.Range | undefined => {
    return wsMerges.find(m => r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c);
  };

  const readCellWithMerge = (r: number, c: number): string => {
    const m = findMergeAt(r, c);
    if (m) return readExcelCellString(ws, m.s.r, m.s.c);
    return readExcelCellString(ws, r, c);
  };

  // Cari baris dan kolom yang benar-benar terisi agar trailing sel kosong tidak ikut terbaca
  const rowNonEmptyCounts = new Map<number, number>();
  const colHasContent = new Set<number>();

  for (let r = minR; r <= maxR; r++) {
    let rowCount = 0;
    for (let c = minC; c <= maxC; c++) {
      const val = readExcelCellString(ws, r, c);
      if (val !== '') {
        rowCount++;
        colHasContent.add(c);
      }
    }
    if (rowCount > 0) {
      rowNonEmptyCounts.set(r, rowCount);
    }
  }

  // Sertakan juga kolom yang termasuk rentang merge horizontal pada baris terisi
  for (const m of wsMerges) {
    if (m.s.r >= minR && m.s.r <= maxR && readExcelCellString(ws, m.s.r, m.s.c) !== '') {
      for (let c = Math.max(minC, m.s.c); c <= Math.min(maxC, m.e.c); c++) {
        colHasContent.add(c);
      }
    }
  }

  if (rowNonEmptyCounts.size === 0 || colHasContent.size === 0) {
    throw new Error(`Worksheet "${activeSheet}" tidak berisi data tabel.`);
  }

  const candidateCols = Array.from(colHasContent).sort((a, b) => a - b);
  const nonEmptyRows = Array.from(rowNonEmptyCounts.keys()).sort((a, b) => a - b);

  // Deteksi baris awal header (0-based h0)
  let h0 = nonEmptyRows[0];
  if (typeof options.headerStartRow === 'number' && !isNaN(options.headerStartRow) && options.headerStartRow >= 1) {
    h0 = Math.max(minR, Math.min(maxR, Math.floor(options.headerStartRow) - 1));
  } else {
    // Jika 1..4 baris paling atas merupakan judul laporan (hanya 1 nilai & tidak vertikal-merge ke header kolom di bawahnya), lewati ke baris tabel sebenarnya
    for (let i = 0; i < Math.min(nonEmptyRows.length - 1, 5); i++) {
      const rCand = nonEmptyRows[i];
      const nextR = nonEmptyRows[i + 1];
      const countCur = rowNonEmptyCounts.get(rCand) || 0;
      const countNext = rowNonEmptyCounts.get(nextR) || 0;
      const hasVerticalMergeAcross = wsMerges.some(m => m.s.r === rCand && m.e.r >= rCand + 1);
      if (!hasVerticalMergeAcross && countCur === 1 && countNext >= 2 && candidateCols.length >= 2) {
        h0 = nextR;
      } else {
        break;
      }
    }
  }

  // Deteksi apakah header 1 baris atau 2 baris (Header Induk + Sub-Kolom)
  let hCount = 1;
  if (options.headerRowCount === 1 || options.headerRowCount === 2) {
    hCount = options.headerRowCount;
  } else if (h0 + 1 <= maxR) {
    const hasHeaderMerge = wsMerges.some(m => {
      if (m.s.r !== h0) return false;
      const verticalTwoRow = m.e.r === h0 + 1;
      const horizontalGroupWithSub = m.e.r === h0 && m.e.c > m.s.c && (() => {
        for (let c = m.s.c; c <= m.e.c; c++) {
          if (readExcelCellString(ws, h0 + 1, c) !== '') return true;
        }
        return false;
      })();
      return verticalTwoRow || horizontalGroupWithSub;
    });
    if (hasHeaderMerge) hCount = 2;
  }

  const dataStartRow = h0 + hCount;

  // Cek apakah kolom pertama adalah kolom nomor urut ("No")
  const firstCol = candidateCols[0];
  const firstHeaderRaw = (
    hCount === 2
      ? (readCellWithMerge(h0, firstCol) || readCellWithMerge(h0 + 1, firstCol))
      : readCellWithMerge(h0, firstCol)
  ).trim().toLowerCase();

  let autoSkipNo = false;
  if (candidateCols.length > 1 && /^(no\.?|#)$/.test(firstHeaderRaw)) {
    let checked = 0;
    let numericLike = 0;
    for (let r = dataStartRow; r <= Math.min(maxR, dataStartRow + 15); r++) {
      const v = readExcelCellString(ws, r, firstCol);
      if (!v) continue;
      checked++;
      if (/^\d+\.?$/.test(v)) numericLike++;
    }
    if (checked === 0 || numericLike / checked >= 0.7) {
      autoSkipNo = true;
    }
  }

  const skipNoColumn = typeof options.skipNoColumn === 'boolean' ? options.skipNoColumn : autoSkipNo;
  const activeCols = (skipNoColumn && candidateCols.length > 1) ? candidateCols.slice(1) : candidateCols;

  // Bangun definisi kolom SmartSheet
  const baseTs = Date.now();
  const excelColToColIdx = new Map<number, number>();
  const columns: any[] = activeCols.map((excelC, idx) => {
    excelColToColIdx.set(excelC, idx);
    let colName = '';
    let groupName = '';

    if (hCount === 2) {
      const mTop = findMergeAt(h0, excelC);
      const topVal = readCellWithMerge(h0, excelC);
      const botVal = readCellWithMerge(h0 + 1, excelC);

      if (mTop && mTop.s.r <= h0 && mTop.e.r >= h0 + 1) {
        // Standalone header digabung vertikal (rowspan 2)
        colName = topVal || botVal;
        groupName = '';
      } else if (mTop && mTop.e.c > mTop.s.c) {
        // Header induk + sub-kolom
        groupName = topVal;
        colName = botVal || topVal;
      } else if (topVal && botVal && topVal !== botVal) {
        groupName = topVal;
        colName = botVal;
      } else {
        colName = topVal || botVal;
      }
    } else {
      colName = readCellWithMerge(h0, excelC);
    }

    const cleanName = (colName || '').trim() || `Kolom ${idx + 1}`;
    const cleanGroup = (groupName || '').trim();
    const isNip = /\bnip\b/i.test(cleanName);

    const colDef: any = {
      id: `col_${baseTs}_${idx}`,
      name: cleanName,
      type: isNip ? 'nip' : 'text',
      width: Math.min(Math.max(cleanName.length * 9 + 44, isNip ? 190 : 150), 340),
      options: [],
      isLocked: false,
      isCredential: false,
      requiresAuth: false,
      isMasked: false,
      isHidden: false,
      isFrozen: false
    };
    if (cleanGroup) {
      colDef.groupName = cleanGroup;
    }
    return colDef;
  });

  // Tentukan baris data terakhir yang masih memiliki isi atau merge badan tabel
  let lastDataRow = dataStartRow - 1;
  for (let r = dataStartRow; r <= maxR; r++) {
    let hasData = false;
    for (const c of activeCols) {
      if (readExcelCellString(ws, r, c) !== '') {
        hasData = true;
        break;
      }
    }
    if (hasData) {
      lastDataRow = r;
    }
  }
  for (const m of wsMerges) {
    if (m.s.r >= dataStartRow && m.s.r <= maxR) {
      const touchesActiveCol = activeCols.some(c => c >= m.s.c && c <= m.e.c);
      if (touchesActiveCol && readExcelCellString(ws, m.s.r, m.s.c) !== '') {
        lastDataRow = Math.max(lastDataRow, Math.min(maxR, m.e.r));
      }
    }
  }

  // Ekstrak seluruh baris data serta hitung lebar kolom optimal dari sampel
  const maxCharByCol = columns.map(c => (c.name || '').length);
  const rowsData: Record<string, any>[] = [];
  for (let r = dataStartRow; r <= lastDataRow; r++) {
    const rowObj: Record<string, any> = {};
    for (let idx = 0; idx < activeCols.length; idx++) {
      const excelC = activeCols[idx];
      const val = readExcelCellString(ws, r, excelC);
      if (val !== '') {
        rowObj[columns[idx].id] = val;
        if (r - dataStartRow < 100 && val.length > maxCharByCol[idx]) {
          maxCharByCol[idx] = val.length;
        }
      }
    }
    rowsData.push(rowObj);
  }

  columns.forEach((col, idx) => {
    col.width = Math.min(Math.max(maxCharByCol[idx] * 8 + 44, col.type === 'nip' ? 190 : 140), 360);
  });

  // Ekstrak merge sel pada badan tabel (untuk diterjemahkan setelah Row ID tercipta di DB)
  const bodyMerges: Array<{ anchorDataIdx: number; anchorColId: string; rowSpan: number; colSpan: number }> = [];
  for (const m of wsMerges) {
    if (m.s.r < dataStartRow || m.s.r > lastDataRow) continue;
    const mappedColIndices: number[] = [];
    for (let c = m.s.c; c <= m.e.c; c++) {
      const newIdx = excelColToColIdx.get(c);
      if (newIdx !== undefined) mappedColIndices.push(newIdx);
    }
    if (mappedColIndices.length === 0) continue;

    const firstNewCol = mappedColIndices[0];
    const lastNewCol = mappedColIndices[mappedColIndices.length - 1];
    const cSpan = lastNewCol - firstNewCol + 1;
    const endRow = Math.min(lastDataRow, m.e.r);
    const rSpan = endRow - m.s.r + 1;

    if (rSpan > 1 || cSpan > 1) {
      bodyMerges.push({
        anchorDataIdx: m.s.r - dataStartRow,
        anchorColId: columns[firstNewCol].id,
        rowSpan: rSpan,
        colSpan: cSpan
      });
    }
  }

  return {
    sheetNames,
    activeSheet,
    detectedSettings: {
      headerStartRow: h0 + 1,
      headerRowCount: hCount,
      skipNoColumn
    },
    columns,
    rowsData,
    bodyMerges,
    totalRawRows: nonEmptyRows.length
  };
}

export const smartSheetController = {
  // 1. List all SmartSheets
  index: async (req: Request, res: Response) => {
    try {
      const sheets = await prisma.smartSheet.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          _count: {
            select: { rows: true }
          }
        }
      });
      const user = (req as any).session?.user;
      res.render('admin/smart-sheets/index', {
        title: 'Smart Sheets - SIMPEG Cibitung',
        page: 'admin-smart-sheets',
        user,
        isSuperAdmin: user?.role === 'SUPER_ADMIN',
        sheets,
        toast: (req as any).session?.toast || null
      });
    } catch (error) {
      console.error(error);
      res.status(500).send('Error loading smart sheets');
    }
  },

  // 2. Create new SmartSheet (Returns JSON with new slug)
  create: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang dapat membuat spreadsheet.' });
      }

      const { title, description } = req.body;
      const slug = await generateUniqueSheetSlug(title || 'spreadsheet');
      
      const newSheet = await prisma.smartSheet.create({
        data: {
          title: title || 'Spreadsheet Baru',
          description: description || '',
          slug,
          columns: [
            { id: 'col_' + Date.now(), name: 'Kolom Baru', type: 'text', width: 180, isLocked: false, isMasked: false, isCredential: false, requiresAuth: false }
          ],
          createdBy: user?.namaLengkap || 'Super Admin'
        }
      });

      // Buat 30 baris awal kosong
      const initialRows = Array.from({ length: 30 }).map((_, i) => ({
        sheetId: newSheet.id,
        rowIndex: i,
        data: {}
      }));
      await prisma.smartSheetRow.createMany({ data: initialRows });

      res.json({ success: true, slug: newSheet.slug });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ success: false, message: error.message });
    }
  },

  // 3. Delete SmartSheet
  delete: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang dapat menghapus spreadsheet.' });
      }

      await prisma.smartSheet.delete({
        where: { id: req.params.id }
      });
      res.json({ success: true });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ success: false, message: error.message });
    }
  },

  // 3b. Toggle Status (ACTIVE / CLOSED)
  toggleStatus: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        if (req.xhr || req.headers.accept?.includes('application/json')) {
          return res.status(403).json({ success: false, message: 'Hanya Super Admin yang dapat mengubah status spreadsheet.' });
        }
        return res.status(403).send('Hanya Super Admin yang dapat mengubah status spreadsheet.');
      }

      const { id } = req.params;
      const sheet = await prisma.smartSheet.findUnique({ where: { id }, select: { status: true, title: true } });
      if (!sheet) {
        if (req.xhr || req.headers.accept?.includes('application/json')) {
          return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan.' });
        }
        return res.status(404).send('Spreadsheet tidak ditemukan.');
      }

      const newStatus = sheet.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE';
      await prisma.smartSheet.update({
        where: { id },
        data: { status: newStatus }
      });

      // Broadcast real-time status update to all connected tabs
      try {
        updateSheetSocketStatus(id, newStatus);
      } catch (e) {
        console.error('[smartSheetController] Failed to broadcast status:', e);
      }

      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'success',
          message: `Status spreadsheet '${sheet.title}' diubah menjadi: ${newStatus === 'ACTIVE' ? 'DIBUKA' : 'DITUTUP'}`
        };
      }

      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.json({ success: true, status: newStatus });
      }
      return res.redirect(req.headers.referer || '/admin/smart-sheets');
    } catch (error: any) {
      console.error('[smartSheetController.toggleStatus] Error:', error);
      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.status(500).json({ success: false, message: error.message });
      }
      return res.redirect(req.headers.referer || '/admin/smart-sheets');
    }
  },

  // 3c. Update Custom Short Link Slug (Super Admin Only)
  updateSlug: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang dapat mengubah link spreadsheet.' });
      }

      const { id } = req.params;
      const rawSlug = typeof req.body?.slug === 'string' ? req.body.slug : '';
      const cleanSlug = slugifySheetTitle(rawSlug);

      const sheet = await prisma.smartSheet.findUnique({ where: { id }, select: { id: true, slug: true } });
      if (!sheet) {
        return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan.' });
      }

      if (cleanSlug === sheet.slug) {
        return res.json({ success: true, slug: sheet.slug });
      }

      const conflict = await prisma.smartSheet.findFirst({
        where: { slug: cleanSlug, NOT: { id } },
        select: { id: true }
      });
      if (conflict) {
        return res.status(409).json({
          success: false,
          message: `Link "/s/${cleanSlug}" sudah dipakai spreadsheet lain. Silakan gunakan nama link lain.`
        });
      }

      const updated = await prisma.smartSheet.update({
        where: { id },
        data: { slug: cleanSlug },
        select: { slug: true }
      });

      return res.json({ success: true, slug: updated.slug });
    } catch (error: any) {
      console.error('[smartSheetController.updateSlug] Error:', error);
      return res.status(500).json({ success: false, message: error.message });
    }
  },

  // 4. View Grid UI
  viewGrid: async (req: Request, res: Response) => {
    try {
      const { slug } = req.params;
      const isPublicUrl = req.originalUrl.startsWith('/s/') || req.originalUrl.startsWith('/smart-sheet/');
      const queryIdx = req.originalUrl.indexOf('?');
      const querySuffix = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';

      // Redirect fallback jika slug lama dibuka agar link tetap bekerja
      if (slug === 'fdfsdfs-1791517564941') {
        const targetPath = isPublicUrl
          ? `/s/data-tte-kec-cibitung${querySuffix}`
          : `/admin/smart-sheets/data-tte-kec-cibitung${querySuffix}`;
        return res.redirect(301, targetPath);
      }

      const sheet = await prisma.smartSheet.findUnique({
        where: { slug },
        include: {
          rows: {
            orderBy: { rowIndex: 'asc' }
          }
        }
      });

      if (!sheet) {
        // Fallback otomatis untuk link lama yang masih berakhiran timestamp (mis. nama-sheet-1791517564941)
        const legacyMatch = slug.match(/^(.+)-(\d{10,14})$/);
        if (legacyMatch) {
          const cleanCandidate = legacyMatch[1];
          const matched = await prisma.smartSheet.findUnique({
            where: { slug: cleanCandidate },
            select: { slug: true }
          });
          if (matched) {
            const targetPath = isPublicUrl
              ? `/s/${matched.slug}${querySuffix}`
              : `/admin/smart-sheets/${matched.slug}${querySuffix}`;
            return res.redirect(301, targetPath);
          }
        }
        return res.status(404).send('Spreadsheet tidak ditemukan');
      }

      // Redirect path publik lama /smart-sheet/:slug ke shorten link /s/:slug
      if (req.originalUrl.startsWith('/smart-sheet/')) {
        return res.redirect(301, `/s/${sheet.slug}${querySuffix}`);
      }

      // Default Sort: Jika ada kolom unit kerja dan tidak ada merge vertikal antar baris, urutkan berdasarkan Unit Kerja dulu, lalu Pegawai
      const columns = (sheet.columns as any[]) || [];
      const hasRowMerges = Array.isArray((sheet as any).mergedCells) && (sheet as any).mergedCells.some((m: any) => Number(m.rowSpan) > 1);
      const unitCol = columns.find(c => c.id === 'c_unit' || (c.name && c.name.toLowerCase().includes('unit')));
      const pegawaiCol = columns.find(c => c.id === 'c_nama' || (c.name && (c.name.toLowerCase().includes('nama') || c.name.toLowerCase().includes('pegawai'))));

      if (unitCol && !hasRowMerges) {
        sheet.rows.sort((a, b) => {
          const dataA = (a.data as any) || {};
          const dataB = (b.data as any) || {};
          const uA = (dataA[unitCol.id] || '').toString().trim().toLowerCase();
          const uB = (dataB[unitCol.id] || '').toString().trim().toLowerCase();
          const comp = uA.localeCompare(uB, 'id', { numeric: true });
          if (comp !== 0) return comp;
          if (pegawaiCol) {
            const pA = (dataA[pegawaiCol.id] || '').toString().trim().toLowerCase();
            const pB = (dataB[pegawaiCol.id] || '').toString().trim().toLowerCase();
            return pA.localeCompare(pB, 'id', { numeric: true });
          }
          return 0;
        });
      }

      const user = (req as any).session?.user;
      const isSuperAdmin = user?.role === 'SUPER_ADMIN';

      res.render('admin/smart-sheets/grid', { 
        title: sheet.title + ' - Spreadsheet',
        sheet, 
        isSuperAdmin,
        user: user || null
      });
    } catch (error) {
      console.error(error);
      res.status(500).send('Error loading grid');
    }
  },

  // 5. Save Grid Data (Realtime / Autosave Support)
  saveGrid: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { title, description, columns, mergedCells, rows, isFullSync } = req.body;
      const user = (req as any).session?.user;
      const isSuperAdmin = user?.role === 'SUPER_ADMIN';

      const existingSheet = await prisma.smartSheet.findUnique({
        where: { id }
      });
      if (!existingSheet) {
        return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan' });
      }

      // Jika spreadsheet berstatus CLOSED, tolak penyimpanan perubahan data
      if (existingSheet.status === 'CLOSED') {
        return res.status(403).json({
          success: false,
          message: 'Spreadsheet ini telah DITUTUP oleh admin. Pengisian dan perubahan data dinonaktifkan.'
        });
      }

      // HANYA SUPER ADMIN yang diizinkan mengubah metadata, struktur kolom & merge sel
      const allowPublicAddRow = req.body.allowPublicAddRow;
      if (isSuperAdmin && (isFullSync || title !== undefined || description !== undefined || columns !== undefined || mergedCells !== undefined || allowPublicAddRow !== undefined)) {
        const updateSheetData: any = {};
        if (typeof allowPublicAddRow === 'boolean' && allowPublicAddRow !== (existingSheet as any).allowPublicAddRow) {
          updateSheetData.allowPublicAddRow = allowPublicAddRow;
        }
        if (title !== undefined && typeof title === 'string' && title.trim() && title.trim() !== existingSheet.title) {
          updateSheetData.title = title.trim();
        }
        if (description !== undefined) {
          const nextDesc = typeof description === 'string' ? description.trim() : '';
          if (nextDesc !== (existingSheet.description || '')) {
            updateSheetData.description = nextDesc;
          }
        }
        if (columns && Array.isArray(columns)) {
          if (JSON.stringify(columns) !== JSON.stringify(existingSheet.columns)) {
            updateSheetData.columns = columns;
          }
        }
        if (mergedCells !== undefined && Array.isArray(mergedCells)) {
          const cleanMerges = mergedCells
            .filter((m: any) => m && m.anchorRowId && m.anchorColId && (Number(m.rowSpan) > 1 || Number(m.colSpan) > 1))
            .map((m: any) => ({
              id: String(m.id || `m_${m.anchorRowId}_${m.anchorColId}`),
              anchorRowId: String(m.anchorRowId),
              anchorColId: String(m.anchorColId),
              rowSpan: Math.max(1, parseInt(m.rowSpan, 10) || 1),
              colSpan: Math.max(1, parseInt(m.colSpan, 10) || 1)
            }));
          if (JSON.stringify(cleanMerges) !== JSON.stringify(existingSheet.mergedCells || [])) {
            updateSheetData.mergedCells = cleanMerges;
          }
        }

        if (Object.keys(updateSheetData).length > 0) {
          await prisma.smartSheet.update({
            where: { id },
            data: updateSheetData
          });
        }
      }

      // Identifikasi kolom yang dikunci (locked)
      const existingColumns = (existingSheet.columns as any[]) || [];
      const lockedColIds = new Set(
        existingColumns.filter(c => c.isLocked).map(c => c.id)
      );

      // Pembaruan baris data dengan Diffing (hanya fetch baris yang relevan agar hemat RAM & DB I/O)
      if (rows && Array.isArray(rows) && (rows.length > 0 || (isSuperAdmin && isFullSync))) {
        const incomingExistingIds = rows
          .filter(r => r.id && !r.id.startsWith('new_') && !r.id.startsWith('local_') && !r.id.startsWith('cuid_') && r.id.length > 20)
          .map(r => r.id);

        const existingRows = isSuperAdmin && isFullSync
          ? await prisma.smartSheetRow.findMany({ where: { sheetId: id } })
          : incomingExistingIds.length > 0
            ? await prisma.smartSheetRow.findMany({
                where: { sheetId: id, id: { in: incomingExistingIds } }
              })
            : [];

        const oldRowMap = new Map<string, any>();
        existingRows.forEach(r => oldRowMap.set(r.id, r));

        const queries: any[] = [];

        // Jika Super Admin melakukan Full Sync (misal hapus baris), hapus baris yang dihilangkan dari database
        if (isSuperAdmin && isFullSync) {
          const incomingIds = new Set(
            rows
              .filter(r => r.id && !r.id.startsWith('new_') && !r.id.startsWith('local_') && !r.id.startsWith('cuid_'))
              .map(r => r.id)
          );
          const toDeleteRowIds = existingRows
            .filter(r => !incomingIds.has(r.id))
            .map(r => r.id);

          if (toDeleteRowIds.length > 0) {
            queries.push(
              prisma.smartSheetRow.deleteMany({
                where: { id: { in: toDeleteRowIds } }
              })
            );
          }
        }

        for (const r of rows) {
          let rowData = r.data || {};
          const oldRow = r.id ? oldRowMap.get(r.id) : null;

          // Jika BUKAN Super Admin, lindungi kolom yang terkunci dari manipulasi
          if (!isSuperAdmin && oldRow) {
            const oldData = (oldRow.data as any) || {};
            lockedColIds.forEach(colId => {
              if (oldData[colId] !== undefined) {
                rowData[colId] = oldData[colId];
              }
            });
          }

          if (r.id && !r.id.startsWith('new_') && !r.id.startsWith('cuid_') && r.id.length > 20) {
            if (oldRow) {
              const dataChanged = JSON.stringify(rowData) !== JSON.stringify(oldRow.data);
              const indexChanged = r.rowIndex !== undefined && r.rowIndex !== oldRow.rowIndex;
              if (!dataChanged && !indexChanged) {
                continue; // Baris ini tidak berubah sama sekali, lewati!
              }
            }

            const updatedByName = user?.namaLengkap || (isSuperAdmin ? 'Super Admin' : 'Publik');
            const targetRowIndex = r.rowIndex !== undefined ? r.rowIndex : (oldRow?.rowIndex || 0);

            if (isSuperAdmin && isFullSync) {
              // Jika Super Admin melakukan full sync (hapus kolom atau reset urutan), update utuh
              queries.push(
                prisma.smartSheetRow.update({
                  where: { id: r.id },
                  data: { 
                    data: rowData, 
                    rowIndex: targetRowIndex,
                    lastUpdatedAt: new Date(),
                    lastUpdatedBy: updatedByName
                  }
                })
              );
            } else {
              // ATOMIC POSTGRESQL JSONB MERGE:
              // Shallow merge atomik di level engine database ("data" = "data"::jsonb || $jsonDelta::jsonb)
              // Menjamin 100% tidak ada kolom yang saling menimpa jika dua orang mengedit baris yang sama berbarengan!
              const jsonDelta = JSON.stringify(rowData);
              queries.push(
                prisma.$executeRaw`
                  UPDATE "SmartSheetRow"
                  SET "data" = "data"::jsonb || ${jsonDelta}::jsonb,
                      "rowIndex" = ${targetRowIndex},
                      "lastUpdatedAt" = NOW(),
                      "lastUpdatedBy" = ${updatedByName}
                  WHERE "id" = ${r.id}
                `
              );
            }
          } else if (isSuperAdmin || (existingSheet as any).allowPublicAddRow || (r.data && Object.keys(r.data).some(k => r.data[k]))) {
            // Tambah baris baru jika Super Admin atau jika publik mengisi baris baru yang memiliki data
            queries.push(
              prisma.smartSheetRow.create({
                data: {
                  sheetId: id,
                  rowIndex: r.rowIndex !== undefined ? r.rowIndex : 0,
                  data: rowData,
                  lastUpdatedBy: user?.namaLengkap || (isSuperAdmin ? 'Super Admin' : 'Publik')
                }
              })
            );
          }
        }

        if (queries.length > 0) {
          await prisma.$transaction(queries);
        }
      }

      res.json({ success: true, message: 'Data berhasil disimpan' });
    } catch (error: any) {
      console.error('[smartSheetController.saveGrid] Error:', error);
      res.status(500).json({ success: false, message: error.message || 'Gagal menyimpan data' });
    }
  },

  // 6. Upload Berkas ke Sel (Cell File Upload)
  uploadCellFile: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const colId = (req.body?.colId || req.query?.colId) as string;

      if (!req.file) {
        return res.status(400).json({ success: false, message: 'Tidak ada berkas yang dipilih' });
      }

      let finalFilename = req.file.filename;
      let finalDisplayName = req.file.originalname;
      let relSubDir = '';

      if (id) {
        const sheet = await prisma.smartSheet.findUnique({ where: { id }, select: { title: true, status: true, columns: true } });
        if (sheet && sheet.status === 'CLOSED') {
          if (req.file.path && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (e) {}
          }
          return res.status(403).json({
            success: false,
            message: 'Spreadsheet ini telah DITUTUP oleh admin. Pengunggahan berkas dinonaktifkan.'
          });
        }

        const cols = (sheet?.columns as any[]) || [];
        const col = cols.find(c => c.id === colId);

        // 1. Validate allowed extensions & genuine PDF magic bytes if colId provided
        if (col && col.allowedExtensions && col.allowedExtensions.trim() !== '' && col.allowedExtensions.trim() !== '*') {
          const allowed = col.allowedExtensions
            .split(',')
            .map((e: string) => e.trim().toLowerCase())
            .filter(Boolean)
            .map((e: string) => (e.startsWith('.') ? e : '.' + e));
          const originalExt = '.' + (req.file.originalname.split('.').pop() || '').toLowerCase();
          if (!allowed.includes(originalExt)) {
            if (req.file.path && fs.existsSync(req.file.path)) {
              try { fs.unlinkSync(req.file.path); } catch (e) {}
            }
            return res.status(400).json({
              success: false,
              message: `Format file ${originalExt} tidak diizinkan. Ekstensi yang diperbolehkan: ${col.allowedExtensions}`
            });
          }

          if (originalExt === '.pdf' && !isGenuinePdfMulterFile(req.file)) {
            if (req.file.path && fs.existsSync(req.file.path)) {
              try { fs.unlinkSync(req.file.path); } catch (e) {}
            }
            return res.status(400).json({
              success: false,
              message: 'Berkas bukan dokumen PDF yang valid. Pastikan file benar-benar berformat PDF.'
            });
          }
        }

        // 2. Generate clean filename according to pattern or clean original name (TANPA PENOMORAN DEFAULT)
        let rowData: Record<string, any> = {};
        if (req.body?.rowData) {
          try {
            rowData = typeof req.body.rowData === 'string' ? JSON.parse(req.body.rowData) : req.body.rowData;
          } catch (e) {
            rowData = {};
          }
        }

        const pattern = (col?.fileNamingPattern || col?.renamePattern || '').trim();
        const cleanTargetFilename = generateSmartSheetFileName(req.file.originalname, pattern, cols, rowData, colId);

        const rawTitle = (sheet?.title || id || 'sheet').trim();
        const folderSlug = rawTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 60) || `sheet-${id}`;
        relSubDir = `smartsheet/${folderSlug}`;
        const uploadDir = path.join(path.dirname(req.file.path), 'smartsheet', folderSlug);
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }
        let destFilename = cleanTargetFilename;
        let destPath = path.join(uploadDir, destFilename);

        // Hanya jika file fisik dengan nama persis sama sudah ada dan bukan dari upload ini,
        // berikan nomor duplicate (1), (2) agar tidak saling menimpa
        if (fs.existsSync(destPath) && destPath !== req.file.path) {
          const ext = path.extname(cleanTargetFilename);
          const base = path.basename(cleanTargetFilename, ext);
          let counter = 1;
          while (fs.existsSync(destPath) && destPath !== req.file.path) {
            destFilename = `${base} (${counter})${ext}`;
            destPath = path.join(uploadDir, destFilename);
            counter++;
          }
        }

        try {
          fs.renameSync(req.file.path, destPath);
          finalFilename = destFilename;
          finalDisplayName = destFilename;
        } catch (renameErr) {
          console.warn('[smartSheetController] Auto-rename error:', renameErr);
          relSubDir = '';
        }
      }

      const fileUrl = relSubDir ? `/uploads/${relSubDir}/${finalFilename}` : `/uploads/${finalFilename}`;
      const fileName = finalDisplayName;

      res.json({
        success: true,
        fileUrl,
        fileName
      });
    } catch (error: any) {
      console.error('[smartSheetController.uploadCellFile] Error:', error);
      res.status(500).json({ success: false, message: 'Gagal mengunggah berkas' });
    }
  },

  // 6b. Rename Berkas Sel (Rename File)
  renameCellFile: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { fileUrl, newName } = req.body;

      if (!fileUrl || !newName || !newName.trim()) {
        return res.status(400).json({ success: false, message: 'URL berkas dan nama baru wajib diisi.' });
      }

      if (id) {
        const sheet = await prisma.smartSheet.findUnique({ where: { id }, select: { status: true } });
        if (sheet && sheet.status === 'CLOSED') {
          return res.status(403).json({ success: false, message: 'Spreadsheet ini telah DITUTUP oleh admin.' });
        }
      }

      const oldFilename = path.basename(fileUrl);
      const uploadDir = path.join(process.cwd(), 'public', 'uploads');
      const oldFilePath = path.join(uploadDir, oldFilename);

      if (!fs.existsSync(oldFilePath)) {
        return res.status(404).json({ success: false, message: 'Berkas fisik tidak ditemukan di server.' });
      }

      const ext = path.extname(oldFilename);
      let cleanNewBase = path.basename(newName.trim(), ext)
        .replace(/[\/\\:\*\?"<>\|\r\n\t]/g, '_')
        .replace(/[\s]+/g, '_')
        .replace(/[^a-zA-Z0-9-_\.]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
      if (!cleanNewBase) cleanNewBase = 'BERKAS';

      let targetFilename = `${cleanNewBase}${ext}`;
      let targetPath = path.join(uploadDir, targetFilename);

      if (fs.existsSync(targetPath) && targetPath !== oldFilePath) {
        let counter = 1;
        while (fs.existsSync(targetPath) && targetPath !== oldFilePath) {
          targetFilename = `${cleanNewBase} (${counter})${ext}`;
          targetPath = path.join(uploadDir, targetFilename);
          counter++;
        }
      }

      fs.renameSync(oldFilePath, targetPath);

      return res.json({
        success: true,
        newFileUrl: `/uploads/${targetFilename}`,
        newFileName: targetFilename
      });
    } catch (err: any) {
      console.error('[smartSheetController.renameCellFile] Error:', err);
      return res.status(500).json({ success: false, message: 'Gagal mengubah nama berkas.' });
    }
  },

  // 7. Import Pegawai / Unit Kerja dari Database Internal
  importData: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang diizinkan melakukan import data.' });
      }

      const { id } = req.params;
      const { source, mode, selectedFields } = req.body; // source: 'PEGAWAI' | 'UNIT', mode: 'append' | 'replace'

      const sheet = await prisma.smartSheet.findUnique({
        where: { id },
        include: { rows: true }
      });
      if (!sheet) return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan' });
      if (sheet.status === 'CLOSED') {
        return res.status(403).json({
          success: false,
          message: 'Spreadsheet ini sedang DITUTUP. Buka kembali spreadsheet terlebih dahulu untuk mengimpor data.'
        });
      }

      let currentColumns = (sheet.columns as any[]) || [];

      // Jika spreadsheet masih berupa sheet default (hanya 1 kolom bernama "Kolom Baru") dan belum ada baris atau mode replace:
      if (currentColumns.length === 1 && currentColumns[0].name === 'Kolom Baru' && (mode === 'replace' || sheet.rows.length === 0)) {
        currentColumns = [];
      }

      let importedRows: any[] = [];

      if (source === 'PEGAWAI') {
        const PEGAWAI_FIELD_MAP: Record<string, { colId: string; name: string; type: string; width: number; getValue: (emp: any) => string }> = {
          nip: { colId: 'c_nip', name: 'NIP / Identitas', type: 'nip', width: 200, getValue: emp => emp.nip || '' },
          nama: { colId: 'c_nama', name: 'Nama Pegawai', type: 'text', width: 220, getValue: emp => emp.nama || '' },
          unit: { colId: 'c_unit', name: 'Unit Kerja', type: 'text', width: 220, getValue: emp => emp.unit?.namaUnit || '-' },
          jabatan: { colId: 'c_jabatan', name: 'Jabatan', type: 'text', width: 170, getValue: emp => emp.jabatan || '-' },
          statusKepegawaian: { colId: 'c_status_pegawai', name: 'Status Kepegawaian', type: 'text', width: 160, getValue: emp => emp.statusKepegawaian || '-' },
          nik: { colId: 'c_nik', name: 'NIK', type: 'text', width: 180, getValue: emp => emp.nik || '-' },
          noHp: { colId: 'c_no_hp', name: 'No HP / WhatsApp', type: 'text', width: 160, getValue: emp => emp.noHp || '-' },
          npwp: { colId: 'c_npwp', name: 'NPWP', type: 'text', width: 180, getValue: emp => emp.npwp || '-' }
        };

        const activeFieldKeys: string[] = (Array.isArray(selectedFields) && selectedFields.length > 0)
          ? selectedFields.filter(f => PEGAWAI_FIELD_MAP[f])
          : ['nip', 'nama', 'unit', 'jabatan', 'statusKepegawaian'];

        if (activeFieldKeys.length === 0) {
          return res.status(400).json({ success: false, message: 'Pilih minimal 1 atribut kolom pegawai' });
        }

        const employees = await prisma.employee.findMany({
          where: { aktif: true },
          include: { unit: true }
        });

        // Urutkan default: Unit Kerja (A-Z) dulu, kemudian Nama Pegawai (A-Z)
        employees.sort((a, b) => {
          const uA = (a.unit?.namaUnit || '').trim().toLowerCase();
          const uB = (b.unit?.namaUnit || '').trim().toLowerCase();
          const comp = uA.localeCompare(uB, 'id', { numeric: true });
          if (comp !== 0) return comp;
          return (a.nama || '').trim().toLowerCase().localeCompare((b.nama || '').trim().toLowerCase(), 'id', { numeric: true });
        });

        // Tambahkan kolom yang dipilih jika belum ada di spreadsheet
        for (const fKey of activeFieldKeys) {
          const conf = PEGAWAI_FIELD_MAP[fKey];
          const exists = currentColumns.some(c => c.id === conf.colId || (fKey === 'nip' && c.type === 'nip'));
          if (!exists) {
            currentColumns.push({
              id: conf.colId,
              name: conf.name,
              type: conf.type,
              width: conf.width,
              options: [],
              isLocked: true,
              isCredential: false,
              requiresAuth: false,
              isMasked: false,
              isHidden: false,
              isFrozen: false
            });
          }
        }

        importedRows = employees.map(emp => {
          const rowData: Record<string, any> = {};
          for (const fKey of activeFieldKeys) {
            const conf = PEGAWAI_FIELD_MAP[fKey];
            rowData[conf.colId] = conf.getValue(emp);
          }
          return rowData;
        });

      } else if (source === 'UNIT') {
        const UNIT_FIELD_MAP: Record<string, { colId: string; name: string; type: string; width: number; isLocked: boolean; getValue: (u: any) => string }> = {
          namaUnit: { colId: 'c_unit', name: 'Nama Unit Kerja / Sekolah', type: 'text', width: 250, isLocked: true, getValue: u => u.namaUnit || '' },
          jenjang: { colId: 'c_jenjang', name: 'Jenjang', type: 'text', width: 110, isLocked: true, getValue: u => u.jenjang || '-' },
          kategori: { colId: 'c_kategori', name: 'Kategori', type: 'text', width: 120, isLocked: true, getValue: u => u.kategori || '-' },
          kepalaSekolah: { colId: 'c_kepsek', name: 'Kepala Sekolah', type: 'text', width: 200, isLocked: false, getValue: u => u.kepalaSekolah || '-' },
          nipKepalaSekolah: { colId: 'c_nip_kepsek', name: 'NIP Kepala Sekolah', type: 'nip', width: 200, isLocked: false, getValue: u => u.nipKepalaSekolah || '-' },
          kontakKepalaSekolah: { colId: 'c_kontak_kepsek', name: 'Kontak Kepala Sekolah', type: 'text', width: 170, isLocked: false, getValue: u => u.kontakKepalaSekolah || '-' },
          operatorSekolah: { colId: 'c_operator', name: 'Operator Sekolah', type: 'text', width: 190, isLocked: false, getValue: u => u.operatorSekolah || '-' },
          kontakOperator: { colId: 'c_kontak_operator', name: 'Kontak Operator', type: 'text', width: 170, isLocked: false, getValue: u => u.kontakOperator || '-' }
        };

        const activeFieldKeys: string[] = (Array.isArray(selectedFields) && selectedFields.length > 0)
          ? selectedFields.filter(f => UNIT_FIELD_MAP[f])
          : ['namaUnit', 'jenjang', 'kategori', 'kepalaSekolah', 'nipKepalaSekolah'];

        if (activeFieldKeys.length === 0) {
          return res.status(400).json({ success: false, message: 'Pilih minimal 1 atribut kolom unit kerja' });
        }

        const units = await prisma.unit.findMany({
          orderBy: { namaUnit: 'asc' }
        });

        for (const fKey of activeFieldKeys) {
          const conf = UNIT_FIELD_MAP[fKey];
          const exists = currentColumns.some(c => c.id === conf.colId);
          if (!exists) {
            currentColumns.push({
              id: conf.colId,
              name: conf.name,
              type: conf.type,
              width: conf.width,
              options: [],
              isLocked: conf.isLocked,
              isCredential: false,
              requiresAuth: false,
              isMasked: false,
              isHidden: false,
              isFrozen: false
            });
          }
        }

        importedRows = units.map(u => {
          const rowData: Record<string, any> = {};
          for (const fKey of activeFieldKeys) {
            const conf = UNIT_FIELD_MAP[fKey];
            rowData[conf.colId] = conf.getValue(u);
          }
          return rowData;
        });
      } else {
        return res.status(400).json({ success: false, message: 'Sumber data import tidak valid' });
      }

      // Hapus baris lama jika mode replace
      if (mode === 'replace') {
        await prisma.smartSheetRow.deleteMany({ where: { sheetId: id } });
      }

      const startIndex = mode === 'replace' ? 0 : sheet.rows.length;
      const rowsToCreate = importedRows.map((data, idx) => ({
        sheetId: id,
        rowIndex: startIndex + idx,
        data,
        lastUpdatedBy: user?.namaLengkap || 'Super Admin'
      }));

      await prisma.$transaction([
        prisma.smartSheet.update({
          where: { id },
          data: { columns: currentColumns }
        }),
        prisma.smartSheetRow.createMany({ data: rowsToCreate })
      ]);

      res.json({
        success: true,
        count: rowsToCreate.length,
        message: `Berhasil mengimpor ${rowsToCreate.length} data.`
      });
    } catch (error: any) {
      console.error('[smartSheetController.importData] Error:', error);
      res.status(500).json({ success: false, message: error.message || 'Gagal import data' });
    }
  },

  // 7b. Preview Upload File Excel (.xlsx / .xls / .csv)
  previewExcelImport: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang diizinkan mengunggah Excel.' });
      }

      const file = (req as any).file;
      if (!file || !file.buffer) {
        return res.status(400).json({ success: false, message: 'Pilih file Excel (.xlsx, .xls, atau .csv) terlebih dahulu.' });
      }

      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName.trim() ? req.body.sheetName.trim() : undefined;
      const rawStartRow = parseInt(String(req.body.headerStartRow || ''), 10);
      const headerStartRow = !isNaN(rawStartRow) && rawStartRow >= 1 ? rawStartRow : 'auto';
      const rawHeaderRows = parseInt(String(req.body.headerRowCount || ''), 10);
      const headerRowCount = (rawHeaderRows === 1 || rawHeaderRows === 2) ? rawHeaderRows : 'auto';
      const skipNoColumn = req.body.skipNoColumn === 'true'
        ? true
        : req.body.skipNoColumn === 'false'
          ? false
          : 'auto';

      const parsed = parseExcelWorkbookToSmartSheet(file.buffer, {
        sheetName,
        headerStartRow,
        headerRowCount,
        skipNoColumn
      });

      const previewRows = parsed.rowsData.slice(0, 8).map((rowObj, idx) => ({
        rowNumber: idx + 1,
        values: parsed.columns.map(c => rowObj[c.id] || '')
      }));

      res.json({
        success: true,
        sheetNames: parsed.sheetNames,
        activeSheet: parsed.activeSheet,
        detectedSettings: parsed.detectedSettings,
        colCount: parsed.columns.length,
        rowCount: parsed.rowsData.length,
        mergeCount: parsed.bodyMerges.length,
        columnsPreview: parsed.columns.map(c => ({
          id: c.id,
          name: c.name,
          groupName: c.groupName || '',
          type: c.type
        })),
        rowsPreview: previewRows
      });
    } catch (error: any) {
      console.error('[smartSheetController.previewExcelImport] Error:', error);
      res.status(400).json({ success: false, message: error.message || 'Gagal membaca file Excel' });
    }
  },

  // 7c. Upload & Buat Baru atau Gantikan Seluruh Tabel dengan Data dari File Excel
  importExcel: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang diizinkan mengunggah Excel.' });
      }

      const file = (req as any).file;
      if (!file || !file.buffer) {
        return res.status(400).json({ success: false, message: 'File Excel tidak ditemukan.' });
      }

      const rawTargetId = typeof req.body.targetSheetId === 'string' && req.body.targetSheetId.trim()
        ? req.body.targetSheetId.trim()
        : (req.params.id || 'NEW');
      const isNewSheet = rawTargetId === 'NEW';

      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName.trim() ? req.body.sheetName.trim() : undefined;
      const rawStartRow = parseInt(String(req.body.headerStartRow || ''), 10);
      const headerStartRow = !isNaN(rawStartRow) && rawStartRow >= 1 ? rawStartRow : 'auto';
      const rawHeaderRows = parseInt(String(req.body.headerRowCount || ''), 10);
      const headerRowCount = (rawHeaderRows === 1 || rawHeaderRows === 2) ? rawHeaderRows : 'auto';
      const skipNoColumn = req.body.skipNoColumn === 'true'
        ? true
        : req.body.skipNoColumn === 'false'
          ? false
          : 'auto';

      const parsed = parseExcelWorkbookToSmartSheet(file.buffer, {
        sheetName,
        headerStartRow,
        headerRowCount,
        skipNoColumn
      });

      const updatedByName = user?.namaLengkap || 'Super Admin';

      const insertRowsAndMerges = async (tx: any, targetId: string) => {
        if (parsed.rowsData.length > 0) {
          const CHUNK_SIZE = 1000;
          for (let offset = 0; offset < parsed.rowsData.length; offset += CHUNK_SIZE) {
            const slice = parsed.rowsData.slice(offset, offset + CHUNK_SIZE);
            await tx.smartSheetRow.createMany({
              data: slice.map((data, idx) => ({
                sheetId: targetId,
                rowIndex: offset + idx,
                data,
                lastUpdatedBy: updatedByName
              }))
            });
          }
        }

        const insertedRows = await tx.smartSheetRow.findMany({
          where: { sheetId: targetId },
          orderBy: { rowIndex: 'asc' },
          select: { id: true, rowIndex: true, data: true }
        });

        let cleanMerges: any[] = [];
        if (parsed.bodyMerges.length > 0 && insertedRows.length > 0) {
          const idxToRowId = new Map<number, string>();
          insertedRows.forEach((r: any) => idxToRowId.set(r.rowIndex, r.id));

          cleanMerges = parsed.bodyMerges
            .map(m => {
              const anchorRowId = idxToRowId.get(m.anchorDataIdx);
              if (!anchorRowId) return null;
              return {
                id: `m_${anchorRowId}_${m.anchorColId}`,
                anchorRowId,
                anchorColId: m.anchorColId,
                rowSpan: m.rowSpan,
                colSpan: m.colSpan
              };
            })
            .filter(Boolean);
        }

        return { insertedRows, cleanMerges };
      };

      if (isNewSheet) {
        const defaultTitle = path.basename(file.originalname || 'Spreadsheet Excel', path.extname(file.originalname || '')).trim() || 'Spreadsheet Excel';
        const title = (typeof req.body.title === 'string' && req.body.title.trim()) ? req.body.title.trim() : defaultTitle;
        const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
        const slug = await generateUniqueSheetSlug(title);

        const created = await prisma.$transaction(async (tx) => {
          const newSheet = await tx.smartSheet.create({
            data: {
              title,
              description,
              slug,
              columns: parsed.columns,
              createdBy: updatedByName
            }
          });

          const { insertedRows, cleanMerges } = await insertRowsAndMerges(tx, newSheet.id);
          if (cleanMerges.length > 0) {
            await tx.smartSheet.update({
              where: { id: newSheet.id },
              data: { mergedCells: cleanMerges }
            });
          }
          return { newSheet, insertedRows, cleanMerges };
        });

        return res.json({
          success: true,
          slug: created.newSheet.slug,
          colCount: parsed.columns.length,
          rowCount: created.insertedRows.length,
          mergeCount: created.cleanMerges.length
        });
      }

      const sheet = await prisma.smartSheet.findUnique({
        where: { id: rawTargetId },
        include: { rows: { orderBy: { rowIndex: 'asc' } } }
      });
      if (!sheet) {
        return res.status(404).json({ success: false, message: 'Spreadsheet tujuan tidak ditemukan.' });
      }
      if (sheet.status === 'CLOSED') {
        return res.status(403).json({
          success: false,
          message: 'Spreadsheet tujuan sedang DITUTUP. Buka kembali terlebih dahulu sebelum mengunggah Excel.'
        });
      }

      const now = new Date();
      try {
        await prisma.smartSheetVersion.create({
          data: {
            sheetId: sheet.id,
            label: `Sebelum Upload Excel (${now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })})`,
            description: `Backup (${sheet.rows.length} baris) sebelum diganti "${file.originalname}"`,
            rowCount: sheet.rows.length,
            columnsSnapshot: sheet.columns as any,
            rowsSnapshot: sheet.rows.map(r => ({ id: r.id, rowIndex: r.rowIndex, data: r.data })),
            createdBy: user?.namaLengkap || 'Sistem (Safety Backup)'
          }
        });
      } catch (snapErr) {
        console.warn('[smartSheetController.importExcel] Safety backup skipped:', snapErr);
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.smartSheetRow.deleteMany({
          where: { sheetId: sheet.id }
        });

        const { insertedRows, cleanMerges } = await insertRowsAndMerges(tx, sheet.id);
        await tx.smartSheet.update({
          where: { id: sheet.id },
          data: {
            columns: parsed.columns,
            mergedCells: cleanMerges
          }
        });

        return { insertedRows, cleanMerges };
      });

      try {
        broadcastFullSheetSync(
          sheet.id,
          parsed.columns,
          result.insertedRows,
          result.cleanMerges,
          updatedByName
        );
      } catch (sockErr) {
        console.warn('[smartSheetController.importExcel] Socket sync warning:', sockErr);
      }

      res.json({
        success: true,
        slug: sheet.slug,
        colCount: parsed.columns.length,
        rowCount: result.insertedRows.length,
        mergeCount: result.cleanMerges.length
      });
    } catch (error: any) {
      console.error('[smartSheetController.importExcel] Error:', error);
      res.status(400).json({ success: false, message: error.message || 'Gagal mengimpor data dari Excel' });
    }
  },

  // 7. Export SmartSheet to Excel (.xlsx) for Admin
  exportXlsx: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).send('Akses ditolak: Hanya Super Admin yang dapat mendownload tabel spreadsheet.');
      }

      const { id } = req.params;
      const sheet = await prisma.smartSheet.findFirst({
        where: {
          OR: [
            { id },
            { slug: id }
          ]
        },
        include: {
          rows: {
            orderBy: { rowIndex: 'asc' }
          }
        }
      });

      if (!sheet) {
        return res.status(404).send('Spreadsheet tidak ditemukan');
      }

      const columns = ((sheet.columns as any[]) || []).filter(c => c && c.id);

      // Default Sort: Jika ada kolom unit kerja dan tidak ada merge vertikal antar baris, urutkan sama seperti di grid view
      const hasRowMerges = Array.isArray((sheet as any).mergedCells) && (sheet as any).mergedCells.some((m: any) => Number(m.rowSpan) > 1);
      const unitCol = columns.find(c => c.id === 'c_unit' || (c.name && c.name.toLowerCase().includes('unit')));
      const pegawaiCol = columns.find(c => c.id === 'c_nama' || (c.name && (c.name.toLowerCase().includes('nama') || c.name.toLowerCase().includes('pegawai'))));

      if (unitCol && !hasRowMerges) {
        sheet.rows.sort((a, b) => {
          const dataA = (a.data as any) || {};
          const dataB = (b.data as any) || {};
          const uA = (dataA[unitCol.id] || '').toString().trim().toLowerCase();
          const uB = (dataB[unitCol.id] || '').toString().trim().toLowerCase();
          const comp = uA.localeCompare(uB, 'id', { numeric: true });
          if (comp !== 0) return comp;
          if (pegawaiCol) {
            const pA = (dataA[pegawaiCol.id] || '').toString().trim().toLowerCase();
            const pB = (dataB[pegawaiCol.id] || '').toString().trim().toLowerCase();
            return pA.localeCompare(pB, 'id', { numeric: true });
          }
          return 0;
        });
      }

      // Baris Header (dukung header grup / sub-kolom 2 tingkat jika ada groupName)
      const hasHeaderGroups = columns.some(c => c.groupName && String(c.groupName).trim() !== '');
      const merges: XLSX.Range[] = [];
      let headerRows: any[][];

      if (hasHeaderGroups) {
        const row0: any[] = ['No'];
        const row1: any[] = [''];
        merges.push({ s: { r: 0, c: 0 }, e: { r: 1, c: 0 } });

        let idx = 0;
        while (idx < columns.length) {
          const grp = columns[idx].groupName ? String(columns[idx].groupName).trim() : '';
          if (grp) {
            let span = 1;
            while (
              idx + span < columns.length &&
              (columns[idx + span].groupName ? String(columns[idx + span].groupName).trim() : '') === grp
            ) {
              span++;
            }
            for (let k = 0; k < span; k++) {
              row0.push(k === 0 ? grp : '');
              row1.push(columns[idx + k].name || 'Kolom');
            }
            if (span > 1) {
              merges.push({ s: { r: 0, c: 1 + idx }, e: { r: 0, c: 1 + idx + span - 1 } });
            }
            idx += span;
          } else {
            row0.push(columns[idx].name || 'Kolom');
            row1.push('');
            merges.push({ s: { r: 0, c: 1 + idx }, e: { r: 1, c: 1 + idx } });
            idx++;
          }
        }
        headerRows = [row0, row1];
      } else {
        headerRows = [['No', ...columns.map(c => c.name || 'Kolom')]];
      }

      // Data Baris
      const rowsData = sheet.rows.map((row, idx) => {
        const d = (row.data as any) || {};
        return [
          idx + 1,
          ...columns.map(c => {
            const val = d[c.id];
            if (val === undefined || val === null) return '';
            return String(val);
          })
        ];
      });

      // Merge sel di badan tabel (ws['!merges'])
      const rowOffset = headerRows.length;
      const bodyMerges = Array.isArray((sheet as any).mergedCells) ? (sheet as any).mergedCells : [];
      if (bodyMerges.length > 0) {
        const rowIdxMap = new Map<string, number>();
        sheet.rows.forEach((r, i) => rowIdxMap.set(r.id, i));
        const colIdxMap = new Map<string, number>();
        columns.forEach((c, i) => colIdxMap.set(c.id, i));

        for (const m of bodyMerges) {
          const r0 = rowIdxMap.get(m.anchorRowId);
          const c0 = colIdxMap.get(m.anchorColId);
          if (r0 === undefined || c0 === undefined) continue;
          const rSpan = Math.max(1, parseInt(m.rowSpan, 10) || 1);
          const cSpan = Math.max(1, parseInt(m.colSpan, 10) || 1);
          if (rSpan > 1 || cSpan > 1) {
            const maxR = Math.min(sheet.rows.length - 1, r0 + rSpan - 1);
            const maxC = Math.min(columns.length - 1, c0 + cSpan - 1);
            merges.push({
              s: { r: rowOffset + r0, c: 1 + c0 },
              e: { r: rowOffset + maxR, c: 1 + maxC }
            });
          }
        }
      }

      const aoa = [...headerRows, ...rowsData];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      if (merges.length > 0) {
        ws['!merges'] = merges;
      }

      // Otomatis hitung lebar kolom
      const colWidths = [
        { wch: 6 }, // Kolom No
        ...columns.map((c, colIdx) => {
          let maxLen = (c.name || '').length;
          for (const r of rowsData) {
            const cellLen = String(r[colIdx + 1] || '').length;
            if (cellLen > maxLen) maxLen = cellLen;
          }
          return { wch: Math.min(Math.max(maxLen + 4, 14), 60) };
        })
      ];
      ws['!cols'] = colWidths;

      const wb = XLSX.utils.book_new();
      const safeSheetTitle = (sheet.title || 'Data').substring(0, 31).replace(/[:\\\/\?\*\[\]]/g, '_');
      XLSX.utils.book_append_sheet(wb, ws, safeSheetTitle);

      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const safeFilename = (sheet.title || 'smart_sheet')
        .trim()
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/_+/g, '_');

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.xlsx"`);
      res.send(buffer);
    } catch (error: any) {
      console.error('[smartSheetController.exportXlsx] Error:', error);
      res.status(500).send('Gagal mengekspor data ke Excel');
    }
  },

  // 8. List Versions
  listVersions: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const sheet = await prisma.smartSheet.findFirst({
        where: { OR: [{ id }, { slug: id }] },
        select: { id: true, title: true, slug: true }
      });
      if (!sheet) return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan' });

      const versions: any[] = [];
      const backupDir = '/var/backups/smart-sheets';

      // 1. Ambil dari file backup server jika ada (.json maupun .json.gz)
      if (fs.existsSync(backupDir)) {
        const files = fs.readdirSync(backupDir).filter(
          f => f.startsWith(`sheet_${sheet.slug}_`) && (f.endsWith('.json') || f.endsWith('.json.gz'))
        );
        for (const file of files) {
          try {
            const fPath = path.join(backupDir, file);
            const stat = fs.statSync(fPath);
            const cleanName = file.replace(`sheet_${sheet.slug}_`, '').replace(/\.json(\.gz)?$/, '');
            const parts = cleanName.split('_');
            const datePart = parts[0];
            const timePart = parts[1] || '0000';
            const formattedTime = `${timePart.substring(0, 2)}:${timePart.substring(2, 4)}`;

            versions.push({
              id: 'file_' + file,
              type: 'file',
              filename: file,
              label: `Snapshot Jam ${formattedTime} WIB`,
              description: `Cadangan Otomatis (${datePart} • ${(stat.size / 1024).toFixed(0)} KB)`,
              createdBy: 'Sistem (Server Auto-Backup)',
              createdAt: stat.mtime.toISOString(),
              size: stat.size
            });
          } catch (e) {}
        }
      }

      // 2. Ambil dari database SmartSheetVersion
      try {
        const dbVersions = await prisma.smartSheetVersion.findMany({
          where: { sheetId: sheet.id },
          select: {
            id: true,
            label: true,
            description: true,
            rowCount: true,
            createdBy: true,
            createdAt: true
          },
          orderBy: { createdAt: 'desc' },
          take: 60
        });

        dbVersions.forEach(v => {
          versions.push({
            id: v.id,
            type: 'db',
            label: v.label,
            description: v.description,
            rowCount: v.rowCount,
            createdBy: v.createdBy,
            createdAt: v.createdAt.toISOString()
          });
        });
      } catch (e) {}

      // Urutkan dari yang terbaru
      versions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      res.json({ success: true, versions });
    } catch (error: any) {
      console.error('[smartSheetController.listVersions] Error:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  },

  // 9. Get Single Version Detail (Full Snapshot for Preview)
  getVersionDetail: async (req: Request, res: Response) => {
    try {
      const { id, versionId } = req.params;
      if (versionId.startsWith('file_')) {
        const filename = path.basename(versionId.replace('file_', ''));
        const fPath = path.join('/var/backups/smart-sheets', filename);
        if (!fs.existsSync(fPath)) {
          return res.status(404).json({ success: false, message: 'File backup tidak ditemukan' });
        }
        const fileContent = readBackupFileJson(fPath);
        return res.json({
          success: true,
          version: {
            id: versionId,
            label: filename,
            createdAt: fileContent.savedAt || fileContent.backupTimestamp,
            columnsSnapshot: fileContent.columns,
            rowsSnapshot: fileContent.rows
          }
        });
      }

      const version = await prisma.smartSheetVersion.findUnique({
        where: { id: versionId }
      });
      if (!version) return res.status(404).json({ success: false, message: 'Versi tidak ditemukan' });

      res.json({ success: true, version });
    } catch (error: any) {
      console.error('[smartSheetController.getVersionDetail] Error:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  },

  // 10. Create Manual Version Snapshot
  createVersion: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { label } = req.body;
      const user = (req as any).session?.user;

      const sheet = await prisma.smartSheet.findFirst({
        where: { OR: [{ id }, { slug: id }] },
        include: { rows: { orderBy: { rowIndex: 'asc' } } }
      });
      if (!sheet) return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan' });

      let filledCount = 0;
      sheet.rows.forEach(r => {
        const d = (r.data as any) || {};
        if (Object.values(d).some(v => v !== null && v !== undefined && String(v).trim() !== '' && String(v).trim() !== '- Kosong -')) {
          filledCount++;
        }
      });

      const now = new Date();
      const versionLabel = label || `Snapshot Manual (${now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })})`;
      const version = await prisma.smartSheetVersion.create({
        data: {
          sheetId: sheet.id,
          label: versionLabel,
          description: `${sheet.rows.length.toLocaleString('id-ID')} baris • ${filledCount.toLocaleString('id-ID')} terisi`,
          rowCount: sheet.rows.length,
          columnsSnapshot: sheet.columns as any,
          rowsSnapshot: sheet.rows.map(r => ({ id: r.id, rowIndex: r.rowIndex, data: r.data })),
          createdBy: user?.namaLengkap || 'Super Admin'
        }
      });

      // Simpan juga ke file backup
      try {
        const backupDir = '/var/backups/smart-sheets';
        if (fs.existsSync(backupDir)) {
          const pad = (n: number) => String(n).padStart(2, '0');
          const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
          const filepath = path.join(backupDir, `sheet_${sheet.slug}_manual_${timestamp}.json`);
          fs.writeFileSync(filepath, JSON.stringify({
            sheetId: sheet.id,
            title: sheet.title,
            slug: sheet.slug,
            savedAt: now.toISOString(),
            rowCount: sheet.rows.length,
            columns: sheet.columns,
            rows: sheet.rows
          }, null, 2), 'utf8');
        }
      } catch (e) {}

      res.json({ success: true, version });
    } catch (error: any) {
      console.error('[smartSheetController.createVersion] Error:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  },

  // 11. Restore Version (Pulihkan Spreadsheet ke Versi Tertentu)
  restoreVersion: async (req: Request, res: Response) => {
    try {
      const { id, versionId } = req.params;
      const user = (req as any).session?.user;
      if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Hanya Super Admin yang diizinkan memulihkan versi' });
      }

      const sheet = await prisma.smartSheet.findFirst({
        where: { OR: [{ id }, { slug: id }] },
        include: { rows: { orderBy: { rowIndex: 'asc' } } }
      });
      if (!sheet) return res.status(404).json({ success: false, message: 'Spreadsheet tidak ditemukan' });

      let targetColumns: any[] = [];
      let targetRows: any[] = [];
      let versionLabel = '';

      if (versionId.startsWith('file_')) {
        const filename = path.basename(versionId.replace('file_', ''));
        const fPath = path.join('/var/backups/smart-sheets', filename);
        if (!fs.existsSync(fPath)) {
          return res.status(404).json({ success: false, message: 'File backup tidak ditemukan' });
        }
        const fileContent = readBackupFileJson(fPath);
        targetColumns = fileContent.columns || [];
        targetRows = fileContent.rows || [];
        versionLabel = filename;
      } else {
        const targetVersion = await prisma.smartSheetVersion.findUnique({
          where: { id: versionId }
        });
        if (!targetVersion) return res.status(404).json({ success: false, message: 'Versi target tidak ditemukan' });
        targetColumns = targetVersion.columnsSnapshot as any[];
        targetRows = targetVersion.rowsSnapshot as any[];
        versionLabel = targetVersion.label || targetVersion.createdAt.toISOString();
      }

      // 1. Simpan safety snapshot sebelum ditimpa
      const now = new Date();
      try {
        await prisma.smartSheetVersion.create({
          data: {
            sheetId: sheet.id,
            label: `Sebelum Pemulihan (${now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })})`,
            description: `Disimpan otomatis sebelum memulihkan ke "${versionLabel}"`,
            rowCount: sheet.rows.length,
            columnsSnapshot: sheet.columns as any,
            rowsSnapshot: sheet.rows.map(r => ({ id: r.id, rowIndex: r.rowIndex, data: r.data })),
            createdBy: 'Sistem (Safety Backup)'
          }
        });
      } catch (e) {}

      // 2. Pulihkan columns dan rows
      await prisma.$transaction([
        prisma.smartSheet.update({
          where: { id: sheet.id },
          data: { columns: targetColumns }
        }),
        prisma.smartSheetRow.deleteMany({
          where: { sheetId: sheet.id }
        }),
        prisma.smartSheetRow.createMany({
          data: targetRows.map(r => ({
            sheetId: sheet.id,
            rowIndex: r.rowIndex !== undefined ? r.rowIndex : 0,
            data: r.data || {},
            lastUpdatedBy: `Dipulihkan oleh ${user?.namaLengkap || 'Super Admin'}`
          }))
        })
      ]);

      res.json({
        success: true,
        message: `Berhasil memulihkan ke versi "${versionLabel}"`
      });
    } catch (error: any) {
      console.error('[smartSheetController.restoreVersion] Error:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  }
};
