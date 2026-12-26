import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { dashboardController } from '../controllers/dashboardController';
import { absensiController } from '../controllers/absensiController';
import { ekinerjaController } from '../controllers/ekinerjaController';
import { ncrPublicController } from '../controllers/ncrPublicController';
import { publicFormController } from '../controllers/publicFormController';
import { sheetPublicController } from '../controllers/sheetPublicController';
import { smartSheetController } from '../controllers/admin/smartSheetController';
import { cutiPublicController } from '../controllers/cutiPublicController';
import { liveChatController } from '../controllers/liveChatController';
import { publicLetterController } from '../controllers/publicLetterController';
import { checkMaintenance } from '../middleware/maintenanceMiddleware';
import { requireFeature } from '../middleware/featureMiddleware';
import { getUploadQueueStats, uploadQueueMiddleware } from '../middleware/uploadQueue';
import { presenceService } from '../services/presenceService';
import { getTenantUploadsDir, withTenantMulter } from '../lib/tenantContext';

const router = Router();

const getUploadDir = (req?: any) => getTenantUploadsDir(undefined, req);

// Configure multer for memory storage (Max 1MB per berkas)
const upload = withTenantMulter(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1 * 1024 * 1024 } // 1MB
}));

// Configure multer for form file uploads (disk storage, up to 10MB)
const formDiskUpload = withTenantMulter(multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, getUploadDir(req));
    },
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
      cb(null, 'form-' + uniqueSuffix + '-' + file.originalname.replace(/\s+/g, '_'));
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024 }
}));

// Configure multer for sheet cell file uploads (disk storage, up to 50MB ceiling)
const sheetCellUpload = withTenantMulter(multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, getUploadDir(req));
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const cleanBase = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e6);
      cb(null, `sheet-${uniqueSuffix}-${cleanBase}${ext}`);
    }
  }),
  limits: { fileSize: 50 * 1024 * 1024 }
}));

// Public Menus
router.get('/ping', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString(), env: process.env.NODE_ENV });
});
router.get('/', checkMaintenance('dashboard', 'Dashboard Utama'), dashboardController.show);

// Absensi & Klarifikasi
router.post('/absensi/verify-school', requireFeature('pub_absensi'), absensiController.verifySchool);
router.get('/absensi/reset-school', requireFeature('pub_absensi'), absensiController.resetSchool);
router.get('/absensi/export/excel', requireFeature('pub_absensi'), absensiController.exportExcel);
router.get('/absensi/export/pdf', requireFeature('pub_absensi'), absensiController.exportPdf);
router.get('/absensi', requireFeature('pub_absensi'), checkMaintenance('absensi', 'Rekap Absensi Harian'), absensiController.show);
router.post('/absensi/klarifikasi', requireFeature('pub_absensi'), checkMaintenance('klarifikasi', 'Pengajuan Klarifikasi Absensi'), uploadQueueMiddleware, upload.single('file'), absensiController.submitKlarifikasi);
router.post('/absensi/direct-update', requireFeature('pub_absensi'), absensiController.directUpdate);
router.post('/absensi/bulk-date-update', requireFeature('pub_absensi'), absensiController.bulkDateUpdate);

// Ekinerja
router.get('/ekinerja', requireFeature('pub_ekinerja'), checkMaintenance('ekinerja', 'Laporan E-Kinerja Pegawai'), ekinerjaController.show);
router.post('/ekinerja/submit', requireFeature('pub_ekinerja'), checkMaintenance('ekinerja', 'Pengunggahan Laporan E-Kinerja'), uploadQueueMiddleware, upload.fields([
  { name: 'fileHarian', maxCount: 1 },
  { name: 'fileBulanan', maxCount: 1 }
]), ekinerjaController.submitLaporan);

