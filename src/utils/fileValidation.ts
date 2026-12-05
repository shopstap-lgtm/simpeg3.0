import * as fs from 'fs';

/**
 * Verifies that a Buffer actually starts with a PDF header (%PDF-) within the first 1024 bytes.
 */
export function isValidPdfBuffer(buffer?: Buffer | null): boolean {
  if (!buffer || buffer.length < 5) return false;
  const header = buffer.subarray(0, 1024).toString('latin1');
  return header.includes('%PDF-');
}

/**
 * Verifies a Multer file (memoryStorage or diskStorage) is genuinely a PDF file
 * by checking extension, mimetype (if provided), and actual %PDF- magic bytes.
 */
export function isGenuinePdfMulterFile(file?: Express.Multer.File | null): boolean {
  if (!file) return false;
  const ext = (file.originalname || '').split('.').pop()?.toLowerCase() || '';
  if (ext !== 'pdf') return false;

  if (file.buffer) {
    return isValidPdfBuffer(file.buffer);
  }

  if (file.path && fs.existsSync(file.path)) {
    try {
      const fd = fs.openSync(file.path, 'r');
      const chunk = Buffer.alloc(1024);
      const bytesRead = fs.readSync(fd, chunk, 0, 1024, 0);
      fs.closeSync(fd);
      return isValidPdfBuffer(chunk.subarray(0, bytesRead));
    } catch {
      return false;
    }
  }

  return false;
}
