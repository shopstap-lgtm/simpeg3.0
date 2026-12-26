import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { authController } from '../controllers/admin/authController';
import { klarifikasiController } from '../controllers/admin/klarifikasiController';
import { ekinerjaReviewController } from '../controllers/admin/ekinerjaReviewController';
import { cmsController } from '../controllers/admin/cmsController';
import { usersController } from '../controllers/admin/usersController';
import { pegawaiAdminController } from '../controllers/admin/pegawaiAdminController';
import { employeeController } from '../controllers/admin/employeeController';
import { uploadAbsensiController } from '../controllers/admin/uploadAbsensiController';
import { unitKerjaController } from '../controllers/admin/unitKerjaController';
import { fileManagerController } from '../controllers/admin/fileManagerController';
import { ncrAdminController } from '../controllers/admin/ncrAdminController';
import { formController } from '../controllers/admin/formController';
import { sheetAdminController } from '../controllers/admin/sheetAdminController';
import { smartSheetController } from '../controllers/admin/smartSheetController';
import { cutiAdminController } from '../controllers/admin/cutiAdminController';
import { letterAdminController } from '../controllers/admin/letterAdminController';
import { liveChatController } from '../controllers/liveChatController';
import { requireAdmin, requireSuperAdmin, requireSuperAdminOrDinas, requireNonDinas, requireMenuAccess } from '../middleware/requireAdmin';
import { uploadQueueMiddleware } from '../middleware/uploadQueue';
import { presenceService } from '../services/presenceService';
import { getTenantUploadsDir, withTenantMulter } from '../lib/tenantContext';

const router = Router();

const getUploadDir = (req?: any) => getTenantUploadsDir(undefined, req);

const diskStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, getUploadDir(req));
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + '-' + file.originalname.replace(/\s+/g, '_'));
  }
});

const diskUpload = withTenantMulter(multer({
  storage: diskStorage,
  limits: { fileSize: 1 * 1024 * 1024 } // 1MB
}));

const ncrDiskUpload = withTenantMulter(multer({
  storage: diskStorage,
  limits: { fileSize: 250 * 1024 * 1024 } // 250MB for master 1-Kabupaten PDF
}));

const memoryUpload = withTenantMulter(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1 * 1024 * 1024 } // 1MB
}));

const smartSheetExcelUpload = withTenantMulter(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB for Excel / CSV table replacement
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (['.xlsx', '.xls', '.csv'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Format file harus .xlsx, .xls, atau .csv'));
    }
  }
}));

const docxTemplateUpload = withTenantMulter(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB .docx Word template
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext === '.docx') {
      cb(null, true);
    } else {
      cb(new Error('Format file template harus Microsoft Word (.docx)'));
    }
  }
}));

// Sheet cell file upload (up to 50MB ceiling)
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

// Surat Cuti file upload (PDF/gambar up to 15MB)
const cutiUpload = withTenantMulter(multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, getUploadDir(req));
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const cleanBase = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50);
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e6);
      cb(null, `SURAT_CUTI_${uniqueSuffix}_${cleanBase}${ext}`);
    }
  }),
  limits: { fileSize: 15 * 1024 * 1024 }
}));

// 1. Public Admin Auth Routes
router.get('/login', authController.showLogin);
router.post('/login', authController.login);
router.get('/logout', authController.logout);

// 2. Protected Admin Routes (Require Admin Authentication)
router.use(requireAdmin);

// Klarifikasi Absensi
// ⚠️ Export routes and bulk routes MUST be before :id routes
router.get('/klarifikasi/export/excel', klarifikasiController.exportExcel);
router.get('/klarifikasi/export/pdf', klarifikasiController.exportPdf);
router.get('/klarifikasi', klarifikasiController.show);
router.post('/klarifikasi/bulk-approve', klarifikasiController.bulkApprove);
router.post('/klarifikasi/bulk-reject', klarifikasiController.bulkReject);
router.post('/klarifikasi/bulk-delete', klarifikasiController.bulkDelete);
router.post('/klarifikasi/:id/approve', klarifikasiController.approve);
router.post('/klarifikasi/:id/reject', klarifikasiController.reject);
router.post('/klarifikasi/:id/delete', klarifikasiController.delete);

