import fs from 'fs';
import path from 'path';
import os from 'os';
import { PDFDocument } from 'pdf-lib';
import prisma from '../lib/prisma';
import { getCurrentTenantSlug, getKecamatanName, getTenantUploadsDir } from '../lib/tenantContext';

// Use legacy build of pdfjs-dist for robust Node.js execution
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

// Configure pdfjs to suppress unnecessary font loading errors in console
if (pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '';
}

export interface ProcessNcrResult {
  periodId: string;
  bulan: number;
  tahun: number;
  fileName: string;
  filteredFilePath: string;
  totalOriginalPages: number;
  totalFilteredPages: number;
  totalEmployeesMatched: number;
  discardedPagesCount: number;
  matchedUnits: string[];
}

export interface ProcessNcrFileItem {
  filePath: string;
  fileName: string;
}

export interface ProcessNcrProgress {
  stage: 'preparing' | 'scanning' | 'copying' | 'saving' | 'syncing' | 'completed';
  percent: number;
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  currentPage: number;
  totalPages: number;
  keptPages: number;
  matchedEmployees: number;
  message: string;
}

export interface ProcessNcrOptions {
  files?: ProcessNcrFileItem[];
  filePath?: string;
  fileName?: string;
  bulan: number;
  tahun: number;
  uploadedBy?: string;
  mergeExisting?: boolean;
  onProgress?: (progress: ProcessNcrProgress) => void;
}

// Regex to capture Indonesian NPWP (15 or 16 digits, with or without dots/dashes)
const NPWP_REGEX = /\b(\d{2}\.?\d{3}\.?\d{3}\.?\d{1}[-.]?\d{3}\.?\d{3}|\d{15,16})\b/g;

/**
 * Normalizes text for case-insensitive and whitespace-tolerant matching
 */
function normalizeText(text: string): string {
  return text.toLowerCase().replace(/[\s\-_.,/()]+/g, ' ').trim();
}

interface CanonicalSchoolKeys {
  spaced: string;
  compact: string;
  unnumberedSpaced: string | null;
  unnumberedCompact: string | null;
}

interface NcrPageIndexEntry {
  pageNumber: number;
  headerCompact: string | null;
  spacedText: string;
}

interface NcrPageIndexCacheItem {
  size: number;
  mtimeMs: number;
  pages: NcrPageIndexEntry[];
}

const NCR_PAGE_INDEX_CACHE = new Map<string, NcrPageIndexCacheItem>();
const MAX_NCR_INDEX_MEMORY_CACHE = 12;

