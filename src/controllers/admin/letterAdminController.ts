import { Request, Response } from 'express';
import * as XLSX from 'xlsx';
import prisma from '../../lib/prisma';
import { getKecamatanName } from '../../lib/tenantContext';
import {
  AUTO_FIELD_CATALOG,
  EMPLOYEE_LETTER_SELECT,
  LetterPlaceholderConfig,
  buildLetterRenderData,
  buildZipFromDocxFiles,
  createSampleSuratDocxBuffer,
  extractPlaceholdersFromDocx,
  normalizePlaceholderPayload,
  renderLetterDocx,
  sanitizeDownloadFilename,
  validateManualInputs
} from '../../services/letterGeneratorService';

function cleanSlug(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function setFlashToast(req: Request, type: 'success' | 'warning' | 'error', message: string) {
  if ((req as any).session) {
    (req as any).session.toast = { type, message };
  }
}

export const letterAdminController = {
  // 1. Daftar semua template surat
  list: async (req: Request, res: Response) => {
    try {
      const templates = await prisma.letterTemplate.findMany({
        select: {
          id: true,
          slug: true,
          title: true,
          category: true,
          description: true,
          fileName: true,
          placeholders: true,
          requirePegawaiNip: true,
          accessMode: true,
          status: true,
          createdBy: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { logs: true } }
        },
        orderBy: { createdAt: 'desc' }
      });

      const toast = (req as any).session?.toast || null;
      if ((req as any).session) delete (req as any).session.toast;

      return res.render('admin/surat-generator/index', {
        title: `Generator Surat & Formulir - SIMPEG ${getKecamatanName()}`,
        page: 'admin-surat-generator',
        user: (req as any).session?.user,
        templates,
        toast
      });
    } catch (error) {
      console.error('Error in letterAdminController.list:', error);
      return res.status(500).render('partials/404', {
        title: 'Terjadi Kesalahan',
        message: 'Gagal memuat daftar template surat.'
      });
    }
  },

  // 2. Halaman buat template baru
  renderCreate: async (req: Request, res: Response) => {
    const toast = (req as any).session?.toast || null;
    if ((req as any).session) delete (req as any).session.toast;

    return res.render('admin/surat-generator/form', {
      title: `Buat Template Surat - SIMPEG ${getKecamatanName()}`,
      page: 'admin-surat-generator',
      user: (req as any).session?.user,
      template: null,
      isEdit: false,
      autoCatalog: AUTO_FIELD_CATALOG,
      toast
    });
  },

  // 3. Download contoh template .docx siap pakai
  sampleDocx: async (_req: Request, res: Response) => {
    try {
      const buf = createSampleSuratDocxBuffer(getKecamatanName());
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', 'attachment; filename="Contoh_Template_Surat_SIMPEG.docx"');
      return res.send(buf);
    } catch (error) {
      console.error('Error creating sample docx:', error);
      return res.status(500).send('Gagal membuat contoh file .docx.');
    }
  },

  // 4. Proses upload .docx & buat template baru
  create: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      const { title, slug, category, description, accessMode, requirePegawaiNip, status } = req.body;
      const file = req.file;

      if (!title || !String(title).trim()) {
        setFlashToast(req, 'error', 'Judul template surat wajib diisi.');
        return res.redirect('/admin/surat-generator/create');
      }
      if (!file || !file.buffer) {
        setFlashToast(req, 'error', 'Silakan unggah file template Microsoft Word (.docx).');
        return res.redirect('/admin/surat-generator/create');
      }

      const finalSlug = cleanSlug(slug || title) || `surat-${Date.now()}`;
      const existingSlug = await prisma.letterTemplate.findUnique({ where: { slug: finalSlug }, select: { id: true } });
      if (existingSlug) {
        setFlashToast(req, 'error', `Slug "${finalSlug}" sudah digunakan. Silakan pakai slug lain.`);
        return res.redirect('/admin/surat-generator/create');
      }

      const detectedPlaceholders = extractPlaceholdersFromDocx(file.buffer);

      const created = await prisma.letterTemplate.create({
        data: {
          title: String(title).trim(),
          slug: finalSlug,
          category: String(category || 'Surat Dinas').trim(),
          description: description ? String(description).trim() : null,
          fileName: file.originalname || `${finalSlug}.docx`,
          fileBytes: file.buffer,
          placeholders: detectedPlaceholders as any,
          requirePegawaiNip: requirePegawaiNip === 'true' || requirePegawaiNip === 'on' || requirePegawaiNip === '1',
          accessMode: accessMode === 'ADMIN_ONLY' ? 'ADMIN_ONLY' : 'PUBLIC',
          status: ['ACTIVE', 'DRAFT', 'CLOSED'].includes(status) ? status : 'ACTIVE',
          createdBy: user?.namaLengkap || 'Admin'
        }
      });

      setFlashToast(
        req,
        'success',
        `Template berhasil dibuat (${detectedPlaceholders.length} placeholder terdeteksi). Periksa dan sesuaikan jenis isian di bawah ini.`
      );
      return res.redirect(`/admin/surat-generator/${created.id}/edit`);
    } catch (error: any) {
      console.error('Error in letterAdminController.create:', error);
      setFlashToast(req, 'error', error?.message || 'Gagal mengunggah template .docx.');
      return res.redirect('/admin/surat-generator/create');
    }
  },

  // 5. Halaman edit & konfigurasi placeholder
  renderEdit: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const template = await prisma.letterTemplate.findUnique({
        where: { id },
        select: {
          id: true,
          slug: true,
          title: true,
          category: true,
          description: true,
          fileName: true,
          placeholders: true,
          requirePegawaiNip: true,
          accessMode: true,
          status: true
        }
      });

      if (!template) {
        setFlashToast(req, 'error', 'Template surat tidak ditemukan.');
        return res.redirect('/admin/surat-generator');
      }

      const toast = (req as any).session?.toast || null;
      if ((req as any).session) delete (req as any).session.toast;

      return res.render('admin/surat-generator/form', {
        title: `Atur Template: ${template.title}`,
        page: 'admin-surat-generator',
        user: (req as any).session?.user,
        template,
        isEdit: true,
        autoCatalog: AUTO_FIELD_CATALOG,
        toast
      });
    } catch (error) {
      console.error('Error in letterAdminController.renderEdit:', error);
      return res.redirect('/admin/surat-generator');
    }
  },

  // 6. Simpan edit metadata, placeholder config, atau ganti file .docx
  update: async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { title, slug, category, description, accessMode, requirePegawaiNip, status, placeholders } = req.body;
      const existing = await prisma.letterTemplate.findUnique({ where: { id } });

      if (!existing) {
        setFlashToast(req, 'error', 'Template surat tidak ditemukan.');
        return res.redirect('/admin/surat-generator');
      }

      const finalSlug = cleanSlug(slug || existing.slug) || existing.slug;
      if (finalSlug !== existing.slug) {
        const dup = await prisma.letterTemplate.findUnique({ where: { slug: finalSlug }, select: { id: true } });
        if (dup) {
          setFlashToast(req, 'error', `Slug "${finalSlug}" sudah dipakai template lain.`);
          return res.redirect(`/admin/surat-generator/${id}/edit`);
        }
      }

      let finalPlaceholders = normalizePlaceholderPayload(placeholders);
      let fileName = existing.fileName;
      let fileBytes: Buffer | undefined;

      if (req.file && req.file.buffer) {
        finalPlaceholders = extractPlaceholdersFromDocx(req.file.buffer, finalPlaceholders);
        fileName = req.file.originalname || fileName;
        fileBytes = req.file.buffer;
      }

      await prisma.letterTemplate.update({
        where: { id },
        data: {
          title: String(title || existing.title).trim(),
          slug: finalSlug,
          category: String(category || existing.category).trim(),
          description: description ? String(description).trim() : null,
          fileName,
          ...(fileBytes ? { fileBytes } : {}),
          placeholders: finalPlaceholders as any,
          requirePegawaiNip: requirePegawaiNip === 'true' || requirePegawaiNip === 'on' || requirePegawaiNip === '1',
          accessMode: accessMode === 'ADMIN_ONLY' ? 'ADMIN_ONLY' : 'PUBLIC',
          status: ['ACTIVE', 'DRAFT', 'CLOSED'].includes(status) ? status : existing.status
        }
      });

      setFlashToast(
        req,
        'success',
        fileBytes
          ? `Template & berkas Word diperbarui (${finalPlaceholders.length} placeholder terdeteksi).`
          : 'Konfigurasi template surat berhasil disimpan.'
      );
      return res.redirect(`/admin/surat-generator/${id}/edit`);
    } catch (error: any) {
      console.error('Error in letterAdminController.update:', error);
      setFlashToast(req, 'error', error?.message || 'Gagal memperbarui template surat.');
      return res.redirect(`/admin/surat-generator/${req.params.id}/edit`);
    }
  },

  // 7. Download ulang file master .docx template
  downloadTemplate: async (req: Request, res: Response) => {
    try {
      const template = await prisma.letterTemplate.findUnique({ where: { id: req.params.id } });
      if (!template) return res.status(404).send('Template tidak ditemukan.');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${sanitizeDownloadFilename(template.slug)}.docx"`);
      return res.send(Buffer.from(template.fileBytes));
    } catch (error) {
      console.error('Error downloadTemplate:', error);
      return res.status(500).send('Gagal mengunduh template.');
    }
  },

  // 8. Toggle status ACTIVE / CLOSED
  toggleStatus: async (req: Request, res: Response) => {
    try {
      const existing = await prisma.letterTemplate.findUnique({ where: { id: req.params.id }, select: { id: true, status: true, title: true } });
      if (!existing) {
        setFlashToast(req, 'error', 'Template tidak ditemukan.');
        return res.redirect('/admin/surat-generator');
      }
      const nextStatus = existing.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE';
      await prisma.letterTemplate.update({ where: { id: existing.id }, data: { status: nextStatus } });
      setFlashToast(req, 'success', `Status "${existing.title}" diubah menjadi ${nextStatus}.`);
      return res.redirect('/admin/surat-generator');
    } catch (error) {
      console.error('Error toggleStatus:', error);
      return res.redirect('/admin/surat-generator');
    }
  },

  // 9. Hapus template
  delete: async (req: Request, res: Response) => {
    try {
      await prisma.letterTemplate.delete({ where: { id: req.params.id } });
      setFlashToast(req, 'success', 'Template surat berhasil dihapus.');
    } catch (error) {
      console.error('Error deleting template:', error);
      setFlashToast(req, 'error', 'Gagal menghapus template.');
    }
    return res.redirect('/admin/surat-generator');
  },

  // 10. Halaman Generate Satuan / Massal (Admin)
  renderGenerate: async (req: Request, res: Response) => {
    try {
      const template = await prisma.letterTemplate.findUnique({
        where: { id: req.params.id },
        select: {
          id: true,
          slug: true,
          title: true,
          category: true,
          description: true,
          fileName: true,
          placeholders: true,
          requirePegawaiNip: true,
          accessMode: true,
          status: true
        }
      });

      if (!template) {
        setFlashToast(req, 'error', 'Template tidak ditemukan.');
        return res.redirect('/admin/surat-generator');
      }

      const [units, employees] = await Promise.all([
        prisma.unit.findMany({ select: { id: true, namaUnit: true }, orderBy: { namaUnit: 'asc' } }),
        prisma.employee.findMany({
          where: { aktif: true },
          select: {
            id: true,
            nip: true,
            nama: true,
            jabatan: true,
            statusKepegawaian: true,
            unitId: true,
            unit: { select: { namaUnit: true } }
          },
          orderBy: [{ unit: { namaUnit: 'asc' } }, { nama: 'asc' }]
        })
      ]);

      return res.render('admin/surat-generator/generate', {
        title: `Generate: ${template.title}`,
        page: 'admin-surat-generator',
        user: (req as any).session?.user,
        template,
        units,
        employees
      });
    } catch (error) {
      console.error('Error renderGenerate:', error);
      return res.redirect('/admin/surat-generator');
    }
  },

  // 11. Proses Generate Satuan atau Massal (Preview PDF / Download DOCX / Download ZIP)
  processGenerate: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      const adminName = user?.namaLengkap || 'Admin';
      const template = await prisma.letterTemplate.findUnique({ where: { id: req.params.id } });
      if (!template) {
        return res.status(404).json({ success: false, message: 'Template surat tidak ditemukan.' });
      }

      const placeholders = normalizePlaceholderPayload(template.placeholders);
      const manualInputs = req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : {};
      const missingMsg = validateManualInputs(placeholders, manualInputs);
      if (missingMsg) {
        return res.status(400).json({ success: false, message: missingMsg });
      }

      const mode = req.body?.mode === 'bulk' ? 'bulk' : 'single';
      const outputFormat = req.body?.format === 'docx' || req.body?.format === 'zip' ? req.body.format : 'preview';
      const rawEmployeeIds: string[] = Array.isArray(req.body?.employeeIds)
        ? req.body.employeeIds.map((x: any) => String(x)).filter(Boolean)
        : (req.body?.employeeId ? [String(req.body.employeeId)] : []);

      let targetEmployees: any[] = [];
      if (mode === 'bulk' || rawEmployeeIds.length > 0) {
        if (rawEmployeeIds.length > 200) {
          return res.status(400).json({ success: false, message: 'Maksimal 200 pegawai per sekali generate massal.' });
        }
        targetEmployees = await prisma.employee.findMany({
          where: { id: { in: rawEmployeeIds } },
          select: EMPLOYEE_LETTER_SELECT,
          orderBy: [{ unit: { namaUnit: 'asc' } }, { nama: 'asc' }]
        });
      }

      if (template.requirePegawaiNip && targetEmployees.length === 0) {
        return res.status(400).json({ success: false, message: 'Pilih minimal 1 pegawai terlebih dahulu.' });
      }

      const entries = targetEmployees.length > 0 ? targetEmployees : [null];
      const kecName = getKecamatanName();
      const templateBuffer = Buffer.from(template.fileBytes);

      const generatedFiles: Array<{ fileName: string; buffer: Buffer; employeeNama?: string; nip?: string }> = [];
      const logRows: any[] = [];

      for (let i = 0; i < entries.length; i++) {
        const emp = entries[i];
        const { renderData, manualSummary } = buildLetterRenderData({
          placeholders,
          employee: emp,
          manualInputs,
          kecamatanName: kecName,
          sequenceNumber: i + 1
        });
        const docxBuf = renderLetterDocx(templateBuffer, renderData);
        const baseName = sanitizeDownloadFilename(template.title);
        const suffix = emp ? `_${sanitizeDownloadFilename(emp.nama)}_${emp.nip}` : '';
        generatedFiles.push({
          fileName: `${baseName}${suffix}.docx`,
          buffer: docxBuf,
          employeeNama: emp?.nama,
          nip: emp?.nip
        });

        logRows.push({
          templateId: template.id,
          employeeId: emp?.id || null,
          pegawaiNip: emp?.nip || null,
          pegawaiNama: emp?.nama || null,
          unitNama: emp?.unit?.namaUnit || null,
          values: manualSummary,
          generatedBy: adminName
        });
      }

      if (logRows.length > 0) {
        await prisma.letterGenerateLog.createMany({ data: logRows });
      }

      if (outputFormat === 'docx' && generatedFiles.length === 1) {
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        res.setHeader('Content-Disposition', `attachment; filename="${generatedFiles[0].fileName}"`);
        return res.send(generatedFiles[0].buffer);
      }

      if (outputFormat === 'zip' || (outputFormat === 'docx' && generatedFiles.length > 1)) {
        const zipBuf = await buildZipFromDocxFiles(generatedFiles);
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${sanitizeDownloadFilename(template.title)}_Massal.zip"`);
        return res.send(zipBuf);
      }

      return res.json({
        success: true,
        title: template.title,
        files: generatedFiles.map(f => ({
          fileName: f.fileName,
          employeeNama: f.employeeNama || null,
          nip: f.nip || null,
          base64: f.buffer.toString('base64')
        }))
      });
    } catch (error: any) {
      console.error('Error in processGenerate:', error);
      return res.status(500).json({ success: false, message: error?.message || 'Gagal men-generate surat.' });
    }
  },

  // 12. Riwayat generate surat
  logs: async (req: Request, res: Response) => {
    try {
      const template = await prisma.letterTemplate.findUnique({
        where: { id: req.params.id },
        select: { id: true, title: true, slug: true, placeholders: true }
      });
      if (!template) {
        return res.redirect('/admin/surat-generator');
      }

      const logs = await prisma.letterGenerateLog.findMany({
        where: { templateId: template.id },
        orderBy: { createdAt: 'desc' },
        take: 300
      });

      return res.render('admin/surat-generator/logs', {
        title: `Riwayat Generate: ${template.title}`,
        page: 'admin-surat-generator',
        user: (req as any).session?.user,
        template,
        logs
      });
    } catch (error) {
      console.error('Error in logs:', error);
      return res.redirect('/admin/surat-generator');
    }
  },

  // 13. Export riwayat generate ke Excel
  exportLogsExcel: async (req: Request, res: Response) => {
    try {
      const template = await prisma.letterTemplate.findUnique({
        where: { id: req.params.id },
        select: { id: true, title: true, placeholders: true }
      });
      if (!template) return res.status(404).send('Template tidak ditemukan.');

      const placeholders = normalizePlaceholderPayload(template.placeholders);
      const manualFields = placeholders.filter(p => p.source === 'MANUAL');
      const logs = await prisma.letterGenerateLog.findMany({
        where: { templateId: template.id },
        orderBy: { createdAt: 'desc' }
      });

      const rows = logs.map((l, idx) => {
        const vals = (l.values && typeof l.values === 'object' ? l.values : {}) as Record<string, any>;
        const base: Record<string, any> = {
          No: idx + 1,
          Waktu: l.createdAt.toISOString().replace('T', ' ').substring(0, 16),
          NIP: l.pegawaiNip || '-',
          'Nama Pegawai': l.pegawaiNama || '-',
          'Unit Kerja': l.unitNama || '-',
          'Digenerate Oleh': l.generatedBy
        };
        for (const f of manualFields) {
          base[f.label] = vals[f.key] ?? '';
        }
        return base;
      });

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Riwayat');
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="Riwayat_${sanitizeDownloadFilename(template.title)}.xlsx"`);
      return res.send(buf);
    } catch (error) {
      console.error('Error exportLogsExcel:', error);
      return res.status(500).send('Gagal mengekspor riwayat.');
    }
  }
};
