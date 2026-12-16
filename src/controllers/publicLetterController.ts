import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { getKecamatanName } from '../lib/tenantContext';
import {
  EMPLOYEE_LETTER_SELECT,
  buildLetterRenderData,
  normalizePlaceholderPayload,
  renderLetterDocx,
  sanitizeDownloadFilename,
  validateManualInputs
} from '../services/letterGeneratorService';

export const publicLetterController = {
  // 1. Daftar template surat publik
  list: async (req: Request, res: Response) => {
    try {
      const templates = await prisma.letterTemplate.findMany({
        where: { status: 'ACTIVE', accessMode: 'PUBLIC' },
        select: {
          id: true,
          slug: true,
          title: true,
          category: true,
          description: true,
          requirePegawaiNip: true,
          placeholders: true,
          updatedAt: true
        },
        orderBy: [{ category: 'asc' }, { title: 'asc' }]
      });

      return res.render('public/surat-list', {
        title: `Generate Surat & Formulir - SIMPEG Korwil ${getKecamatanName()}`,
        page: 'surat',
        user: (req as any).session?.user || null,
        templates
      });
    } catch (error) {
      console.error('Error in publicLetterController.list:', error);
      return res.status(500).render('partials/404', {
        title: 'Terjadi Kesalahan',
        message: 'Gagal memuat daftar generator surat.'
      });
    }
  },

  // 2. Halaman isi form surat publik
  showForm: async (req: Request, res: Response) => {
    try {
      const template = await prisma.letterTemplate.findUnique({
        where: { slug: req.params.slug },
        select: {
          id: true,
          slug: true,
          title: true,
          category: true,
          description: true,
          placeholders: true,
          requirePegawaiNip: true,
          accessMode: true,
          status: true
        }
      });

      if (!template || template.status === 'DRAFT' || template.accessMode === 'ADMIN_ONLY') {
        return res.status(404).render('partials/404', {
          title: 'Formulir Surat Tidak Ditemukan',
          message: 'Template surat yang Anda cari tidak tersedia atau hanya untuk admin.'
        });
      }

      return res.render('public/surat-fill', {
        title: `${template.title} - SIMPEG Korwil ${getKecamatanName()}`,
        page: 'surat',
        user: (req as any).session?.user || null,
        template,
        isClosed: template.status === 'CLOSED'
      });
    } catch (error) {
      console.error('Error in publicLetterController.showForm:', error);
      return res.status(500).render('partials/404', {
        title: 'Terjadi Kesalahan',
        message: 'Gagal membuka halaman formulir surat.'
      });
    }
  },

  // 3. Lookup data pegawai berdasarkan 18 digit NIP (aman untuk publik - hanya 1 pegawai sesuai NIP)
  lookupNip: async (req: Request, res: Response) => {
    try {
      const cleanNip = String(req.body?.nip || req.query?.nip || '').replace(/\D/g, '');
      if (cleanNip.length < 16) {
        return res.status(400).json({ success: false, message: 'Masukkan minimal 16-18 digit NIP yang valid.' });
      }

      const employee = await prisma.employee.findFirst({
        where: { nip: cleanNip, aktif: true },
        select: EMPLOYEE_LETTER_SELECT
      });

      if (!employee) {
        return res.status(404).json({
          success: false,
          message: `Pegawai aktif dengan NIP "${cleanNip}" tidak ditemukan.`
        });
      }

      return res.json({
        success: true,
        employee: {
          id: employee.id,
          nip: employee.nip,
          nama: employee.nama,
          jabatan: employee.jabatan || 'Guru',
          statusKepegawaian: employee.statusKepegawaian,
          unitNama: employee.unit?.namaUnit || '-',
          jenjang: employee.unit?.jenjang || '-',
          kepalaSekolah: employee.unit?.kepalaSekolah || '-',
          nipKepalaSekolah: employee.unit?.nipKepalaSekolah || '-'
        }
      });
    } catch (error) {
      console.error('Error in lookupNip:', error);
      return res.status(500).json({ success: false, message: 'Gagal mencari data pegawai.' });
    }
  },

  // 4. Generate surat & kembalikan .docx atau preview base64 untuk Cetak/Simpan PDF
  generate: async (req: Request, res: Response) => {
    try {
      const template = await prisma.letterTemplate.findUnique({ where: { slug: req.params.slug } });
      if (!template || template.status !== 'ACTIVE' || template.accessMode !== 'PUBLIC') {
        return res.status(404).json({ success: false, message: 'Template surat tidak aktif atau tidak tersedia.' });
      }

      const placeholders = normalizePlaceholderPayload(template.placeholders);
      const manualInputs = req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : {};
      const missingMsg = validateManualInputs(placeholders, manualInputs);
      if (missingMsg) {
        return res.status(400).json({ success: false, message: missingMsg });
      }

      let employee: any = null;
      const cleanNip = String(req.body?.nip || '').replace(/\D/g, '');
      if (template.requirePegawaiNip) {
        if (!cleanNip) {
          return res.status(400).json({ success: false, message: 'NIP pegawai wajib diisi untuk formulir surat ini.' });
        }
        employee = await prisma.employee.findFirst({
          where: { nip: cleanNip, aktif: true },
          select: EMPLOYEE_LETTER_SELECT
        });
        if (!employee) {
          return res.status(404).json({ success: false, message: `Pegawai aktif dengan NIP "${cleanNip}" tidak ditemukan.` });
        }
      } else if (cleanNip) {
        employee = await prisma.employee.findFirst({
          where: { nip: cleanNip, aktif: true },
          select: EMPLOYEE_LETTER_SELECT
        });
      }

      const kecName = getKecamatanName();
      const { renderData, manualSummary } = buildLetterRenderData({
        placeholders,
        employee,
        manualInputs,
        kecamatanName: kecName
      });

      const docxBuf = renderLetterDocx(Buffer.from(template.fileBytes), renderData);
      const baseName = sanitizeDownloadFilename(template.title);
      const suffix = employee ? `_${sanitizeDownloadFilename(employee.nama)}_${employee.nip}` : '';
      const fileName = `${baseName}${suffix}.docx`;

      await prisma.letterGenerateLog.create({
        data: {
          templateId: template.id,
          employeeId: employee?.id || null,
          pegawaiNip: employee?.nip || null,
          pegawaiNama: employee?.nama || null,
          unitNama: employee?.unit?.namaUnit || null,
          values: manualSummary,
          generatedBy: employee ? `${employee.nama} (Publik)` : 'Publik'
        }
      });

      if (req.body?.format === 'docx') {
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        return res.send(docxBuf);
      }

      return res.json({
        success: true,
        title: template.title,
        files: [
          {
            fileName,
            employeeNama: employee?.nama || null,
            nip: employee?.nip || null,
            base64: docxBuf.toString('base64')
          }
        ]
      });
    } catch (error: any) {
      console.error('Error in publicLetterController.generate:', error);
      return res.status(500).json({ success: false, message: error?.message || 'Gagal memproses surat.' });
    }
  }
};
