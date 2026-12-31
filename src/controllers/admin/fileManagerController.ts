import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import JSZip from 'jszip';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const archiverMod = require('archiver');
function createZipArchive() {
  if (typeof archiverMod === 'function') return archiverMod('zip', { store: true });
  if (typeof archiverMod?.default === 'function') return archiverMod.default('zip', { store: true });
  if (typeof archiverMod?.ZipArchive === 'function') return new archiverMod.ZipArchive({ store: true });
  throw new Error('Modul archiver tidak mendukung pembuatan arsip ZIP.');
}
import { prisma } from '../../lib/prisma';
function getTenantUploadsDir(subDir?: string, _req?: Request): string {
  const base = path.resolve(process.cwd(), 'public', 'uploads');
  const dir = subDir ? path.join(base, subDir) : base;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getCurrentTenantSlug(_req?: Request): string {
  return 'cibitung';
}

function getKecamatanName(_req?: Request): string {
  return 'Cibitung';
}

function ensureTenantStandardFolders(_req?: Request): string {
  const root = getTenantUploadsDir();
  for (const sub of ['cuti', 'sikawan', 'klarifikasi-absen', 'ncr', 'surat', 'live-chat', 'smartsheet']) {
    getTenantUploadsDir(sub);
  }
  return root;
}

function resolveSafeTenantPath(relPath: string, _req?: Request): { absPath: string; relPath: string } | null {
  const root = getTenantUploadsDir();
  const cleanRel = (relPath || '').replace(/^\/+/, '').replace(/\\/g, '/');
  const absPath = path.resolve(root, cleanRel);
  if (absPath !== root && !absPath.startsWith(root + path.sep)) {
    return null;
  }
  return { absPath, relPath: cleanRel };
}

export interface FileItem {
  filename: string;
  relPath: string;
  originalName: string;
  sizeBytes: number;
  sizeFormatted: string;
  mtime: Date;
  ext: string;
  isDirectory: boolean;
  childCount?: number;
  kategori: 'ekinerja' | 'klarifikasi' | 'absensi' | 'folder' | 'lainnya';
  badgeColor: string;
  kategoriLabel: string;
  pegawaiNama?: string;
  unitNama?: string;
  periode?: string;
  bulanPengajuan: number;
  tahunPengajuan: number;
  bulanPengajuanLabel: string;
  standardFilename?: string;
  relatedId?: string;
  url: string;
}

export interface FolderNode {
  name: string;
  relPath: string;
  fileCount: number;
  children: FolderNode[];
}

const BULAN_NAMES = ['', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function getUploadsDirectory(req?: Request): string {
  return getTenantUploadsDir(undefined, req);
}

function buildFilesRedirect(folderRelPath: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (folderRelPath) params.set('folder', folderRelPath);
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v) params.set(k, v);
    }
  }
  const qs = params.toString();
  return qs ? `/admin/files?${qs}` : '/admin/files';
}

