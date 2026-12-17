import 'dotenv/config';
import fs from 'fs';
import { getKecamatanBySlug } from '../config/kecamatan';
import { runWithTenant } from '../lib/tenantContext';
import { disconnectAllPrisma } from '../lib/prisma';
import { ncrPdfService, ProcessNcrFileItem } from '../services/ncrPdfService';

interface WorkerPayload {
  tenantSlug: string;
  files: ProcessNcrFileItem[];
  bulan: number;
  tahun: number;
  uploadedBy: string;
  mergeExisting: boolean;
}

function sendMsg(msg: Record<string, any>) {
  if (typeof process.send === 'function') {
    process.send(msg);
  }
}

function cleanupTempFiles(files: ProcessNcrFileItem[]) {
  for (const f of files) {
    try {
      if (f?.filePath && fs.existsSync(f.filePath)) {
        fs.unlinkSync(f.filePath);
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

let started = false;

process.on('message', async (payload: WorkerPayload) => {
  if (started) return;
  started = true;

  const files = Array.isArray(payload?.files) ? payload.files : [];
  try {
    const tenant = getKecamatanBySlug(payload.tenantSlug);
    if (!tenant) {
      throw new Error(`Kecamatan tidak dikenal: ${payload.tenantSlug}`);
    }

    const result = await runWithTenant(tenant, () =>
      ncrPdfService.processMasterNcrPdf({
        files,
        bulan: payload.bulan,
        tahun: payload.tahun,
        uploadedBy: payload.uploadedBy || 'Admin Korwil',
        mergeExisting: Boolean(payload.mergeExisting),
        onProgress: (progress) => {
          sendMsg({ type: 'progress', progress });
        }
      })
    );

    cleanupTempFiles(files);
    await disconnectAllPrisma().catch(() => {});
    sendMsg({ type: 'done', result });
    process.exit(0);
  } catch (err: any) {
    cleanupTempFiles(files);
    await disconnectAllPrisma().catch(() => {});
    sendMsg({
      type: 'error',
      message: err?.message || 'Gagal memproses berkas PDF master NCR Gaji.'
    });
    process.exit(1);
  }
});
