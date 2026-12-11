import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { PDFDocument } from 'pdf-lib';
import { isGenuinePdfMulterFile, isValidPdfBuffer } from './fileValidation';

const execFileAsync = promisify(execFile);

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png']);
const OFFICE_EXTENSIONS = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'csv',
]);

/**
 * Replaces the file extension with .pdf.
 */
function toPdfFilename(originalname: string): string {
  const base = path.basename(originalname || 'document', path.extname(originalname || ''));
  return `${base}.pdf`;
}

/**
 * Converts a JPG or PNG buffer into a single-page PDF buffer using pdf-lib.
 */
async function convertImageBufferToPdf(buffer: Buffer, ext: string): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const image = ext === 'png' ? await pdfDoc.embedPng(buffer) : await pdfDoc.embedJpg(buffer);
  const page = pdfDoc.addPage([image.width, image.height]);
  page.drawImage(image, {
    x: 0,
    y: 0,
    width: image.width,
    height: image.height,
  });
  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

/**
 * Converts an Office document buffer to PDF using LibreOffice (soffice) in headless mode.
 */
async function convertOfficeBufferToPdf(buffer: Buffer, ext: string): Promise<Buffer> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpeg-pdf-'));
  const inputPath = path.join(tempDir, `input.${ext}`);
  const outputPath = path.join(tempDir, 'input.pdf');

  try {
    fs.writeFileSync(inputPath, buffer);

    const commands = process.platform === 'win32'
      ? ['soffice', 'C:\\Program Files\\LibreOffice\\program\\soffice.exe']
      : ['soffice', 'libreoffice'];

    let converted = false;
    let lastError: unknown;

    for (const cmd of commands) {
      try {
        await execFileAsync(
          cmd,
          ['--headless', '--norestore', '--invisible', '--nodefault', '--nolockcheck', '--convert-to', 'pdf', '--outdir', tempDir, inputPath],
          { timeout: 30000 }
        );
        if (fs.existsSync(outputPath)) {
          converted = true;
          break;
        }
      } catch (err) {
        lastError = err;
      }
    }

    if (!converted || !fs.existsSync(outputPath)) {
      throw lastError instanceof Error
        ? lastError
        : new Error('LibreOffice (soffice) tidak tersedia atau gagal mengonversi dokumen.');
    }

    const pdfBuffer = fs.readFileSync(outputPath);
    if (!isValidPdfBuffer(pdfBuffer)) {
      throw new Error('Hasil konversi dokumen bukan file PDF yang valid.');
    }
    return pdfBuffer;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Ensures an uploaded Multer file (memoryStorage) is a genuine PDF.
 * - PDF files are returned unchanged.
 * - JPG/PNG images are converted to PDF via pdf-lib.
 * - Office documents are converted to PDF via LibreOffice.
 */
export async function convertMulterFileToPdf(file: Express.Multer.File): Promise<Express.Multer.File> {
  if (isGenuinePdfMulterFile(file)) {
    return file;
  }

  if (!file.buffer) {
    throw new Error('Buffer file tidak tersedia untuk konversi PDF.');
  }

  const ext = (file.originalname || '').split('.').pop()?.toLowerCase() || '';

  let pdfBuffer: Buffer;
  if (IMAGE_EXTENSIONS.has(ext)) {
    pdfBuffer = await convertImageBufferToPdf(file.buffer, ext);
  } else if (OFFICE_EXTENSIONS.has(ext)) {
    pdfBuffer = await convertOfficeBufferToPdf(file.buffer, ext);
  } else {
    throw new Error('Format berkas tidak didukung! Gunakan PDF, gambar (JPG/PNG), atau dokumen Office (Word/Excel/PowerPoint).');
  }

  return {
    ...file,
    buffer: pdfBuffer,
    size: pdfBuffer.length,
    mimetype: 'application/pdf',
    originalname: toPdfFilename(file.originalname),
  };
}