// NCR Gaji Pegawai
router.get('/ncr-gaji', requireFeature('pub_ncr_gaji'), checkMaintenance('ncr', 'NCR Gaji Pegawai'), ncrPublicController.show);
router.get('/ncr-gaji/search-employees', requireFeature('pub_ncr_gaji'), ncrPublicController.searchEmployees);
router.post('/ncr-gaji/check', requireFeature('pub_ncr_gaji'), checkMaintenance('ncr', 'NCR Gaji Pegawai'), ncrPublicController.checkEligibility);
router.post('/ncr-gaji/download', requireFeature('pub_ncr_gaji'), checkMaintenance('ncr', 'NCR Gaji Pegawai'), ncrPublicController.downloadSlip);
router.post('/ncr-gaji/download-school', requireFeature('pub_ncr_gaji'), checkMaintenance('ncr', 'NCR Gaji Pegawai'), ncrPublicController.downloadSchoolSlip);

// Rekap Cuti Pegawai (Cek Mandiri Pengunjung)
router.get('/cuti', requireFeature('pub_cuti'), cutiPublicController.show);

// Generator Surat / Formulir Mandiri
router.get('/surat', requireFeature('pub_surat_generator'), publicLetterController.list);
router.get('/surat/:slug', requireFeature('pub_surat_generator'), publicLetterController.showForm);
router.post('/surat/:slug/lookup-nip', requireFeature('pub_surat_generator'), publicLetterController.lookupNip);
router.post('/surat/:slug/generate', requireFeature('pub_surat_generator'), publicLetterController.generate);

// Dynamic Forms (Public & Pegawai)
router.get('/form/:slug', publicFormController.renderForm);
router.post('/form/:slug/submit', formDiskUpload.any(), publicFormController.submitForm);
router.get('/form/:slug/success', publicFormController.renderSuccess);

router.get('/sheet/:slug', sheetPublicController.show);
router.post('/sheet/:slug/verify-nip', sheetPublicController.verifyNip);
router.post('/sheet/:slug/lock-row', sheetPublicController.lockRow);
router.post('/sheet/:slug/save-row', sheetPublicController.saveRow);
router.post('/sheet/:slug/upload-cell', sheetCellUpload.single('file'), sheetPublicController.uploadCellFile);
router.post('/sheet/:slug/bulk-save', sheetPublicController.bulkSave);
router.get('/sheet/:slug/export', sheetPublicController.exportXlsx);

// Smart Sheets (Grid Spreadsheet Interaktif)
router.get('/s/:slug', smartSheetController.viewGrid);
router.get('/smart-sheet/:id/export', smartSheetController.exportXlsx);
router.get('/smart-sheet/:slug', smartSheetController.viewGrid);
router.post('/smart-sheet/:id/save', smartSheetController.saveGrid);
router.post('/smart-sheet/:id/upload-cell', sheetCellUpload.single('file'), smartSheetController.uploadCellFile);
router.post('/smart-sheet/:id/rename-cell-file', smartSheetController.renameCellFile);

// Real-time Presence Heartbeat
router.post('/api/presence/ping', (req, res) => {
  const clientId = req.body?.clientId || (req.session as any)?.id || req.ip || 'anonymous';
  const isAdmin = !!(req.session as any)?.user;
  const path = req.body?.path || '/';
  presenceService.recordPing(clientId, isAdmin ? 'ADMIN' : 'PUBLIC', path);
  res.json({ ok: true });
});

router.post('/api/presence/leave', (req, res) => {
  const clientId = req.body?.clientId || (req.session as any)?.id || req.ip;
  if (clientId) {
    presenceService.recordLeave(clientId);
  }
  res.json({ ok: true });
});

// Live Chat Publik (Verifikasi NIP Pegawai -> CS Admin & Room Pegawai)
const chatMediaUpload = withTenantMulter(
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 },
  })
);
router.post('/api/live-chat/verify', requireFeature('pub_live_chat'), liveChatController.verifyAndLoad);
router.post('/api/live-chat/read-cs', requireFeature('pub_live_chat'), liveChatController.markEmployeeCsRead);
router.post('/api/live-chat/send', requireFeature('pub_live_chat'), liveChatController.sendPublicMessage);
router.get('/api/queue-status', (_req, res) => {
  res.json(getUploadQueueStats());
});
router.post('/api/live-chat/upload', requireFeature('pub_live_chat'), uploadQueueMiddleware, chatMediaUpload.single('file'), liveChatController.uploadPublicMedia);

export default router;