function escapeRegexToken(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canonicalizeSchoolName(raw: string): CanonicalSchoolKeys {
  const cleaned = (raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const spaced = cleaned
    .replace(/\bsd\s+negeri\b/g, 'sdn')
    .replace(/\bsd\s+n\b/g, 'sdn')
    .replace(/\bsmp\s+negeri\b/g, 'smpn')
    .replace(/\bsmp\s+n\b/g, 'smpn')
    .replace(/\bsma\s+negeri\b/g, 'sman')
    .replace(/\bsma\s+n\b/g, 'sman')
    .replace(/\bsmk\s+negeri\b/g, 'smkn')
    .replace(/\bsmk\s+n\b/g, 'smkn')
    .replace(/\btk\s+negeri\b/g, 'tkn')
    .replace(/\btk\s+n\b/g, 'tkn')
    .replace(/\bsatu\s+atap\b/g, 'satap')
    .replace(/\b0+(\d+)\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const compact = spaced.replace(/\s+/g, '');
  const unnumberedSpaced = /\s1$/.test(spaced) ? spaced.replace(/\s+1$/, '').trim() : null;
  const unnumberedCompact = unnumberedSpaced ? unnumberedSpaced.replace(/\s+/g, '') : null;

  return { spaced, compact, unnumberedSpaced, unnumberedCompact };
}

function extractSchoolHeaderFromNcrPage(pageText: string): string | null {
  const clean = (pageText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  const legacyMatch = clean.match(/\[DINAS PENDIDIKAN\]\s+(.+?)\s+DAFTAR PEMBAYARAN/i);
  if (legacyMatch?.[1]) {
    return legacyMatch[1].trim();
  }

  const modernMatch = clean.match(/DAFTAR PEMBAYARAN\s+(.+?)\s+BULAN\s*:/i);
  if (modernMatch?.[1]) {
    const stripped = modernMatch[1]
      .replace(
        /^(?:(?:GAJI|TUNJANGAN|TPP|THR|KEKURANGAN|SUSULAN|TAMBAHAN|TERUSAN|INDUK|KE[-\s]*\d+|13|14|UANG\s+MAKAN|PNS\s*\/\s*CPNS|CPNS\s*\/\s*PNS|PNS|CPNS|PPPK|ASN|NON\s+ASN|UNIT\s+KERJA|SATKER)\s*:?\s*)+/i,
        ''
      )
      .trim();
    return stripped || modernMatch[1].trim();
  }

  return null;
}

function resolveNcrPdfPath(filteredPdfUrlOrPath: string): string {
  let fullPath = filteredPdfUrlOrPath;
  if (filteredPdfUrlOrPath.startsWith('/uploads/')) {
    const rel = filteredPdfUrlOrPath.replace(/^\/uploads\//, '').replace(/^\/+/, '');
    fullPath = path.join(getTenantUploadsDir(), ...rel.split('/').filter(Boolean));
  }

  if (fs.existsSync(fullPath)) {
    return fullPath;
  }

  const tmpPath = path.join(os.tmpdir(), filteredPdfUrlOrPath.replace(/^\//, ''));
  if (fs.existsSync(tmpPath)) {
    return tmpPath;
  }

  throw new Error(`Berkas PDF master tidak ditemukan di server: ${filteredPdfUrlOrPath}`);
}

function getNcrIndexCachePath(pdfFullPath: string): string {
  const safeName = pdfFullPath.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-180);
  return path.join(os.tmpdir(), 'simpeg-ncr-index', `${safeName}.pages.json`);
}

function setMemoryNcrIndexCache(pdfFullPath: string, item: NcrPageIndexCacheItem): void {
  if (NCR_PAGE_INDEX_CACHE.has(pdfFullPath)) {
    NCR_PAGE_INDEX_CACHE.delete(pdfFullPath);
  } else if (NCR_PAGE_INDEX_CACHE.size >= MAX_NCR_INDEX_MEMORY_CACHE) {
    const oldestKey = NCR_PAGE_INDEX_CACHE.keys().next().value;
    if (oldestKey) NCR_PAGE_INDEX_CACHE.delete(oldestKey);
  }
  NCR_PAGE_INDEX_CACHE.set(pdfFullPath, item);
}

function matchesSchoolInSpacedText(spacedText: string, spacedPhrase: string, forbidTrailingDigit: boolean): boolean {
  const tokens = spacedPhrase.split(' ').filter(Boolean);
  if (tokens.length === 0) return false;
  const patternBody = tokens.map(escapeRegexToken).join('\\s*');
  const trailingGuard = forbidTrailingDigit ? '(?![a-z0-9]|\\s+\\d)' : '(?![a-z0-9])';
  const regex = new RegExp(`(?:^|[^a-z0-9])${patternBody}${trailingGuard}`, 'i');
  return regex.test(spacedText);
}

function matchSchoolPageNumbersFromIndex(pages: NcrPageIndexEntry[], schoolName: string): number[] {
  const target = canonicalizeSchoolName(schoolName);
  if (!target.compact) return [];

  // Tier 1: Exact canonical header match across all pages
  const exactMatches = pages
    .filter((p) => p.headerCompact === target.compact)
    .map((p) => p.pageNumber);
  if (exactMatches.length > 0) {
    return Array.from(new Set(exactMatches)).sort((a, b) => a - b);
  }

  // Tier 2: Unnumbered vs "01" school header match (e.g. "SDN PANTAI SEDERHANA 01" <-> "SDN PANTAI SEDERHANA")
  const altMatches: number[] = [];
  if (target.unnumberedCompact) {
    for (const p of pages) {
      if (p.headerCompact === target.unnumberedCompact) {
        altMatches.push(p.pageNumber);
      }
    }
  } else if (!/\d$/.test(target.compact)) {
    const withOneCompact = `${target.compact}1`;
    for (const p of pages) {
      if (p.headerCompact === withOneCompact) {
        altMatches.push(p.pageNumber);
      }
    }
  }
  if (altMatches.length > 0) {
    return Array.from(new Set(altMatches)).sort((a, b) => a - b);
  }

  // Tier 3: Fallback full-text boundary match ONLY on pages without a parsed header
  const fallbackPages = pages.filter((p) => !p.headerCompact && p.spacedText);
  if (fallbackPages.length === 0) return [];

  const exactTextMatches = fallbackPages
    .filter((p) => matchesSchoolInSpacedText(p.spacedText, target.spaced, false))
    .map((p) => p.pageNumber);
  if (exactTextMatches.length > 0) {
    return Array.from(new Set(exactTextMatches)).sort((a, b) => a - b);
  }

  if (target.unnumberedSpaced) {
    const altTextMatches = fallbackPages
      .filter((p) => matchesSchoolInSpacedText(p.spacedText, target.unnumberedSpaced!, true))
      .map((p) => p.pageNumber);
    if (altTextMatches.length > 0) {
      return Array.from(new Set(altTextMatches)).sort((a, b) => a - b);
    }
  }

  return [];
}

/**
 * Cleans digits only (for NIP or NPWP)
 */
function cleanDigits(val: string): string {
  return val.replace(/\D/g, '');
}

/**
 * Formats a 15-digit or 16-digit NPWP string into standard XX.XXX.XXX.X-XXX.XXX format
 */
function formatNpwp(digits: string): string {
  const d = cleanDigits(digits);
  if (d.length === 15) {
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 15)}`;
  }
  if (d.length === 16) {
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}.${d.slice(8, 9)}-${d.slice(9, 12)}.${d.slice(12, 16)}`;
  }
  return digits;
}

export const ncrPdfService = {
  /**
   * Helper to ensure safe writable directory for filtered master NCR files
   */
  getNcrStorageDir(): string {
    return getTenantUploadsDir('ncr');
  },

  /**
   * Reads raw text of all pages in a PDF using pdfjs-dist
   */
  async extractTextFromAllPages(pdfBuffer: Buffer): Promise<{ pageNumber: number; text: string }[]> {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBuffer),
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0
    });

    const pdf = await loadingTask.promise;
    const numPages = pdf.numPages;
    const pages: { pageNumber: number; text: string }[] = [];

    for (let i = 1; i <= numPages; i++) {
      try {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();
        const text = textContent.items
          .map((item: any) => item.str || '')
          .join(' ');
        pages.push({ pageNumber: i, text });
      } catch (err) {
        console.warn(`[ncrPdfService] Failed to extract text from page ${i}:`, err);
        pages.push({ pageNumber: i, text: '' });
      }
    }

    return pages;
  },

  /**
   * Processes the Master PDF 1-Kabupaten in staged batches:
   * 1. Extracts text in small page batches (calling page.cleanup() & yielding event loop)
   * 2. Checks if page belongs to active kecamatan (canonical unit header, keyword, or employee NIP)
   * 3. Slices and keeps only active kecamatan pages, optionally merging into existing month period
   * 4. Extracts NPWP for each matched employee
   * 5. Persists NcrPeriod and NcrEmployeePage in database
   */
  async processMasterNcrPdf(options: ProcessNcrOptions): Promise<ProcessNcrResult> {
    const { bulan, tahun, uploadedBy = 'Admin Korwil', mergeExisting = false, onProgress } = options;

    const inputFiles: ProcessNcrFileItem[] = [];
    if (options.files && options.files.length > 0) {
      inputFiles.push(...options.files);
    } else if (options.filePath && options.fileName) {
      inputFiles.push({ filePath: options.filePath, fileName: options.fileName });
    }

    if (inputFiles.length === 0) {
      throw new Error('Tidak ada berkas PDF Master NCR yang diberikan.');
    }

    const emitProgress = (p: ProcessNcrProgress) => {
      if (typeof onProgress === 'function') {
        try {
          onProgress(p);
        } catch {
          // Ignore listener errors
        }
      }
    };

    const yieldEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

    console.log(`[ncrPdfService] Starting master NCR processing for ${bulan}/${tahun} with ${inputFiles.length} file(s) (merge=${mergeExisting})...`);

    const kecNama = getKecamatanName();
    const kecSlug = getCurrentTenantSlug();
    const kecKeywords = [kecNama.toLowerCase()];
    if (kecSlug === 'cibitung') {
      kecKeywords.push('wanasari', 'wanajaya', 'kertamukti', 'muktiwari', 'sarimukti', 'sukajaya', 'cibuntu');
    }

    emitProgress({
      stage: 'preparing',
      percent: 2,
      fileIndex: 0,
      totalFiles: inputFiles.length,
      fileName: inputFiles[0].fileName,
      currentPage: 0,
      totalPages: 0,
      keptPages: 0,
      matchedEmployees: 0,
      message: `Memuat data pegawai dan unit kerja Kecamatan ${kecNama}...`
    });

    // 1. Fetch all reference employees & units in current kecamatan
    const [employees, units] = await Promise.all([
      prisma.employee.findMany({
        select: {
          id: true,
          nip: true,
          nama: true,
          unitId: true,
          npwp: true,
          unit: { select: { namaUnit: true } }
        }
      }),
      prisma.unit.findMany({ select: { namaUnit: true } })
    ]);

    const unitCanonicalSet = new Set<string>();
    for (const u of units) {
      const cleanU = u.namaUnit.trim().toLowerCase();
      if (cleanU.length >= 4) kecKeywords.push(cleanU);
      const canon = canonicalizeSchoolName(u.namaUnit);
      if (canon.compact) unitCanonicalSet.add(canon.compact);
      if (canon.unnumberedCompact) unitCanonicalSet.add(canon.unnumberedCompact);
    }

    const empByNip = new Map<string, typeof employees[0]>();
    for (const e of employees) {
      empByNip.set(cleanDigits(e.nip), e);
    }

    let totalOriginalPages = 0;
    const matchedUnitsSet = new Set<string>();
    const employeesToUpdateNpwp = new Map<string, string>(); // employeeId -> npwp

    // Map cleanNip -> unique employee page data
    const employeePageMap = new Map<string, {
      originalPageNumber: number;
      newFilteredPageNumber: number;
      employeeId: string | null;
      nip: string;
      nama: string;
      unitNama: string;
      npwp: string | null;
      npwpLast4: string | null;
      isSalaryRow: boolean;
    }>();

    // 2. Initialize consolidated PDFDocument for kept kecamatan pages
    const filteredDoc = await PDFDocument.create();
    let totalKeptPages = 0;
    let previousOldFileToCleanup: string | null = null;

    if (mergeExisting) {
      const existingPeriod = await prisma.ncrPeriod.findUnique({
        where: { bulan_tahun: { bulan, tahun } },
        include: { employeePages: true }
      });

      if (existingPeriod) {
        try {
          const existingPdfPath = resolveNcrPdfPath(existingPeriod.fileUrl);
          const existingBytes = await fs.promises.readFile(existingPdfPath);
          const existingDoc = await PDFDocument.load(existingBytes, { ignoreEncryption: true });
          const existingIndices = existingDoc.getPageIndices();
          const copiedExisting = await filteredDoc.copyPages(existingDoc, existingIndices);
          for (const cp of copiedExisting) {
            filteredDoc.addPage(cp);
          }
          totalKeptPages = copiedExisting.length;
          totalOriginalPages += existingPeriod.totalOriginalPages || copiedExisting.length;
          previousOldFileToCleanup = existingPeriod.fileUrl;

          for (const ep of existingPeriod.employeePages) {
            const cNip = cleanDigits(ep.nip);
            if (cNip) {
              employeePageMap.set(cNip, {
                originalPageNumber: ep.pageNumber,
                newFilteredPageNumber: ep.pageNumber,
                employeeId: ep.employeeId,
                nip: ep.nip,
                nama: ep.nama,
                unitNama: ep.unitNama || `Korwil ${kecNama}`,
                npwp: ep.npwp,
                npwpLast4: ep.npwpLast4,
                isSalaryRow: true
              });
            }
          }
          console.log(`[ncrPdfService] Merging into existing ${bulan}/${tahun}: preloaded ${totalKeptPages} pages and ${employeePageMap.size} employee rows.`);
        } catch (mergeErr) {
          console.warn('[ncrPdfService] Could not preload existing period PDF for merge, starting fresh:', mergeErr);
        }
      }
    }

    const PAGE_BATCH_SIZE = 35;

    // 3. Process each input PDF file in staged batches
    for (let fIdx = 0; fIdx < inputFiles.length; fIdx++) {
      const fileItem = inputFiles[fIdx];
      console.log(`[ncrPdfService] Processing file [${fIdx + 1}/${inputFiles.length}]: ${fileItem.fileName}`);

      const fileBuffer = await fs.promises.readFile(fileItem.filePath);
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(fileBuffer),
        useSystemFonts: true,
        disableFontFace: true,
        verbosity: 0
      });
      const pdfDocReader = await loadingTask.promise;
      const numPages = pdfDocReader.numPages;
      totalOriginalPages += numPages;

      const fileKeptIndices: number[] = [];
      const fileMatchedEmpsPerPage = new Map<number, Array<{
        emp: typeof employees[0];
        cleanNip: string;
        nipIdx: number;
        snippet: string;
        isSalaryRow: boolean;
        rawText: string;
        unitNamaFromHeader: string;
        origPageNum: number;
      }>>();

      for (let startPage = 1; startPage <= numPages; startPage += PAGE_BATCH_SIZE) {
        const endPage = Math.min(numPages, startPage + PAGE_BATCH_SIZE - 1);

        for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
          const idx = pageNum - 1;
          let rawText = '';
          try {
            const page = await pdfDocReader.getPage(pageNum);
            const textContent = await page.getTextContent();
            rawText = textContent.items.map((item: any) => item.str || '').join(' ');
            if (typeof page.cleanup === 'function') {
              page.cleanup();
            }
          } catch (err) {
            console.warn(`[ncrPdfService] Failed to extract text from page ${pageNum}:`, err);
          }

          let isKecamatanPage = false;
          let unitNamaFromHeader = `Korwil ${kecNama}`;

          const parsedHeader = extractSchoolHeaderFromNcrPage(rawText);
          if (parsedHeader) {
            const normalizedHeader = parsedHeader.toLowerCase().replace(/\s+/g, ' ').trim();
            const canonHeader = canonicalizeSchoolName(parsedHeader);
            if (
              unitCanonicalSet.has(canonHeader.compact) ||
              (canonHeader.unnumberedCompact && unitCanonicalSet.has(canonHeader.unnumberedCompact)) ||
              kecKeywords.some(kw => normalizedHeader.includes(kw))
            ) {
              isKecamatanPage = true;
              unitNamaFromHeader = parsedHeader.replace(/\s+/g, ' ').trim();
              matchedUnitsSet.add(unitNamaFromHeader);
            }
          } else {
            const lower = rawText.toLowerCase();
            if (kecKeywords.some(kw => lower.includes(kw))) {
              isKecamatanPage = true;
            }
          }

          const pageMatchedEmps: Array<{
            emp: typeof employees[0];
            cleanNip: string;
            nipIdx: number;
            snippet: string;
            isSalaryRow: boolean;
            rawText: string;
            unitNamaFromHeader: string;
            origPageNum: number;
          }> = [];

          for (const [cleanNip, emp] of empByNip.entries()) {
            if (cleanNip && rawText.includes(cleanNip)) {
              const nipIdx = rawText.indexOf(cleanNip);
              const snippet = rawText.substring(nipIdx, nipIdx + 80);
              const isSalaryRow = /\(\s*(pns|pppk)/i.test(snippet);

              if (isSalaryRow) {
                isKecamatanPage = true;
              }

              pageMatchedEmps.push({ emp, cleanNip, nipIdx, snippet, isSalaryRow, rawText, unitNamaFromHeader, origPageNum: pageNum });
            }
          }

          if (isKecamatanPage) {
            fileKeptIndices.push(idx);
            fileMatchedEmpsPerPage.set(idx, pageMatchedEmps);
          }
        }

        const fileShare = 72 / inputFiles.length;
        const pct = Math.min(82, Math.round(5 + fIdx * fileShare + (endPage / Math.max(1, numPages)) * fileShare));
        emitProgress({
          stage: 'scanning',
          percent: pct,
          fileIndex: fIdx + 1,
          totalFiles: inputFiles.length,
          fileName: fileItem.fileName,
          currentPage: endPage,
          totalPages: numPages,
          keptPages: totalKeptPages + fileKeptIndices.length,
          matchedEmployees: employeePageMap.size,
          message: `Memindai berkas ${fIdx + 1}/${inputFiles.length} (${fileItem.fileName}): halaman ${endPage} dari ${numPages}`
        });

        await yieldEventLoop();
      }

      try {
        if (typeof pdfDocReader.destroy === 'function') {
          await pdfDocReader.destroy();
        }
      } catch {
        // Ignore cleanup errors
      }

      if (fileKeptIndices.length > 0) {
        emitProgress({
          stage: 'copying',
          percent: Math.min(88, Math.round(5 + ((fIdx + 1) / inputFiles.length) * 78)),
          fileIndex: fIdx + 1,
          totalFiles: inputFiles.length,
          fileName: fileItem.fileName,
          currentPage: numPages,
          totalPages: numPages,
          keptPages: totalKeptPages + fileKeptIndices.length,
          matchedEmployees: employeePageMap.size,
          message: `Menyalin ${fileKeptIndices.length} halaman ${kecNama} dari ${fileItem.fileName}...`
        });

        const srcDoc = await PDFDocument.load(fileBuffer, { ignoreEncryption: true });
        const copiedPages = await filteredDoc.copyPages(srcDoc, fileKeptIndices);

        for (let cIdx = 0; cIdx < copiedPages.length; cIdx++) {
          filteredDoc.addPage(copiedPages[cIdx]);
          totalKeptPages++;
          const newFilteredPageNumber = totalKeptPages;
          const origIdx = fileKeptIndices[cIdx];
          const matchedEmps = fileMatchedEmpsPerPage.get(origIdx) || [];

          for (const item of matchedEmps) {
            const { emp, cleanNip, nipIdx, isSalaryRow, rawText, unitNamaFromHeader, origPageNum } = item;
            const existing = employeePageMap.get(cleanNip);

            if (!existing || (isSalaryRow && !existing.isSalaryRow)) {
              let detectedNpwp: string | null = null;
              const rowSnippet = rawText.substring(Math.max(0, nipIdx - 150), Math.min(rawText.length, nipIdx + 300));

              const formattedMatches = rowSnippet.match(/\b\d{2}\.?\d{3}\.?\d{3}\.?\d{1}[-.]?\d{3}\.?\d{3}\b/g) || [];
              for (const cand of formattedMatches) {
                const digits = cleanDigits(cand);
                if ((digits.length === 15 || digits.length === 16) && !digits.startsWith('19') && !digits.startsWith('20') && digits !== cleanNip) {
                  detectedNpwp = formatNpwp(digits);
                  break;
                }
              }

              if (!detectedNpwp) {
                const npwpMatches = rowSnippet.match(/\b(\d{15,16})\b/g) || [];
                for (const candidate of npwpMatches) {
                  if (!candidate.startsWith('19') && !candidate.startsWith('20') && candidate !== cleanNip) {
                    detectedNpwp = formatNpwp(candidate);
                    break;
                  }
                }
              }

              const finalNpwp = detectedNpwp || emp.npwp || null;
              const finalFirst4 = finalNpwp ? cleanDigits(finalNpwp).slice(0, 4) : null;

              if (detectedNpwp && !emp.npwp) {
                employeesToUpdateNpwp.set(emp.id, detectedNpwp);
              }

              const unitDisplayName = emp.unit?.namaUnit || unitNamaFromHeader;
              matchedUnitsSet.add(unitDisplayName);

              employeePageMap.set(cleanNip, {
                originalPageNumber: origPageNum,
                newFilteredPageNumber,
                employeeId: emp.id,
                nip: emp.nip,
                nama: emp.nama,
                unitNama: unitDisplayName,
                npwp: finalNpwp,
                npwpLast4: finalFirst4,
                isSalaryRow
              });
            }
          }
        }
      }

      await yieldEventLoop();
    }

    const matchedEmployeePagesData = Array.from(employeePageMap.values());
    console.log(`[ncrPdfService] Filtered result: Kept ${totalKeptPages} of ${totalOriginalPages} pages. Matched ${matchedEmployeePagesData.length} employee-page records.`);

    if (totalKeptPages === 0) {
      throw new Error(`Tidak ditemukan halaman yang memuat unit kerja sekolah ${kecNama} atau NIP pegawai Korwil ${kecNama} dalam berkas PDF yang diunggah. Mohon pastikan berkas yang diunggah memuat data Kecamatan ${kecNama}.`);
    }

    emitProgress({
      stage: 'saving',
      percent: 90,
      fileIndex: inputFiles.length,
      totalFiles: inputFiles.length,
      fileName: inputFiles[inputFiles.length - 1].fileName,
      currentPage: totalKeptPages,
      totalPages: totalOriginalPages,
      keptPages: totalKeptPages,
      matchedEmployees: matchedEmployeePagesData.length,
      message: `Menyimpan ${totalKeptPages} halaman PDF ringkas & indeks ${matchedEmployeePagesData.length} pegawai ke database...`
    });

    // 4. Save consolidated PDF containing ONLY kept kecamatan pages (grouped per month YYYY-MM)
    const filteredBytes = await filteredDoc.save();
    const monthFolder = `${tahun}-${String(bulan).padStart(2, '0')}`;
    const storageDir = getTenantUploadsDir(path.join('ncr', monthFolder));
    const timestamp = Date.now();
    const filteredFileName = `ncr_${kecSlug}_${bulan}_${tahun}_${timestamp}.pdf`;
    const targetFilePath = path.join(storageDir, filteredFileName);
    const publicRelativeUrl = `/uploads/ncr/${monthFolder}/${filteredFileName}`;

    await fs.promises.writeFile(targetFilePath, Buffer.from(filteredBytes));
    console.log(`[ncrPdfService] Saved consolidated filtered PDF to ${targetFilePath} (${(filteredBytes.length / 1024 / 1024).toFixed(2)} MB)`);

    // 5. Database transaction: Upsert NcrPeriod and NcrEmployeePage
    const monthNames = [
      '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
      'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
    ];
    const periodJudul = `NCR Gaji ${monthNames[bulan] || bulan} ${tahun}`;

    // Consolidated display file name
    const newDisplayNames = inputFiles.map(f => f.fileName).join(', ');
    let displayFileName = inputFiles.length === 1
      ? inputFiles[0].fileName
      : `${newDisplayNames.slice(0, 200)} (${inputFiles.length} Berkas PDF)`;

    const period = await prisma.$transaction(async (tx) => {
      const existing = await tx.ncrPeriod.findUnique({
        where: { bulan_tahun: { bulan, tahun } },
        select: { id: true, fileUrl: true, fileName: true }
      });

      if (existing) {
        if (mergeExisting && existing.fileName) {
          displayFileName = `${existing.fileName} + ${newDisplayNames}`.slice(0, 240);
        }
        try {
          const oldFull = resolveNcrPdfPath(previousOldFileToCleanup || existing.fileUrl);
          if (oldFull !== targetFilePath && fs.existsSync(oldFull)) {
            fs.unlinkSync(oldFull);
          }
        } catch (e) {
          console.warn('[ncrPdfService] Could not remove old file:', e);
        }

        await tx.ncrPeriod.delete({
          where: { id: existing.id }
        });
      }

      const newPeriod = await tx.ncrPeriod.create({
        data: {
          bulan,
          tahun,
          judul: periodJudul,
          fileName: displayFileName,
          fileUrl: publicRelativeUrl,
          totalOriginalPages,
          totalFilteredPages: totalKeptPages,
          totalEmployeesMatched: matchedEmployeePagesData.length,
          uploadedBy
        }
      });

      // Bulk insert employeePages with createMany (much faster than nested create)
      if (matchedEmployeePagesData.length > 0) {
        await tx.ncrEmployeePage.createMany({
          data: matchedEmployeePagesData.map(d => ({
            ncrPeriodId: newPeriod.id,
            employeeId: d.employeeId,
            nip: d.nip,
            nama: d.nama,
            unitNama: d.unitNama,
            pageNumber: d.newFilteredPageNumber,
            npwp: d.npwp,
            npwpLast4: d.npwpLast4
          }))
        });
      }

      return newPeriod;
    }, {
      timeout: 60000,
      maxWait: 15000
    });

    // 6. Sync extracted NPWPs back to Employee master data
    if (employeesToUpdateNpwp.size > 0) {
      emitProgress({
        stage: 'syncing',
        percent: 96,
        fileIndex: inputFiles.length,
        totalFiles: inputFiles.length,
        fileName: inputFiles[inputFiles.length - 1].fileName,
        currentPage: totalKeptPages,
        totalPages: totalOriginalPages,
        keptPages: totalKeptPages,
        matchedEmployees: matchedEmployeePagesData.length,
        message: `Menyinkronkan ${employeesToUpdateNpwp.size} NPWP pegawai ke master data...`
      });

      console.log(`[ncrPdfService] Syncing ${employeesToUpdateNpwp.size} newly extracted NPWPs to Employee master data...`);
      const updateEntries = Array.from(employeesToUpdateNpwp.entries());
      const chunkSize = 25;
      for (let i = 0; i < updateEntries.length; i += chunkSize) {
        const chunk = updateEntries.slice(i, i + chunkSize);
        await Promise.allSettled(chunk.map(([empId, npwpVal]) =>
          prisma.employee.update({
            where: { id: empId },
            data: { npwp: npwpVal }
          })
        ));
      }
    }

    const result: ProcessNcrResult = {
      periodId: period.id,
      bulan,
      tahun,
      fileName: displayFileName,
      filteredFilePath: targetFilePath,
      totalOriginalPages,
      totalFilteredPages: totalKeptPages,
      totalEmployeesMatched: matchedEmployeePagesData.length,
      discardedPagesCount: Math.max(0, totalOriginalPages - totalKeptPages),
      matchedUnits: Array.from(matchedUnitsSet)
    };

    emitProgress({
      stage: 'completed',
      percent: 100,
      fileIndex: inputFiles.length,
      totalFiles: inputFiles.length,
      fileName: inputFiles[inputFiles.length - 1].fileName,
      currentPage: totalKeptPages,
      totalPages: totalOriginalPages,
      keptPages: totalKeptPages,
      matchedEmployees: matchedEmployeePagesData.length,
      message: 'Pemrosesan NCR Gaji selesai.'
    });

    return result;
  },

  /**
   * Builds or loads a cached per-page school header index for a filtered NCR PDF.
   */
  async getOrBuildPageIndex(filteredPdfUrlOrPath: string): Promise<{ fullPath: string; pages: NcrPageIndexEntry[] }> {
    const fullPath = resolveNcrPdfPath(filteredPdfUrlOrPath);
    const stat = await fs.promises.stat(fullPath);

    const memCached = NCR_PAGE_INDEX_CACHE.get(fullPath);
    if (memCached && memCached.size === stat.size && memCached.mtimeMs === stat.mtimeMs) {
      setMemoryNcrIndexCache(fullPath, memCached);
      return { fullPath, pages: memCached.pages };
    }

    const diskCachePath = getNcrIndexCachePath(fullPath);
    try {
      if (fs.existsSync(diskCachePath)) {
        const raw = await fs.promises.readFile(diskCachePath, 'utf-8');
        const parsed = JSON.parse(raw) as NcrPageIndexCacheItem;
        if (parsed && parsed.size === stat.size && parsed.mtimeMs === stat.mtimeMs && Array.isArray(parsed.pages)) {
          setMemoryNcrIndexCache(fullPath, parsed);
          return { fullPath, pages: parsed.pages };
        }
      }
    } catch {
      // Cache miss or corrupt cache is safely ignored and rebuilt
    }

    const masterBytes = await fs.promises.readFile(fullPath);
    const extractedPages = await this.extractTextFromAllPages(masterBytes);
    const indexPages: NcrPageIndexEntry[] = extractedPages.map((pg) => {
      const headerRaw = extractSchoolHeaderFromNcrPage(pg.text);
      const headerCompact = headerRaw ? canonicalizeSchoolName(headerRaw).compact : null;
      return {
        pageNumber: pg.pageNumber,
        headerCompact: headerCompact || null,
        spacedText: headerCompact ? '' : canonicalizeSchoolName(pg.text).spaced
      };
    });

    const cacheItem: NcrPageIndexCacheItem = {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      pages: indexPages
    };
    setMemoryNcrIndexCache(fullPath, cacheItem);
    try {
      await fs.promises.mkdir(path.dirname(diskCachePath), { recursive: true });
      await fs.promises.writeFile(diskCachePath, JSON.stringify(cacheItem), 'utf-8');
    } catch {
      // Non-fatal if /tmp index write fails
    }

    return { fullPath, pages: indexPages };
  },

  /**
   * Finds all sequential 1-based page numbers in the NCR PDF matching a school name.
   */
  async findSchoolPageNumbers(filteredPdfUrlOrPath: string, schoolName: string): Promise<number[]> {
    const { pages } = await this.getOrBuildPageIndex(filteredPdfUrlOrPath);
    return matchSchoolPageNumbersFromIndex(pages, schoolName);
  },

  /**
   * Slices one or more pages from the filtered master PDF
   * and returns the binary PDF Buffer ready for streaming / download.
   */
  async extractSlipPagesPdf(filteredPdfUrlOrPath: string, pageNumbers: number[]): Promise<Uint8Array> {
    if (!Array.isArray(pageNumbers) || pageNumbers.length === 0) {
      throw new Error('Tidak ada halaman slip yang dipilih.');
    }

    const fullPath = resolveNcrPdfPath(filteredPdfUrlOrPath);
    const masterBytes = await fs.promises.readFile(fullPath);
    const masterDoc = await PDFDocument.load(masterBytes, { ignoreEncryption: true });

    const totalPages = masterDoc.getPageCount();
    const zeroBasedIndices: number[] = [];
    for (const p of pageNumbers) {
      if (p < 1 || p > totalPages) {
        throw new Error(`Nomor halaman slip (${p}) di luar jangkauan total halaman berkas (${totalPages})`);
      }
      zeroBasedIndices.push(p - 1);
    }

    const slicedDoc = await PDFDocument.create();
    const copiedPages = await slicedDoc.copyPages(masterDoc, zeroBasedIndices);
    for (const page of copiedPages) {
      slicedDoc.addPage(page);
    }

    return slicedDoc.save();
  },

  /**
   * Slices a single page (the employee's pay slip) from the filtered master PDF.
   */
  async extractEmployeeSlipPdf(filteredPdfUrlOrPath: string, pageNumber: number): Promise<Uint8Array> {
    return this.extractSlipPagesPdf(filteredPdfUrlOrPath, [pageNumber]);
  }
};