// Upload Rekap Absensi
router.get('/upload-absensi', requireMenuAccess('upload_absensi'), uploadAbsensiController.show);
router.post('/upload-absensi', requireMenuAccess('upload_absensi'), diskUpload.array('excelFiles', 60), uploadAbsensiController.processUpload);
router.post('/upload-absensi/reset', requireMenuAccess('upload_absensi'), uploadAbsensiController.resetAttendance);

// Ekinerja Review
// ⚠️ Export routes MUST be before :id routes, otherwise Express treats "export" as :id value
router.get('/ekinerja-review/export/excel', requireMenuAccess('ekinerja'), ekinerjaReviewController.exportExcel);
router.get('/ekinerja-review/export/pdf', requireMenuAccess('ekinerja'), ekinerjaReviewController.exportPdf);
router.get('/ekinerja-review', requireMenuAccess('ekinerja'), ekinerjaReviewController.show);
router.post('/ekinerja-review/:id/review', requireMenuAccess('ekinerja'), ekinerjaReviewController.review);
router.post('/ekinerja-review/:id/score', requireMenuAccess('ekinerja'), ekinerjaReviewController.review);
router.post('/ekinerja-review/:id/delete', requireMenuAccess('ekinerja'), ekinerjaReviewController.deleteReview);

// Bulk Download seluruh berkas fisik uploads dalam satu file .tar.gz
router.get('/backup/uploads-zip', (req, res) => {
  const uploadsDir = getTenantUploadsDir();
  if (!fs.existsSync(uploadsDir)) {
    return res.status(404).send('Folder uploads belum ada.');
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  const archiveName = `simpeg-backup-uploads-${dateStr}.tar.gz`;

  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${archiveName}"`);

  const { spawn } = require('child_process');
  const tar = spawn('tar', ['-czf', '-', '-C', uploadsDir, '.']);

  tar.stdout.pipe(res);
  tar.stderr.on('data', (data: any) => console.error(`[Backup Tar Error]: ${data}`));
  tar.on('close', (code: any) => {
    if (code !== 0) console.warn(`Tar process exited with code ${code}`);
  });
});

// Master Data Pegawai Import (Excel / CSV)
router.get('/employees/template', requireMenuAccess('pegawai'), employeeController.downloadTemplate);
router.post('/employees/import', requireMenuAccess('pegawai'), memoryUpload.single('employeeFile'), employeeController.importExcel);

// 3. Dynamic Menu Protected Routes (Based on Menu Permissions Matrix)
// Master Data Pegawai CRUD
router.get('/pegawai', requireMenuAccess('pegawai'), pegawaiAdminController.show);
router.post('/pegawai/create', requireMenuAccess('pegawai'), pegawaiAdminController.create);
router.post('/pegawai/bulk-status', requireMenuAccess('pegawai'), pegawaiAdminController.bulkStatus);
router.post('/pegawai/bulk-delete', requireMenuAccess('pegawai'), pegawaiAdminController.bulkDelete);
router.post('/pegawai/:id/update', requireMenuAccess('pegawai'), pegawaiAdminController.update);
router.post('/pegawai/:id/toggle', requireMenuAccess('pegawai'), pegawaiAdminController.toggleActive);
router.post('/pegawai/:id/delete', requireMenuAccess('pegawai'), pegawaiAdminController.delete);

// CMS Config
router.get('/cms', requireMenuAccess('cms'), cmsController.show);
router.post('/cms', requireMenuAccess('cms'), cmsController.update);
router.post('/cms/maintenance', requireMenuAccess('cms'), cmsController.updateMaintenance);
router.post('/cms/klarifikasi-policy', requireMenuAccess('cms'), cmsController.updateKlarifikasiPolicy);

// User Management
router.get('/users', requireSuperAdmin, usersController.show);
router.post('/users/create', requireSuperAdmin, usersController.create);
router.post('/users/menu-permissions', requireSuperAdmin, usersController.updateMenuPermissions);
router.post('/users/menu-permissions/reset', requireSuperAdmin, usersController.resetMenuPermissions);
router.post('/users/:id/update', requireSuperAdmin, usersController.updateUser);
router.post('/users/:id/toggle', requireSuperAdmin, usersController.toggleActive);
router.post('/users/:id/delete', requireSuperAdmin, usersController.deleteUser);

// Data Unit Kerja / Sekolah
router.get('/unit-kerja', requireMenuAccess('unit_kerja'), unitKerjaController.show);
router.post('/unit-kerja/create', requireMenuAccess('unit_kerja'), unitKerjaController.create);
router.post('/unit-kerja/bulk-delete', requireMenuAccess('unit_kerja'), unitKerjaController.bulkDelete);
router.post('/unit-kerja/bulk-kategori', requireMenuAccess('unit_kerja'), unitKerjaController.bulkKategori);
router.post('/unit-kerja/:id/update', requireMenuAccess('unit_kerja'), unitKerjaController.update);
router.post('/unit-kerja/:id/delete', requireMenuAccess('unit_kerja'), unitKerjaController.delete);

// Manajemen Berkas Upload (Explorer Mode per Kecamatan)
router.get('/files', requireMenuAccess('files'), fileManagerController.show);
router.post('/files/mkdir', requireMenuAccess('files'), fileManagerController.createFolder);
router.post('/files/upload', requireMenuAccess('files'), uploadQueueMiddleware, diskUpload.array('files', 50), fileManagerController.uploadFile);
router.post('/files/rename', requireMenuAccess('files'), fileManagerController.renameFile);
router.post('/files/delete', requireMenuAccess('files'), fileManagerController.deleteFile);
router.post('/files/bulk-delete', requireMenuAccess('files'), fileManagerController.bulkDeleteFiles);
router.get('/files/download-folder', requireMenuAccess('files'), fileManagerController.downloadFolder);
router.get('/files/download-all', requireMenuAccess('files'), fileManagerController.downloadAll);
router.get('/files/download-month', requireMenuAccess('files'), fileManagerController.downloadByMonth);
router.post('/files/download-selected', requireMenuAccess('files'), fileManagerController.downloadSelected);
router.post('/files/standardize-names', requireMenuAccess('files'), fileManagerController.standardizeNames);

// 8. Kelola Master NCR Gaji
router.get('/ncr-gaji', requireMenuAccess('ncr_gaji'), ncrAdminController.show);
router.post('/ncr-gaji/upload', requireMenuAccess('ncr_gaji'), ncrDiskUpload.fields([{ name: 'files', maxCount: 5 }, { name: 'file', maxCount: 1 }]), ncrAdminController.uploadMaster);
router.get('/ncr-gaji/jobs/active', requireMenuAccess('ncr_gaji'), ncrAdminController.activeJob);
router.get('/ncr-gaji/jobs/:jobId', requireMenuAccess('ncr_gaji'), ncrAdminController.jobStatus);
router.get('/ncr-gaji/:id/detail', requireMenuAccess('ncr_gaji'), ncrAdminController.detail);
router.post('/ncr-gaji/update-npwp', requireMenuAccess('ncr_gaji'), ncrAdminController.updateNpwp);
router.post('/ncr-gaji/:id/delete', requireMenuAccess('ncr_gaji'), ncrAdminController.deletePeriod);

// 9. Kelola Formulir Dinamis (Form Builder)
router.get('/forms', requireMenuAccess('forms'), formController.list);
router.get('/forms/create', requireMenuAccess('forms'), formController.renderCreate);
router.post('/forms/create', requireMenuAccess('forms'), formController.create);
router.get('/forms/:id/edit', requireMenuAccess('forms'), formController.renderEdit);
router.post('/forms/:id/edit', requireMenuAccess('forms'), formController.update);
router.post('/forms/:id/toggle-status', requireMenuAccess('forms'), formController.toggleStatus);
router.post('/forms/:id/delete', requireMenuAccess('forms'), formController.delete);
router.get('/forms/:id/responses', requireMenuAccess('forms'), formController.responses);
router.post('/forms/:id/responses/:responseId/delete', requireMenuAccess('forms'), formController.deleteResponse);
router.get('/forms/:id/export-excel', requireMenuAccess('forms'), formController.exportExcel);

// 9b. Generator Surat & Formulir (.docx -> PDF Cetak)
router.get('/surat-generator', requireMenuAccess('surat_generator'), letterAdminController.list);
router.get('/surat-generator/create', requireMenuAccess('surat_generator'), letterAdminController.renderCreate);
router.get('/surat-generator/sample-docx', requireMenuAccess('surat_generator'), letterAdminController.sampleDocx);
router.post('/surat-generator/create', requireMenuAccess('surat_generator'), docxTemplateUpload.single('templateFile'), letterAdminController.create);
router.get('/surat-generator/:id/edit', requireMenuAccess('surat_generator'), letterAdminController.renderEdit);
router.post('/surat-generator/:id/edit', requireMenuAccess('surat_generator'), docxTemplateUpload.single('templateFile'), letterAdminController.update);
router.get('/surat-generator/:id/download-template', requireMenuAccess('surat_generator'), letterAdminController.downloadTemplate);
router.post('/surat-generator/:id/toggle-status', requireMenuAccess('surat_generator'), letterAdminController.toggleStatus);
router.post('/surat-generator/:id/delete', requireMenuAccess('surat_generator'), letterAdminController.delete);
router.get('/surat-generator/:id/generate', requireMenuAccess('surat_generator'), letterAdminController.renderGenerate);
router.post('/surat-generator/:id/generate', requireMenuAccess('surat_generator'), letterAdminController.processGenerate);
router.get('/surat-generator/:id/logs', requireMenuAccess('surat_generator'), letterAdminController.logs);
router.get('/surat-generator/:id/logs/export', requireMenuAccess('surat_generator'), letterAdminController.exportLogsExcel);

// 10. Kelola Spreadsheet Dinamis (Google Sheet Builder)
router.get('/sheets', requireMenuAccess('forms'), sheetAdminController.list);
router.get('/sheets/create', requireMenuAccess('forms'), sheetAdminController.renderCreate);
router.post('/sheets/create', requireMenuAccess('forms'), sheetAdminController.create);
router.get('/sheets/:id/edit', requireMenuAccess('forms'), sheetAdminController.renderEdit);
router.post('/sheets/:id/edit', requireMenuAccess('forms'), sheetAdminController.update);
router.get('/sheets/:id/manage', requireMenuAccess('forms'), sheetAdminController.manage);
router.post('/sheets/:id/rows', requireMenuAccess('forms'), sheetAdminController.addRow);
router.post('/sheets/:id/rows/:rowId', requireMenuAccess('forms'), sheetAdminController.saveRow);
router.post('/sheets/:id/rows/:rowId/delete', requireMenuAccess('forms'), sheetAdminController.deleteRow);
router.post('/sheets/:id/upload-cell', requireMenuAccess('forms'), sheetCellUpload.single('file'), sheetAdminController.uploadCellFile);
router.post('/sheets/:id/bulk-save', requireMenuAccess('forms'), sheetAdminController.bulkSave);
router.get('/sheets/:id/export', requireMenuAccess('forms'), sheetAdminController.exportXlsx);
router.post('/sheets/:id/toggle-status', requireMenuAccess('forms'), sheetAdminController.toggleStatus);
router.post('/sheets/:id/delete', requireMenuAccess('forms'), sheetAdminController.deleteSheet);
router.post('/sheets/:id/columns', requireMenuAccess('forms'), sheetAdminController.addColumn);
router.post('/sheets/:id/columns/:colKey/delete', requireMenuAccess('forms'), sheetAdminController.deleteColumn);
router.post('/sheets/:id/columns/:colKey/restore', requireMenuAccess('forms'), sheetAdminController.restoreColumn);
router.post('/sheets/:id/columns/:colKey/toggle-public-value', requireMenuAccess('forms'), sheetAdminController.togglePublicValue);
router.post('/sheets/:id/columns/update', requireMenuAccess('forms'), sheetAdminController.updateColumns);
router.post('/sheets/:id/columns/visibility', requireMenuAccess('forms'), sheetAdminController.updateColumnsVisibility);

// ==========================================
// SMART SHEETS (DATAGRID BARU)
// ==========================================
router.get('/smart-sheets', requireMenuAccess('forms'), smartSheetController.index);
router.post('/smart-sheets', requireMenuAccess('forms'), smartSheetController.create);
router.post('/smart-sheets/import-excel/preview', requireMenuAccess('forms'), smartSheetExcelUpload.single('file'), smartSheetController.previewExcelImport);
router.post('/smart-sheets/import-excel', requireMenuAccess('forms'), smartSheetExcelUpload.single('file'), smartSheetController.importExcel);
router.get('/smart-sheets/:slug', requireMenuAccess('forms'), smartSheetController.viewGrid);
router.post('/smart-sheets/:id/save', requireMenuAccess('forms'), smartSheetController.saveGrid);
router.post('/smart-sheets/:id/upload-cell', requireMenuAccess('forms'), sheetCellUpload.single('file'), smartSheetController.uploadCellFile);
router.post('/smart-sheets/:id/rename-cell-file', requireMenuAccess('forms'), smartSheetController.renameCellFile);
router.post('/smart-sheets/:id/import', requireMenuAccess('forms'), smartSheetController.importData);
router.get('/smart-sheets/:id/export', requireMenuAccess('forms'), smartSheetController.exportXlsx);
router.get('/smart-sheets/:id/versions', requireMenuAccess('forms'), smartSheetController.listVersions);
router.get('/smart-sheets/:id/versions/:versionId', requireMenuAccess('forms'), smartSheetController.getVersionDetail);
router.post('/smart-sheets/:id/versions/create', requireMenuAccess('forms'), smartSheetController.createVersion);
router.post('/smart-sheets/:id/versions/:versionId/restore', requireMenuAccess('forms'), smartSheetController.restoreVersion);
router.post('/smart-sheets/:id/toggle-status', requireMenuAccess('forms'), smartSheetController.toggleStatus);
router.post('/smart-sheets/:id/slug', requireMenuAccess('forms'), smartSheetController.updateSlug);
router.post('/smart-sheets/:id/delete', requireMenuAccess('forms'), smartSheetController.delete);

// ==========================================
// 11. REKAP CUTI PEGAWAI (ADMIN)
// ==========================================
router.get('/cuti', requireMenuAccess('cuti'), cutiAdminController.show);
router.get('/cuti/export/excel', requireMenuAccess('cuti'), cutiAdminController.exportExcel);
router.post('/cuti', requireMenuAccess('cuti'), cutiUpload.single('suratCuti'), cutiAdminController.create);
router.post('/cuti/upload-auto', requireMenuAccess('cuti'), cutiUpload.array('suratCuti', 200), cutiAdminController.uploadSuratAuto);
router.post('/cuti/bulk-delete', requireMenuAccess('cuti'), cutiAdminController.bulkDelete);
router.post('/cuti/:id/update', requireMenuAccess('cuti'), cutiUpload.single('suratCuti'), cutiAdminController.update);
router.post('/cuti/:id/upload', requireMenuAccess('cuti'), cutiUpload.single('suratCuti'), cutiAdminController.uploadSurat);
router.post('/cuti/:id/delete', requireMenuAccess('cuti'), cutiAdminController.delete);

// 12. Real-time Online Users Stats (Admin Only - already protected by router.use(requireAdmin))
router.get('/api/online-users', (_req, res) => {
  res.json({
    success: true,
    ...presenceService.getOnlineStats()
  });
});

// 13. LIVE CHAT PEGAWAI (ADMIN)
const adminChatMediaUpload = withTenantMulter(
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 },
  })
);
router.get('/live-chat', requireMenuAccess('live_chat'), liveChatController.showAdmin);
router.get('/live-chat/threads/:threadId', requireMenuAccess('live_chat'), liveChatController.getAdminThreadMessages);
router.post('/live-chat/reply', requireMenuAccess('live_chat'), liveChatController.sendAdminReply);
router.post('/live-chat/upload', requireMenuAccess('live_chat'), uploadQueueMiddleware, adminChatMediaUpload.single('file'), liveChatController.uploadAdminMedia);
router.post('/live-chat/global/:messageId/delete', requireMenuAccess('live_chat'), liveChatController.deleteGlobalMessage);
router.post('/live-chat/cs/:messageId/delete', requireMenuAccess('live_chat'), liveChatController.deleteCsMessage);
router.post('/live-chat/threads/:threadId/delete', requireMenuAccess('live_chat'), liveChatController.deleteCsThread);

export default router;