async function buildFolderTree(rootDir: string, currentRel: string = '', depth: number = 0): Promise<FolderNode[]> {
  if (depth > 4) return [];
  const absDir = currentRel ? path.join(rootDir, currentRel) : rootDir;
  let entries: fs.Dirent[] = [];
  try {
    entries = await fs.promises.readdir(absDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const dirs = entries
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const nodes: FolderNode[] = [];
  for (const d of dirs) {
    const relPath = currentRel ? `${currentRel}/${d.name}` : d.name;
    const childAbs = path.join(absDir, d.name);
    let fileCount = 0;
    try {
      const inner = await fs.promises.readdir(childAbs);
      fileCount = inner.filter(n => !n.startsWith('.') && n !== '.gitkeep').length;
    } catch {
      fileCount = 0;
    }
    const children = await buildFolderTree(rootDir, relPath, depth + 1);
    nodes.push({ name: d.name, relPath, fileCount, children });
  }
  return nodes;
}

async function getDbEnrichmentMaps() {
  const [ekinerjaReports, clarifications] = await Promise.all([
    prisma.ekinerjaReport.findMany({
      select: {
        id: true,
        bulan: true,
        tahun: true,
        fileHarianUrl: true,
        fileBulananUrl: true,
        employee: {
          select: {
            nama: true,
            unit: { select: { namaUnit: true } },
          },
        },
      },
    }),
    prisma.clarification.findMany({
      select: {
        id: true,
        tanggalAbsen: true,
        statusPengganti: true,
        fileUrl: true,
        employee: {
          select: {
            nama: true,
            unit: { select: { namaUnit: true } },
          },
        },
      },
    }),
  ]);

  const ekinerjaByBasename = new Map<string, { report: typeof ekinerjaReports[number]; isHarian: boolean }>();
  for (const r of ekinerjaReports) {
    if (r.fileHarianUrl && !r.fileHarianUrl.startsWith('data:')) {
      const base = decodeURIComponent(path.basename(r.fileHarianUrl.split('?')[0]));
      if (base) ekinerjaByBasename.set(base, { report: r, isHarian: true });
    }
    if (r.fileBulananUrl && !r.fileBulananUrl.startsWith('data:')) {
      const base = decodeURIComponent(path.basename(r.fileBulananUrl.split('?')[0]));
      if (base) ekinerjaByBasename.set(base, { report: r, isHarian: false });
    }
  }

  const clarByBasename = new Map<string, typeof clarifications[number]>();
  for (const c of clarifications) {
    if (c.fileUrl && !c.fileUrl.startsWith('data:')) {
      const base = decodeURIComponent(path.basename(c.fileUrl.split('?')[0]));
      if (base) clarByBasename.set(base, c);
    }
  }

  return { ekinerjaByBasename, clarByBasename };
}

function enrichSingleFile(
  entry: string,
  relPath: string,
  stat: fs.Stats,
  ekinerjaByBasename: Map<string, { report: any; isHarian: boolean }>,
  clarByBasename: Map<string, any>
): FileItem {
  const ext = path.extname(entry).toLowerCase();
  let kategori: FileItem['kategori'] = 'lainnya';
  let badgeColor = 'bg-slate-100 text-slate-700 border-slate-200';
  let kategoriLabel = 'Lainnya';
  let pegawaiNama: string | undefined;
  let unitNama: string | undefined;
  let periode: string | undefined;
  let relatedId: string | undefined;
  let bulanPengajuan = 0;
  let tahunPengajuan = 0;
  let bulanPengajuanLabel = '-';
  let standardFilename: string | undefined;

  const matchedEkEntry = ekinerjaByBasename.get(entry);
  if (matchedEkEntry) {
    const matchedEkinerja = matchedEkEntry.report;
    const isHarian = matchedEkEntry.isHarian;
    kategori = 'ekinerja';
    badgeColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
    kategoriLabel = isHarian ? 'E-Kinerja (Harian)' : 'E-Kinerja (Bulanan)';
    pegawaiNama = matchedEkinerja.employee?.nama;
    unitNama = matchedEkinerja.employee?.unit?.namaUnit;
    periode = `${BULAN_NAMES[matchedEkinerja.bulan] || matchedEkinerja.bulan} ${matchedEkinerja.tahun}`;
    bulanPengajuan = matchedEkinerja.bulan;
    tahunPengajuan = matchedEkinerja.tahun;
    bulanPengajuanLabel = `${BULAN_NAMES[matchedEkinerja.bulan] || matchedEkinerja.bulan} ${matchedEkinerja.tahun}`;
    relatedId = matchedEkinerja.id;

    const typeStr = isHarian ? 'HARIAN' : 'BULANAN';
    const bName = (BULAN_NAMES[matchedEkinerja.bulan] || `BULAN ${matchedEkinerja.bulan}`).toUpperCase();
    const cleanNama = (matchedEkinerja.employee?.nama || 'PEGAWAI')
      .replace(/,/g, '')
      .replace(/\./g, ' ')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
    standardFilename = `${typeStr} ${bName} ${cleanNama}${ext}`;
  } else {
    const matchedClar = clarByBasename.get(entry);
    if (matchedClar) {
      kategori = 'klarifikasi';
      badgeColor = 'bg-indigo-50 text-indigo-700 border-indigo-200';
      kategoriLabel = 'Klarifikasi Absen';
      pegawaiNama = matchedClar.employee?.nama;
      unitNama = matchedClar.employee?.unit?.namaUnit;
      periode = matchedClar.tanggalAbsen;
      relatedId = matchedClar.id;

      const dateMatch = matchedClar.tanggalAbsen.match(/(\d{4})[-/](\d{1,2})/);
      if (dateMatch) {
        tahunPengajuan = parseInt(dateMatch[1], 10);
        bulanPengajuan = parseInt(dateMatch[2], 10);
      } else {
        const altMatch = matchedClar.tanggalAbsen.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
        if (altMatch) {
          bulanPengajuan = parseInt(altMatch[2], 10);
          tahunPengajuan = parseInt(altMatch[3], 10);
        } else {
          const fDate = new Date(stat.mtime);
          bulanPengajuan = fDate.getMonth() + 1;
          tahunPengajuan = fDate.getFullYear();
        }
      }
      bulanPengajuanLabel = `${BULAN_NAMES[bulanPengajuan] || bulanPengajuan} ${tahunPengajuan}`;

      const bName = (BULAN_NAMES[bulanPengajuan] || `BULAN ${bulanPengajuan}`).toUpperCase();
      const cleanNama = (matchedClar.employee?.nama || 'PEGAWAI')
        .replace(/,/g, '')
        .replace(/\./g, ' ')
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
      const cleanStatus = (matchedClar.statusPengganti || 'DL').trim().toUpperCase();
      const cleanTgl = (matchedClar.tanggalAbsen || 'TANGGAL').trim().replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ');
      standardFilename = `KLAR ${bName} ${cleanNama} ${cleanStatus} ${cleanTgl}${ext}`;
    } else if (ext === '.xlsx' || ext === '.xls' || ext === '.csv' || entry.toLowerCase().includes('rekap')) {
      kategori = 'absensi';
      badgeColor = 'bg-teal-50 text-teal-700 border-teal-200';
      kategoriLabel = 'Rekap Absensi / Excel';

      const fDate = new Date(stat.mtime);
      bulanPengajuan = fDate.getMonth() + 1;
      tahunPengajuan = fDate.getFullYear();
      bulanPengajuanLabel = `${BULAN_NAMES[bulanPengajuan]} ${tahunPengajuan}`;
    } else {
      const fDate = new Date(stat.mtime);
      bulanPengajuan = fDate.getMonth() + 1;
      tahunPengajuan = fDate.getFullYear();
      bulanPengajuanLabel = `${BULAN_NAMES[bulanPengajuan]} ${tahunPengajuan}`;
    }
  }

  let originalName = entry;
  if (/^\d{13}-\d+-/.test(entry)) {
    originalName = entry.replace(/^\d{13}-\d+-/, '');
  } else if (/^\d{13}-/.test(entry)) {
    originalName = entry.replace(/^\d{13}-/, '');
  }

  return {
    filename: entry,
    relPath,
    originalName,
    sizeBytes: stat.size,
    sizeFormatted: formatBytes(stat.size),
    mtime: stat.mtime,
    ext,
    isDirectory: false,
    kategori,
    badgeColor,
    kategoriLabel,
    pegawaiNama,
    unitNama,
    periode,
    bulanPengajuan,
    tahunPengajuan,
    bulanPengajuanLabel,
    standardFilename,
    relatedId,
    url: `/uploads/${relPath.split('/').map(encodeURIComponent).join('/')}`,
  };
}

/**
 * Recursively collect all files inside a directory (for global stats & recursive ZIP)
 */
async function collectFilesRecursive(
  rootDir: string,
  relBase: string = '',
  ekinerjaByBasename?: Map<string, { report: any; isHarian: boolean }>,
  clarByBasename?: Map<string, any>
): Promise<FileItem[]> {
  const absDir = relBase ? path.join(rootDir, relBase) : rootDir;
  let entries: fs.Dirent[] = [];
  try {
    entries = await fs.promises.readdir(absDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: FileItem[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '.gitkeep') continue;
    const relPath = relBase ? `${relBase}/${e.name}` : e.name;
    const absPath = path.join(absDir, e.name);
    if (e.isDirectory()) {
      const sub = await collectFilesRecursive(rootDir, relPath, ekinerjaByBasename, clarByBasename);
      results.push(...sub);
    } else if (e.isFile()) {
      try {
        const st = await fs.promises.stat(absPath);
        results.push(
          enrichSingleFile(
            e.name,
            relPath,
            st,
            ekinerjaByBasename || new Map(),
            clarByBasename || new Map()
          )
        );
      } catch {
        // skip unreadable file
      }
    }
  }
  return results;
}

async function addDirectoryToZip(zip: JSZip, absDir: string, zipPrefix: string = ''): Promise<number> {
  let added = 0;
  let entries: fs.Dirent[] = [];
  try {
    entries = await fs.promises.readdir(absDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '.gitkeep') continue;
    const absPath = path.join(absDir, e.name);
    const zipPath = zipPrefix ? `${zipPrefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const subCount = await addDirectoryToZip(zip, absPath, zipPath);
      if (subCount === 0) {
        zip.folder(zipPath);
      }
      added += subCount;
    } else if (e.isFile()) {
      const buf = await fs.promises.readFile(absPath);
      zip.file(zipPath, buf);
      added++;
    }
  }
  return added;
}

function streamTarArchive(
  res: Response,
  uploadsDir: string,
  files: string[],
  archiveName: string,
  logLabel: string
) {
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${archiveName}"`);
  res.setHeader('X-Accel-Buffering', 'no');

  const tar = spawn('tar', ['-czf', '-', '-C', uploadsDir, '--null', '-T', '-']);
  tar.stdout.pipe(res);
  tar.stderr.on('data', d => console.error(`[${logLabel}]:`, d.toString()));
  tar.on('error', err => {
    console.error(`[${logLabel} Spawn Error]:`, err);
    if (!res.headersSent) {
      res.status(500).send('Gagal membuat arsip unduhan.');
    } else {
      res.end();
    }
  });

  tar.stdin.write(files.join('\0'));
  tar.stdin.end();
}

export const fileManagerController = {
  /**
   * GET /admin/files
   * Windows Explorer-style File Manager locked to active kecamatan storage
   */
  async show(req: Request, res: Response) {
    try {
      const rootDir = ensureTenantStandardFolders(req);
      const tenantSlug = getCurrentTenantSlug(req);
      const kecamatanNama = getKecamatanName(req);

      const folderQuery = typeof req.query.folder === 'string' ? req.query.folder : '';
      const resolved = resolveSafeTenantPath(folderQuery, req);
      const currentRel = resolved ? resolved.relPath : '';
      const currentAbs = resolved && fs.existsSync(resolved.absPath) && fs.statSync(resolved.absPath).isDirectory()
        ? resolved.absPath
        : rootDir;

      const search = ((req.query.search as string) || '').trim().toLowerCase();
      const sortBy = ((req.query.sort as string) || 'name').toLowerCase(); // name | size | date | type
      const sortDir = ((req.query.dir as string) || 'asc').toLowerCase() === 'desc' ? 'desc' : 'asc';
      const viewMode = ((req.query.view as string) || 'list').toLowerCase() === 'grid' ? 'grid' : 'list';
      const filterBulan = req.query.bulan ? parseInt(req.query.bulan as string, 10) : 0;
      const filterTahun = req.query.tahun ? parseInt(req.query.tahun as string, 10) : 0;

      const rawLimit = ((req.query.limit as string) || '50').toLowerCase();
      const isAllLimit = rawLimit === 'all';
      const parsedLimit = parseInt(rawLimit, 10);
      const limitValue = [20, 50, 100].includes(parsedLimit) ? parsedLimit : 50;
      const page = isAllLimit ? 1 : Math.max(1, parseInt(req.query.page as string, 10) || 1);

      const [{ ekinerjaByBasename, clarByBasename }, folderTree, allRecursiveFiles] = await Promise.all([
        getDbEnrichmentMaps(),
        buildFolderTree(rootDir),
        collectFilesRecursive(rootDir),
      ]);

      const totalFiles = allRecursiveFiles.length;
      const totalSizeBytes = allRecursiveFiles.reduce((acc, f) => acc + f.sizeBytes, 0);
      const totalSizeFormatted = formatBytes(totalSizeBytes);

      // Read entries in the current folder
      const dirEntries = await fs.promises.readdir(currentAbs, { withFileTypes: true });
      const folderItems: FileItem[] = [];
      const fileItems: FileItem[] = [];

      for (const entry of dirEntries) {
        if (entry.name.startsWith('.') || entry.name === '.gitkeep') continue;
        const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
        const absPath = path.join(currentAbs, entry.name);

        let st: fs.Stats;
        try {
          st = await fs.promises.stat(absPath);
        } catch {
          continue;
        }

        if (entry.isDirectory()) {
          let childCount = 0;
          try {
            const inner = await fs.promises.readdir(absPath);
            childCount = inner.filter(n => !n.startsWith('.') && n !== '.gitkeep').length;
          } catch {
            childCount = 0;
          }
          folderItems.push({
            filename: entry.name,
            relPath,
            originalName: entry.name,
            sizeBytes: 0,
            sizeFormatted: `${childCount} item`,
            mtime: st.mtime,
            ext: '',
            isDirectory: true,
            childCount,
            kategori: 'folder',
            badgeColor: 'bg-amber-50 text-amber-700 border-amber-200',
            kategoriLabel: 'Folder',
            bulanPengajuan: 0,
            tahunPengajuan: 0,
            bulanPengajuanLabel: '-',
            url: buildFilesRedirect(relPath),
          });
        } else if (entry.isFile()) {
          fileItems.push(enrichSingleFile(entry.name, relPath, st, ekinerjaByBasename, clarByBasename));
        }
      }

      // Filter by search & period
      let filteredFolders = folderItems;
      let filteredFiles = fileItems;

      if (search) {
        filteredFolders = filteredFolders.filter(f => f.filename.toLowerCase().includes(search));
        filteredFiles = filteredFiles.filter(f =>
          f.filename.toLowerCase().includes(search) ||
          f.originalName.toLowerCase().includes(search) ||
          (f.pegawaiNama && f.pegawaiNama.toLowerCase().includes(search)) ||
          (f.unitNama && f.unitNama.toLowerCase().includes(search))
        );
      }

      if (filterBulan > 0 || filterTahun > 0) {
        filteredFiles = filteredFiles.filter(f => {
          const matchMonth = filterBulan > 0 ? f.bulanPengajuan === filterBulan : true;
          const matchYear = filterTahun > 0 ? f.tahunPengajuan === filterTahun : true;
          return matchMonth && matchYear;
        });
      }

      // Sort folders and files separately (folders always appear first like Windows Explorer)
      const dirMult = sortDir === 'desc' ? -1 : 1;
      filteredFolders.sort((a, b) => a.filename.localeCompare(b.filename) * dirMult);
      filteredFiles.sort((a, b) => {
        if (sortBy === 'size') return (a.sizeBytes - b.sizeBytes) * dirMult;
        if (sortBy === 'date') return (a.mtime.getTime() - b.mtime.getTime()) * dirMult;
        if (sortBy === 'type') return a.ext.localeCompare(b.ext) * dirMult || a.filename.localeCompare(b.filename);
        return a.filename.localeCompare(b.filename) * dirMult;
      });

      const combinedItems = [...filteredFolders, ...filteredFiles];
      const totalFiltered = combinedItems.length;
      const limit = isAllLimit ? (totalFiltered || 1) : limitValue;
      const totalPages = isAllLimit ? 1 : (Math.ceil(totalFiltered / limit) || 1);
      const startIndex = (page - 1) * limit;
      const paginatedItems = isAllLimit ? combinedItems : combinedItems.slice(startIndex, startIndex + limit);

      // Breadcrumbs
      const breadcrumbs: Array<{ label: string; relPath: string }> = [
        { label: `Kec. ${kecamatanNama}`, relPath: '' },
      ];
      if (currentRel) {
        const parts = currentRel.split('/');
        let acc = '';
        for (const p of parts) {
          acc = acc ? `${acc}/${p}` : p;
          breadcrumbs.push({ label: p, relPath: acc });
        }
      }
      const parentRel = currentRel.includes('/') ? currentRel.slice(0, currentRel.lastIndexOf('/')) : '';

      const currentFolderSizeBytes = fileItems.reduce((acc, f) => acc + f.sizeBytes, 0);

      res.render('admin/files', {
        title: `Manajemen Berkas — Kec. ${kecamatanNama}`,
        page: 'admin-files',
        user: (req as any).session?.user,
        toast: (req as any).session?.toast || null,
        items: paginatedItems,
        folderTree,
        breadcrumbs,
        currentRel,
        parentRel,
        hasParent: currentRel !== '',
        tenantSlug,
        kecamatanNama,
        storageRootDisplay: `storage/tenants/${tenantSlug}/uploads${currentRel ? '/' + currentRel : ''}`,
        stats: {
          totalFiles,
          totalSizeFormatted,
          currentFoldersCount: folderItems.length,
          currentFilesCount: fileItems.length,
          currentFolderSizeFormatted: formatBytes(currentFolderSizeBytes),
        },
        pagination: {
          currentPage: page,
          totalPages,
          totalRecords: totalFiltered,
          limit: isAllLimit ? 'all' : limitValue,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
        filters: {
          folder: currentRel,
          search,
          sort: sortBy,
          dir: sortDir,
          view: viewMode,
          bulan: filterBulan,
          tahun: filterTahun,
        },
      });

      if ((req as any).session) {
        delete (req as any).session.toast;
      }
    } catch (error) {
      console.error('[FileManager] Error showing files:', error);
      res.status(500).send('Terjadi kesalahan saat memuat berkas.');
    }
  },

  /**
   * POST /admin/files/mkdir
   * Create a new folder inside the active kecamatan storage
   */
  async createFolder(req: Request, res: Response) {
    const parentRel = typeof req.body.parentFolder === 'string' ? req.body.parentFolder : '';
    try {
      const rawName = ((req.body.folderName as string) || '').trim();
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, '-');
      if (!safeName || safeName === '.' || safeName === '..') {
        (req as any).session.toast = { type: 'error', message: 'Nama folder tidak valid!' };
        return res.redirect(buildFilesRedirect(parentRel));
      }

      const targetRel = parentRel ? `${parentRel}/${safeName}` : safeName;
      const resolved = resolveSafeTenantPath(targetRel, req);
      if (!resolved) {
        (req as any).session.toast = { type: 'error', message: 'Lokasi folder di luar batas kecamatan!' };
        return res.redirect(buildFilesRedirect(parentRel));
      }

      if (fs.existsSync(resolved.absPath)) {
        (req as any).session.toast = { type: 'error', message: `Folder "${safeName}" sudah ada.` };
        return res.redirect(buildFilesRedirect(parentRel));
      }

      fs.mkdirSync(resolved.absPath, { recursive: true });
      (req as any).session.toast = { type: 'success', message: `Folder "${safeName}" berhasil dibuat.` };
      return res.redirect(buildFilesRedirect(parentRel));
    } catch (error) {
      console.error('[FileManager] Create folder error:', error);
      (req as any).session.toast = { type: 'error', message: 'Gagal membuat folder baru.' };
      return res.redirect(buildFilesRedirect(parentRel));
    }
  },

  /**
   * POST /admin/files/upload
   * Upload files into the currently open folder
   */
  async uploadFile(req: Request, res: Response) {
    const targetFolder = typeof req.body.folder === 'string' ? req.body.folder : '';
    try {
      const files = req.files as Express.Multer.File[];
      const singleFile = req.file;
      const uploadedList = files || (singleFile ? [singleFile] : []);

      if (uploadedList.length === 0) {
        (req as any).session.toast = { type: 'error', message: 'Silakan pilih berkas yang ingin diunggah!' };
        return res.redirect(buildFilesRedirect(targetFolder));
      }

      const resolvedTarget = resolveSafeTenantPath(targetFolder, req);
      const destDir = resolvedTarget ? resolvedTarget.absPath : getUploadsDirectory(req);
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
      }

      let movedCount = 0;
      for (const f of uploadedList) {
        if (f.size > 10 * 1024 * 1024) {
          try { fs.unlinkSync(f.path); } catch {}
          (req as any).session.toast = {
            type: 'error',
            message: `Ukuran berkas "${f.originalname}" melebihi batas maksimal 10 MB!`,
          };
          return res.redirect(buildFilesRedirect(targetFolder));
        }

        const destPath = path.join(destDir, path.basename(f.path));
        if (path.resolve(f.path) !== path.resolve(destPath)) {
          fs.renameSync(f.path, destPath);
        }
        movedCount++;
      }

      (req as any).session.toast = {
        type: 'success',
        message: `${movedCount} berkas berhasil diunggah ke ${targetFolder || 'Root Kecamatan'}!`,
      };
      return res.redirect(buildFilesRedirect(targetFolder));
    } catch (error) {
      console.error('[FileManager] Upload error:', error);
      (req as any).session.toast = { type: 'error', message: 'Gagal mengunggah berkas.' };
      return res.redirect(buildFilesRedirect(targetFolder));
    }
  },

  /**
   * POST /admin/files/rename
   * Rename a physical file or folder inside the active kecamatan sandbox
   */
  async renameFile(req: Request, res: Response) {
    const currentFolder = typeof req.body.folder === 'string' ? req.body.folder : '';
    try {
      const { oldRelPath, oldFilename, newFilename } = req.body;
      const sourceRel = (oldRelPath as string) || (oldFilename as string) || '';

      if (!sourceRel || !newFilename) {
        (req as any).session.toast = { type: 'error', message: 'Nama lama dan baru harus diisi!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      const resolvedOld = resolveSafeTenantPath(sourceRel, req);
      if (!resolvedOld || !fs.existsSync(resolvedOld.absPath)) {
        (req as any).session.toast = { type: 'error', message: 'Berkas/folder asli tidak ditemukan di server!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      const isDir = fs.statSync(resolvedOld.absPath).isDirectory();
      const oldBase = path.basename(resolvedOld.absPath);
      const oldExt = isDir ? '' : path.extname(oldBase);

      let targetName = path.basename(newFilename.trim()).replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, '_');
      if (!isDir && oldExt && !targetName.toLowerCase().endsWith(oldExt.toLowerCase())) {
        targetName += oldExt;
      }

      const parentRel = resolvedOld.relPath.includes('/')
        ? resolvedOld.relPath.slice(0, resolvedOld.relPath.lastIndexOf('/'))
        : '';
      const newRel = parentRel ? `${parentRel}/${targetName}` : targetName;
      const resolvedNew = resolveSafeTenantPath(newRel, req);

      if (!resolvedNew) {
        (req as any).session.toast = { type: 'error', message: 'Nama baru tidak valid!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      if (fs.existsSync(resolvedNew.absPath) && resolvedNew.relPath !== resolvedOld.relPath) {
        (req as any).session.toast = { type: 'error', message: 'Nama baru sudah digunakan oleh item lain!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      fs.renameSync(resolvedOld.absPath, resolvedNew.absPath);

      if (!isDir) {
        const oldUrl = `/uploads/${resolvedOld.relPath}`;
        const newUrl = `/uploads/${resolvedNew.relPath}`;
        await Promise.all([
          prisma.ekinerjaReport.updateMany({
            where: { fileHarianUrl: oldUrl },
            data: { fileHarianUrl: newUrl, fileHarianName: targetName },
          }),
          prisma.ekinerjaReport.updateMany({
            where: { fileBulananUrl: oldUrl },
            data: { fileBulananUrl: newUrl, fileBulananName: targetName },
          }),
          prisma.clarification.updateMany({
            where: { fileUrl: oldUrl },
            data: { fileUrl: newUrl, fileName: targetName },
          }),
        ]);
      }

      (req as any).session.toast = {
        type: 'success',
        message: `Berhasil diubah menjadi "${targetName}"!`,
      };
      return res.redirect(buildFilesRedirect(currentFolder));
    } catch (error) {
      console.error('[FileManager] Rename error:', error);
      (req as any).session.toast = { type: 'error', message: 'Gagal mengubah nama item.' };
      return res.redirect(buildFilesRedirect(currentFolder));
    }
  },

  /**
   * POST /admin/files/delete
   * Delete a single file or folder inside the active kecamatan sandbox
   */
  async deleteFile(req: Request, res: Response) {
    const currentFolder = typeof req.body.folder === 'string' ? req.body.folder : '';
    try {
      const targetRel = (req.body.relPath as string) || (req.body.filename as string) || '';
      if (!targetRel) {
        (req as any).session.toast = { type: 'error', message: 'Target penghapusan tidak valid!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      const resolved = resolveSafeTenantPath(targetRel, req);
      if (!resolved || !resolved.relPath || !fs.existsSync(resolved.absPath)) {
        (req as any).session.toast = { type: 'error', message: 'Item tidak ditemukan!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      const stat = fs.statSync(resolved.absPath);
      if (stat.isDirectory()) {
        fs.rmSync(resolved.absPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(resolved.absPath);
        const targetUrl = `/uploads/${resolved.relPath}`;
        await Promise.all([
          prisma.ekinerjaReport.updateMany({
            where: { fileHarianUrl: targetUrl },
            data: { fileHarianUrl: null, fileHarianName: null },
          }),
          prisma.ekinerjaReport.updateMany({
            where: { fileBulananUrl: targetUrl },
            data: { fileBulananUrl: null, fileBulananName: null },
          }),
          prisma.clarification.updateMany({
            where: { fileUrl: targetUrl },
            data: { fileUrl: '', fileName: '' },
          }),
        ]);
      }

      (req as any).session.toast = {
        type: 'success',
        message: `"${path.basename(resolved.absPath)}" berhasil dihapus!`,
      };
      return res.redirect(buildFilesRedirect(currentFolder));
    } catch (error) {
      console.error('[FileManager] Delete error:', error);
      (req as any).session.toast = { type: 'error', message: 'Gagal menghapus item.' };
      return res.redirect(buildFilesRedirect(currentFolder));
    }
  },

  /**
   * POST /admin/files/bulk-delete
   * Delete multiple selected files or folders
   */
  async bulkDeleteFiles(req: Request, res: Response) {
    const currentFolder = typeof req.body.folder === 'string' ? req.body.folder : '';
    try {
      let relPaths: string[] = [];
      const raw = req.body.relPaths || req.body.filenames;
      if (Array.isArray(raw)) {
        relPaths = raw;
      } else if (typeof raw === 'string') {
        try {
          relPaths = JSON.parse(raw);
        } catch {
          relPaths = raw.split(',').map((s: string) => s.trim()).filter(Boolean);
        }
      }

      if (relPaths.length === 0) {
        (req as any).session.toast = { type: 'error', message: 'Tidak ada item yang dipilih untuk dihapus!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      let deletedCount = 0;
      const urlsToNullify: string[] = [];

      for (const rp of relPaths) {
        const resolved = resolveSafeTenantPath(rp, req);
        if (!resolved || !resolved.relPath || !fs.existsSync(resolved.absPath)) continue;
        const st = fs.statSync(resolved.absPath);
        if (st.isDirectory()) {
          fs.rmSync(resolved.absPath, { recursive: true, force: true });
        } else {
          fs.unlinkSync(resolved.absPath);
          urlsToNullify.push(`/uploads/${resolved.relPath}`);
        }
        deletedCount++;
      }

      if (urlsToNullify.length > 0) {
        await Promise.all([
          prisma.ekinerjaReport.updateMany({
            where: { fileHarianUrl: { in: urlsToNullify } },
            data: { fileHarianUrl: null, fileHarianName: null },
          }),
          prisma.ekinerjaReport.updateMany({
            where: { fileBulananUrl: { in: urlsToNullify } },
            data: { fileBulananUrl: null, fileBulananName: null },
          }),
          prisma.clarification.updateMany({
            where: { fileUrl: { in: urlsToNullify } },
            data: { fileUrl: '', fileName: '' },
          }),
        ]);
      }

      (req as any).session.toast = {
        type: 'success',
        message: `Berhasil menghapus ${deletedCount} item terpilih!`,
      };
      return res.redirect(buildFilesRedirect(currentFolder));
    } catch (error) {
      console.error('[FileManager] Bulk delete error:', error);
      (req as any).session.toast = { type: 'error', message: 'Gagal menghapus item terpilih.' };
      return res.redirect(buildFilesRedirect(currentFolder));
    }
  },

  /**
   * GET /admin/files/download-folder?folder=<relPath>
   * Download current folder (or full kecamatan storage) as a cross-platform ZIP archive
   */
  async downloadFolder(req: Request, res: Response) {
    try {
      const folderRel = typeof req.query.folder === 'string' ? req.query.folder : '';
      const resolved = resolveSafeTenantPath(folderRel, req);
      if (!resolved || !fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isDirectory()) {
        (req as any).session.toast = { type: 'error', message: 'Folder tidak ditemukan!' };
        return res.redirect(buildFilesRedirect(folderRel));
      }

      const hasAnyFile = (await collectFilesRecursive(resolved.absPath)).length > 0;
      if (!hasAnyFile) {
        (req as any).session.toast = { type: 'error', message: 'Folder kosong, tidak ada berkas untuk diunduh!' };
        return res.redirect(buildFilesRedirect(folderRel));
      }

      const tenantSlug = getCurrentTenantSlug(req);
      const label = resolved.relPath ? resolved.relPath.replace(/\//g, '-') : 'semua-berkas';
      const dateStr = new Date().toISOString().slice(0, 10);
      const zipName = `simpeg-${tenantSlug}-${label}-${dateStr}.zip`;

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
      res.setHeader('X-Accel-Buffering', 'no');

      const archive = createZipArchive();
      archive.on('error', (err: any) => {
        console.error('[FileManager] Archive stream error:', err);
        if (!res.headersSent) res.status(500).send('Gagal membuat arsip ZIP folder.');
        else res.end();
      });
      res.on('close', () => {
        if (!res.writableEnded) archive.abort();
      });

      archive.pipe(res);
      archive.directory(resolved.absPath, false);
      await archive.finalize();
      return;
    } catch (error) {
      console.error('[FileManager] Download folder error:', error);
      return res.status(500).send('Gagal membuat arsip ZIP folder.');
    }
  },

  /**
   * GET /admin/files/download-all
   * Legacy endpoint: stream kecamatan uploads as .tar.gz
   */
  async downloadAll(req: Request, res: Response) {
    try {
      const rootDir = getUploadsDirectory(req);
      const allFiles = await collectFilesRecursive(rootDir);
      const targetFiles = allFiles.map(f => f.relPath);

      if (targetFiles.length === 0) {
        (req as any).session.toast = { type: 'error', message: 'Tidak ada berkas yang tersedia untuk diunduh!' };
        return res.redirect('/admin/files');
      }

      const dateStr = new Date().toISOString().slice(0, 10);
      const tenantSlug = getCurrentTenantSlug(req);
      streamTarArchive(res, rootDir, targetFiles, `simpeg-${tenantSlug}-${dateStr}.tar.gz`, 'Tar Download All Error');
    } catch (error) {
      console.error('[FileManager] Download all error:', error);
      res.status(500).send('Gagal membuat arsip unduhan.');
    }
  },

  /**
   * GET /admin/files/download-month
   */
  async downloadByMonth(req: Request, res: Response) {
    try {
      const bulan = parseInt(req.query.bulan as string, 10);
      const tahun = parseInt(req.query.tahun as string, 10);
      if (!bulan || !tahun) {
        return res.status(400).send('Bulan dan Tahun pengajuan harus disertakan!');
      }

      const rootDir = getUploadsDirectory(req);
      const { ekinerjaByBasename, clarByBasename } = await getDbEnrichmentMaps();
      const allFiles = await collectFilesRecursive(rootDir, '', ekinerjaByBasename, clarByBasename);
      const matched = allFiles.filter(f => f.bulanPengajuan === bulan && f.tahunPengajuan === tahun).map(f => f.relPath);

      if (matched.length === 0) {
        (req as any).session.toast = {
          type: 'error',
          message: `Tidak ada berkas pada periode ${BULAN_NAMES[bulan] || bulan} ${tahun}!`,
        };
        return res.redirect('/admin/files');
      }

      const archiveName = `simpeg-berkas-${tahun}-${bulan < 10 ? '0' + bulan : bulan}.tar.gz`;
      streamTarArchive(res, rootDir, matched, archiveName, 'Tar Download Month Error');
    } catch (error) {
      console.error('[FileManager] Download by month error:', error);
      res.status(500).send('Gagal mengunduh berkas periode pengajuan.');
    }
  },

  /**
   * POST /admin/files/download-selected
   * Download selected files/folders as a cross-platform ZIP archive
   */
  async downloadSelected(req: Request, res: Response) {
    const currentFolder = typeof req.body.folder === 'string' ? req.body.folder : '';
    try {
      let relPaths: string[] = [];
      const raw = req.body.relPaths || req.body.filenames;
      if (Array.isArray(raw)) {
        relPaths = raw;
      } else if (typeof raw === 'string') {
        try {
          relPaths = JSON.parse(raw);
        } catch {
          relPaths = raw.split(',').map((s: string) => s.trim()).filter(Boolean);
        }
      }

      const validEntries: { absPath: string; isDir: boolean; name: string }[] = [];
      for (const rp of relPaths) {
        const resolved = resolveSafeTenantPath(rp, req);
        if (!resolved || !resolved.relPath || !fs.existsSync(resolved.absPath)) continue;
        const st = fs.statSync(resolved.absPath);
        if (st.isDirectory() || st.isFile()) {
          validEntries.push({
            absPath: resolved.absPath,
            isDir: st.isDirectory(),
            name: path.basename(resolved.absPath)
          });
        }
      }

      if (validEntries.length === 0) {
        (req as any).session.toast = { type: 'error', message: 'Pilih minimal satu item valid untuk diunduh!' };
        return res.redirect(buildFilesRedirect(currentFolder));
      }

      const dateStr = new Date().toISOString().slice(0, 10);
      const tenantSlug = getCurrentTenantSlug(req);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="simpeg-${tenantSlug}-terpilih-${dateStr}.zip"`);
      res.setHeader('X-Accel-Buffering', 'no');

      const archive = createZipArchive();
      archive.on('error', (err: any) => {
        console.error('[FileManager] Selected archive stream error:', err);
        if (!res.headersSent) res.status(500).send('Gagal mengunduh berkas terpilih.');
        else res.end();
      });
      res.on('close', () => {
        if (!res.writableEnded) archive.abort();
      });

      archive.pipe(res);
      for (const entry of validEntries) {
        if (entry.isDir) {
          archive.directory(entry.absPath, entry.name);
        } else {
          archive.file(entry.absPath, { name: entry.name });
        }
      }
      await archive.finalize();
      return;
    } catch (error) {
      console.error('[FileManager] Download selected error:', error);
      return res.status(500).send('Gagal mengunduh berkas terpilih.');
    }
  },

  /**
   * POST /admin/files/standardize-names
   */
  async standardizeNames(req: Request, res: Response) {
    const currentFolder = typeof req.body.folder === 'string' ? req.body.folder : '';
    try {
      const rootDir = getUploadsDirectory(req);
      const { ekinerjaByBasename, clarByBasename } = await getDbEnrichmentMaps();
      const allFiles = await collectFilesRecursive(rootDir, '', ekinerjaByBasename, clarByBasename);
      let count = 0;

      for (const item of allFiles) {
        if (!item.standardFilename || item.filename === item.standardFilename) continue;

        const oldResolved = resolveSafeTenantPath(item.relPath, req);
        if (!oldResolved || !fs.existsSync(oldResolved.absPath)) continue;

        const dirRel = item.relPath.includes('/') ? item.relPath.slice(0, item.relPath.lastIndexOf('/')) : '';
        let targetName = item.standardFilename;
        let newRel = dirRel ? `${dirRel}/${targetName}` : targetName;
        let newResolved = resolveSafeTenantPath(newRel, req);
        if (!newResolved) continue;

        if (fs.existsSync(newResolved.absPath) && newResolved.relPath !== oldResolved.relPath) {
          const ext = path.extname(targetName);
          const base = path.basename(targetName, ext);
          targetName = `${base} (${Date.now().toString().slice(-4)})${ext}`;
          newRel = dirRel ? `${dirRel}/${targetName}` : targetName;
          newResolved = resolveSafeTenantPath(newRel, req);
          if (!newResolved) continue;
        }

        fs.renameSync(oldResolved.absPath, newResolved.absPath);

        const oldUrl = `/uploads/${oldResolved.relPath}`;
        const newUrl = `/uploads/${newResolved.relPath}`;

        await Promise.all([
          prisma.ekinerjaReport.updateMany({
            where: { fileHarianUrl: oldUrl },
            data: { fileHarianUrl: newUrl, fileHarianName: targetName },
          }),
          prisma.ekinerjaReport.updateMany({
            where: { fileBulananUrl: oldUrl },
            data: { fileBulananUrl: newUrl, fileBulananName: targetName },
          }),
          prisma.clarification.updateMany({
            where: { fileUrl: oldUrl },
            data: { fileUrl: newUrl, fileName: targetName },
          }),
        ]);

        count++;
      }

      (req as any).session.toast = {
        type: 'success',
        message: `Berhasil menstandarisasi nama ${count} berkas sesuai format resmi!`,
      };
      return res.redirect(buildFilesRedirect(currentFolder));
    } catch (error) {
      console.error('[FileManager] Error standardizing names:', error);
      (req as any).session.toast = { type: 'error', message: 'Gagal menstandarisasi nama berkas.' };
      return res.redirect(buildFilesRedirect(currentFolder));
    }
  },
};
